"""JSON stdin/stdout bridge between the Node runtime and the local model.

The Node runtime (worker/local-model.js) spawns:

    python -X utf8 -m kiln_model.bridge

and writes one JSON object on stdin. The bridge writes exactly one JSON
object on stdout: on success {"ok": true, "text": ..., ...}; on a handled
failure {"ok": false, "reason": ..., "message": ...} with exit code 3.
Nothing here uses the network. The bridge only reads local files and torch.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CHECKPOINT = ROOT / "kiln_model" / "artifacts" / "checkpoint.pt"
DEFAULT_TOKENIZER = ROOT / "kiln_model" / "artifacts" / "tokenizer.json"

MAX_PROMPT_CHARS = 4000
MAX_NEW_TOKENS = 128
MAX_TEMPERATURE = 2.0
MODEL_NAME = "kiln-local"
SPECIAL_MARKERS = ("<|endoftext|>", "<|pad|>", "<|user|>", "<|assistant|>")


def clean_completion(full_text: str, prompt: str) -> str:
    """Return only the generated continuation without special tokens."""
    text = full_text[len(prompt):] if full_text.startswith(prompt) else full_text
    for marker in SPECIAL_MARKERS:
        text = text.replace(marker, "")
    return text.strip()


def failure(reason: str, message: str):
    return {"ok": False, "reason": reason, "message": message}, 3


def run_request(request, env=None):
    """Handle one request object. Returns (response_dict, exit_code)."""
    env = os.environ if env is None else env
    if not isinstance(request, dict):
        return failure("bad_request", "The bridge expects one JSON object.")
    prompt = request.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        return failure("empty_prompt", "The prompt must be a non-empty string.")
    if len(prompt) > MAX_PROMPT_CHARS:
        return failure("prompt_too_long", f"The prompt exceeds {MAX_PROMPT_CHARS} characters.")
    max_new_tokens = request.get("max_new_tokens", 32)
    if isinstance(max_new_tokens, bool) or not isinstance(max_new_tokens, int):
        return failure("bad_request", "max_new_tokens must be an integer.")
    if max_new_tokens < 1 or max_new_tokens > MAX_NEW_TOKENS:
        return failure("bad_request", f"max_new_tokens must be between 1 and {MAX_NEW_TOKENS}.")
    temperature = request.get("temperature", 0.8)
    if isinstance(temperature, bool) or not isinstance(temperature, (int, float)):
        return failure("bad_request", "temperature must be a number.")
    temperature = float(temperature)
    if not (0.0 < temperature <= MAX_TEMPERATURE):
        return failure("bad_request", f"temperature must be in (0, {MAX_TEMPERATURE}].")
    top_k = request.get("top_k", 40)
    if isinstance(top_k, bool) or not isinstance(top_k, int) or top_k < 0:
        return failure("bad_request", "top_k must be a non-negative integer.")
    seed = request.get("seed")
    if seed is not None and (isinstance(seed, bool) or not isinstance(seed, int)):
        return failure("bad_request", "seed must be an integer or null.")

    checkpoint = Path(str(env.get("KILN_MODEL_CHECKPOINT") or DEFAULT_CHECKPOINT))
    tokenizer = Path(str(env.get("KILN_MODEL_TOKENIZER") or DEFAULT_TOKENIZER))
    if not checkpoint.is_file():
        return failure("checkpoint_missing", f"Local checkpoint not found: {checkpoint.name}")
    if not tokenizer.is_file():
        return failure("tokenizer_missing", f"Tokenizer file not found: {tokenizer.name}")

    try:
        import torch  # noqa: F401
    except Exception as exc:
        return failure("torch_missing", f"PyTorch is not available for this Python runtime: {exc}")

    from .infer import generate_text
    from .tokenizer import KilnTokenizer
    from .train import load_checkpoint

    try:
        model, cfg, payload = load_checkpoint(str(checkpoint))
        tok = KilnTokenizer.load(str(tokenizer))
        full_text, stats = generate_text(
            model, tok, prompt,
            max_new_tokens=max_new_tokens, temperature=temperature,
            top_k=top_k, seed=seed,
        )
    except FileNotFoundError as exc:
        return failure("checkpoint_missing", f"Local checkpoint could not be read: {exc}")
    except ValueError as exc:
        message = str(exc)
        if "max_seq_len" in message or "exceeds" in message:
            return failure("prompt_too_long", message)
        if "prompt" in message:
            return failure("empty_prompt", message)
        return failure("generation_error", message)
    except Exception as exc:
        return failure("generation_error", f"{type(exc).__name__}: {exc}")

    text = clean_completion(full_text, prompt)
    if not text:
        return failure("empty_output", "The local checkpoint generated no visible text.")
    return {
        "ok": True,
        "model": MODEL_NAME,
        "text": text,
        "parameters": int(payload.get("parameters") or 0),
        "step": int(payload.get("step") or 0),
        "stats": {
            "steps": int(stats.get("steps") or max_new_tokens),
            "tokens": int(stats.get("tokens") or max_new_tokens),
            "mean_layers_used": float(stats.get("mean_layers_used") or 0.0),
            "depth_fraction": float(stats.get("depth_fraction") or 0.0),
        },
    }, 0


def main():
    raw = sys.stdin.read()
    try:
        request = json.loads(raw) if raw.strip() else None
    except json.JSONDecodeError:
        payload, code = failure("bad_request", "The bridge input was not valid JSON.")
    else:
        try:
            payload, code = run_request(request)
        except Exception as exc:
            payload, code = failure("generation_error", f"{type(exc).__name__}: {exc}")
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    return code


if __name__ == "__main__":
    sys.exit(main())
