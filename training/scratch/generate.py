#!/usr/bin/env python3
"""Run local autoregressive chat generation from a Kiln scratch checkpoint.

This is the correctness-first local decoder. It recomputes the full context at
each token and intentionally does not claim KV-cache or production throughput.
"""

from __future__ import annotations

import argparse
from pathlib import Path
from typing import Iterable

import torch
from tokenizers import Tokenizer

from .config import load_config
from .model import KilnLanguageModel
from .train import choose_device

CHAT_TOKENS = {
    "pad": "<|pad|>",
    "bos": "<|bos|>",
    "eos": "<|eos|>",
    "system": "<|system|>",
    "user": "<|user|>",
    "assistant": "<|assistant|>",
    "tool": "<|tool|>",
    "im_end": "<|im_end|>",
}


def get_chat_token_ids(tokenizer: Tokenizer) -> dict[str, int]:
    result: dict[str, int] = {}
    for name, token in CHAT_TOKENS.items():
        token_id = tokenizer.token_to_id(token)
        if token_id is None:
            raise ValueError(f"tokenizer is missing required token {token}")
        result[name] = int(token_id)
    return result


def build_prompt(
    tokenizer: Tokenizer,
    token_ids: dict[str, int],
    *,
    user_message: str,
    system_prompt: str | None = None,
) -> list[int]:
    """Create the chat prefix expected by Kiln's assistant-only SFT format."""
    if not isinstance(user_message, str) or not user_message.strip():
        raise ValueError("user_message must be a non-empty string")

    prompt = [token_ids["bos"]]
    if system_prompt and system_prompt.strip():
        prompt.append(token_ids["system"])
        prompt.extend(
            tokenizer.encode(system_prompt.strip(), add_special_tokens=False).ids
        )
        prompt.append(token_ids["im_end"])

    prompt.append(token_ids["user"])
    prompt.extend(
        tokenizer.encode(user_message.strip(), add_special_tokens=False).ids
    )
    prompt.append(token_ids["im_end"])
    prompt.append(token_ids["assistant"])
    return [int(value) for value in prompt]


def sample_next_token(
    logits: torch.Tensor,
    *,
    generated_ids: Iterable[int] = (),
    banned_token_ids: Iterable[int] = (),
    temperature: float = 0.7,
    top_k: int = 50,
    top_p: float = 0.95,
    repetition_penalty: float = 1.05,
) -> int:
    """Apply repetition penalty, special-token bans, top-k/top-p and sampling."""
    if logits.ndim != 1:
        raise ValueError("logits must be a one-dimensional vocabulary vector")
    if temperature < 0:
        raise ValueError("temperature cannot be negative")
    if top_k < 0:
        raise ValueError("top_k cannot be negative")
    if not 0.0 < top_p <= 1.0:
        raise ValueError("top_p must be in (0, 1]")
    if repetition_penalty <= 0:
        raise ValueError("repetition_penalty must be positive")

    scores = logits.float().clone()
    vocab_size = scores.numel()

    if repetition_penalty != 1.0:
        for token_id in set(int(value) for value in generated_ids):
            if 0 <= token_id < vocab_size:
                value = scores[token_id]
                scores[token_id] = torch.where(
                    value < 0,
                    value * repetition_penalty,
                    value / repetition_penalty,
                )

    for token_id in set(int(value) for value in banned_token_ids):
        if 0 <= token_id < vocab_size:
            scores[token_id] = -torch.inf

    if not torch.isfinite(scores).any():
        raise RuntimeError("all vocabulary logits were filtered out")

    if temperature == 0:
        return int(torch.argmax(scores).item())

    scores.div_(temperature)

    if top_k > 0 and top_k < vocab_size:
        threshold = torch.topk(scores, top_k).values[-1]
        scores.masked_fill_(scores < threshold, -torch.inf)

    if top_p < 1.0:
        sorted_scores, sorted_indices = torch.sort(scores, descending=True)
        cumulative = torch.softmax(sorted_scores, dim=-1).cumsum(dim=-1)
        remove = cumulative > top_p
        # Keep the first token above the threshold so at least one candidate
        # remains even when top_p is smaller than the probability of token 1.
        remove[1:] = remove[:-1].clone()
        remove[0] = False
        scores[sorted_indices[remove]] = -torch.inf

    probabilities = torch.softmax(scores, dim=-1)
    if not torch.isfinite(probabilities).all() or probabilities.sum() <= 0:
        raise RuntimeError("sampling distribution is not finite")
    return int(torch.multinomial(probabilities, num_samples=1).item())


@torch.inference_mode()
def generate_tokens(
    model: KilnLanguageModel,
    prompt_ids: list[int],
    *,
    stop_token_ids: Iterable[int],
    banned_token_ids: Iterable[int] = (),
    max_new_tokens: int = 256,
    temperature: float = 0.7,
    top_k: int = 50,
    top_p: float = 0.95,
    repetition_penalty: float = 1.05,
    seed: int | None = None,
) -> tuple[list[int], int | None]:
    """Return generated content token IDs and the stop token, if one was reached."""
    if not prompt_ids:
        raise ValueError("prompt_ids cannot be empty")
    if max_new_tokens < 0:
        raise ValueError("max_new_tokens cannot be negative")
    if seed is not None:
        torch.manual_seed(seed)
        if torch.cuda.is_available():
            torch.cuda.manual_seed_all(seed)

    model.eval()
    context = [int(value) for value in prompt_ids]
    generated: list[int] = []
    stop_ids = {int(value) for value in stop_token_ids}
    banned_ids = {int(value) for value in banned_token_ids} - stop_ids

    for _ in range(max_new_tokens):
        model_context = context[-model.config.block_size :]
        input_tensor = torch.tensor(
            [model_context], dtype=torch.long, device=next(model.parameters()).device
        )
        logits, _ = model(input_tensor)
        next_id = sample_next_token(
            logits[0, -1, :],
            generated_ids=generated,
            banned_token_ids=banned_ids,
            temperature=temperature,
            top_k=top_k,
            top_p=top_p,
            repetition_penalty=repetition_penalty,
        )

        if next_id in stop_ids:
            return generated, next_id
        generated.append(next_id)
        context.append(next_id)

    return generated, None


def load_scratch_checkpoint(
    checkpoint_path: Path,
    config_path: Path,
    *,
    device_name: str = "auto",
) -> tuple[KilnLanguageModel, object, torch.device]:
    """Load a checkpoint explicitly marked as scratch-trained by Kiln Foundry."""
    if not checkpoint_path.is_file():
        raise FileNotFoundError(checkpoint_path)
    config = load_config(config_path)
    payload = torch.load(
        checkpoint_path, map_location="cpu", weights_only=False
    )
    if not isinstance(payload, dict) or payload.get("trained_from_scratch") is not True:
        raise ValueError("checkpoint must explicitly identify as trained_from_scratch")
    if payload.get("pretrained_weights_used") is True:
        raise ValueError("checkpoint declares pretrained weights; refusing to load")
    if payload.get("external_teacher_used") is True:
        raise ValueError("checkpoint declares teacher-generated training; refusing to load")
    if payload.get("model_config") != config.to_dict():
        raise ValueError("checkpoint architecture does not match --config")
    state = payload.get("model")
    if not isinstance(state, dict):
        raise ValueError("checkpoint is missing its model state")

    device = choose_device(device_name)
    model = KilnLanguageModel(config)
    model.load_state_dict(state, strict=True)
    model.to(device)
    model.eval()
    return model, config, device


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--prompt", required=True)
    parser.add_argument("--system-prompt", default="You are Kiln, a helpful assistant.")
    parser.add_argument("--device", default="auto")
    parser.add_argument("--max-new-tokens", type=int, default=256)
    parser.add_argument("--temperature", type=float, default=0.7)
    parser.add_argument("--top-k", type=int, default=50)
    parser.add_argument("--top-p", type=float, default=0.95)
    parser.add_argument("--repetition-penalty", type=float, default=1.05)
    parser.add_argument("--seed", type=int, default=1337)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if not args.tokenizer.is_file():
        raise FileNotFoundError(args.tokenizer)

    model, config, device = load_scratch_checkpoint(
        args.checkpoint, args.config, device_name=args.device
    )
    tokenizer = Tokenizer.from_file(str(args.tokenizer))
    if tokenizer.get_vocab_size(with_added_tokens=True) != config.vocab_size:
        raise ValueError("tokenizer vocabulary size does not match checkpoint config")
    token_ids = get_chat_token_ids(tokenizer)

    prompt_ids = build_prompt(
        tokenizer,
        token_ids,
        user_message=args.prompt,
        system_prompt=args.system_prompt,
    )
    stop_ids = {token_ids["im_end"], token_ids["eos"]}
    banned_ids = {
        token_ids["pad"],
        token_ids["bos"],
        token_ids["system"],
        token_ids["user"],
        token_ids["assistant"],
        token_ids["tool"],
    }

    generated, stop_token = generate_tokens(
        model,
        prompt_ids,
        stop_token_ids=stop_ids,
        banned_token_ids=banned_ids,
        max_new_tokens=args.max_new_tokens,
        temperature=args.temperature,
        top_k=args.top_k,
        top_p=args.top_p,
        repetition_penalty=args.repetition_penalty,
        seed=args.seed,
    )
    print(tokenizer.decode(generated, skip_special_tokens=True))
    if stop_token is None:
        print(
            "[Kiln reached max_new_tokens without an end-of-turn token.]",
            flush=True,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
