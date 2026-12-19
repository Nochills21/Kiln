"""In-process local KACF inference over a newline-delimited JSON stdio protocol.

This is Kiln's first native model runtime path: it loads one local checkpoint
into this process and performs generation directly with PyTorch. It does not
open a socket, call an HTTP endpoint, download weights, or fall back to a
hosted provider. The prototype uses fixed-capacity KV buffers for incremental decoding and
supports optional CPU dynamic INT8 Linear layers. It remains a correctness-first
reference runtime, not a native low-bit kernel or paged-memory implementation.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sys
from pathlib import Path
from typing import Any

import torch
from torch import Tensor, nn
from torch.ao.quantization import default_dynamic_qconfig, quantize_dynamic

from training.kacf import KACFConfig, KACFModel
from training.kacf.bpe_tokenizer import BytePairTokenizer
from training.kacf.tokenizer import ByteTokenizer
from training.kacf.quantization import Int4Linear, quantize_model_int4
from training.kacf.memory import plan_inference_memory


def model_storage_bytes(model: nn.Module) -> int:
    """Count resident parameter and dynamic-INT8 weight/bias tensor bytes."""
    total = 0
    seen: set[tuple[str, int]] = set()
    for parameter in model.parameters():
        storage = parameter.untyped_storage()
        key = (str(parameter.device), storage.data_ptr())
        if key not in seen:
            seen.add(key)
            total += storage.nbytes()
    for module in model.modules():
        if isinstance(module, Int4Linear):
            for tensor in (module.packed_weight, module.scales, module.bias):
                if tensor is not None:
                    storage = tensor.untyped_storage()
                    key = (str(tensor.device), storage.data_ptr())
                    if key not in seen:
                        seen.add(key)
                        total += storage.nbytes()
        if isinstance(module, torch.ao.nn.quantized.dynamic.Linear):
            weight = module.weight()
            storage = weight.untyped_storage()
            key = (str(weight.device), storage.data_ptr())
            if key not in seen:
                seen.add(key)
                total += storage.nbytes()
            bias = module.bias()
            if bias is not None:
                storage = bias.untyped_storage()
                key = (str(bias.device), storage.data_ptr())
                if key not in seen:
                    seen.add(key)
                    total += storage.nbytes()
    return total


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_runtime(
    checkpoint_path: Path,
    *,
    device_name: str = "auto",
    threads: int | None = None,
    quantization: str = "none",
    int4_tile_groups: int = 4,
    int4_backend: str = "pytorch",
    expert_residency_mb: int | None = None,
    expert_prefetch_mb: int | None = None,
    expert_pinned_host_mb: int | None = None,
) -> tuple[KACFModel, ByteTokenizer | BytePairTokenizer, torch.device, dict[str, Any]]:
    if type(int4_tile_groups) is not int or not 1 <= int4_tile_groups <= 256:
        raise ValueError("int4_tile_groups must be an integer from 1 to 256")
    if int4_backend not in {"pytorch", "native"}:
        raise ValueError("int4_backend must be pytorch or native")
    if int4_backend != "pytorch" and quantization != "int4-groupwise":
        raise ValueError("native INT4 backend requires int4-groupwise quantization")
    if quantization not in {"none", "int8-dynamic", "int4-groupwise"}:
        raise ValueError("quantization must be none, int8-dynamic or int4-groupwise")
    if expert_residency_mb is not None and (
        type(expert_residency_mb) is not int
        or not 1 <= expert_residency_mb <= 1_048_576
    ):
        raise ValueError("expert_residency_mb must be an integer from 1 to 1048576")
    if expert_prefetch_mb is not None and (
        type(expert_prefetch_mb) is not int
        or not 1 <= expert_prefetch_mb <= 1_048_576
    ):
        raise ValueError("expert_prefetch_mb must be an integer from 1 to 1048576")
    if expert_prefetch_mb is not None and expert_residency_mb is None:
        raise ValueError("expert_prefetch_mb requires expert_residency_mb")
    if expert_pinned_host_mb is not None and (
        type(expert_pinned_host_mb) is not int
        or not 1 <= expert_pinned_host_mb <= 1_048_576
    ):
        raise ValueError("expert_pinned_host_mb must be an integer from 1 to 1048576")
    if expert_pinned_host_mb is not None and expert_residency_mb is None:
        raise ValueError("expert_pinned_host_mb requires expert_residency_mb")
    if expert_residency_mb is not None and quantization != "none":
        raise ValueError("CUDA expert residency cannot be combined with CPU weight quantization")
    if quantization in {"int8-dynamic", "int4-groupwise"} and device_name not in {"auto", "cpu"}:
        raise ValueError(f"{quantization} quantization is supported on CPU only")
    if not checkpoint_path.is_file():
        raise FileNotFoundError(f"KACF checkpoint does not exist: {checkpoint_path}")
    if device_name == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA was requested but is not available")
    device = (
        torch.device("cpu")
        if quantization in {"int8-dynamic", "int4-groupwise"} and device_name == "auto"
        else (
            torch.device("cuda" if torch.cuda.is_available() else "cpu")
            if device_name == "auto"
            else torch.device(device_name)
        )
    )
    if threads is None:
        threads = max(1, min(4, os.cpu_count() or 1))
    if not isinstance(threads, int) or threads < 1 or threads > 256:
        raise ValueError("threads must be between 1 and 256")
    torch.set_num_threads(threads)
    try:
        torch.set_num_interop_threads(max(1, min(2, threads)))
    except RuntimeError:
        # PyTorch only permits setting inter-op threads before parallel work.
        pass

    payload = torch.load(checkpoint_path, map_location="cpu", weights_only=True)
    if not isinstance(payload, dict) or payload.get("format") != "kiln-kacf-state-dict-v1":
        raise ValueError("unsupported KACF checkpoint format")
    manifest = payload.get("config")
    config_values = manifest.get("config") if isinstance(manifest, dict) else None
    state_dict = payload.get("model")
    if not isinstance(config_values, dict) or not isinstance(state_dict, dict):
        raise ValueError("KACF checkpoint is missing config or model weights")

    config = KACFConfig(**config_values)
    tokenizer_manifest = payload.get("tokenizer")
    tokenizer_payload = payload.get("tokenizer_artifact")
    if isinstance(tokenizer_payload, dict):
        tokenizer = BytePairTokenizer.from_dict(tokenizer_payload)
    elif isinstance(tokenizer_manifest, dict) and tokenizer_manifest.get("kind") == "utf8-byte":
        tokenizer = ByteTokenizer()
    else:
        raise ValueError("checkpoint does not contain a supported Kiln tokenizer")
    if tokenizer.vocab_size != config.vocab_size:
        raise ValueError(
            f"tokenizer vocabulary ({tokenizer.vocab_size}) does not match "
            f"model vocabulary ({config.vocab_size})"
        )

    model = KACFModel(config)
    model.load_state_dict(state_dict, strict=True)
    model.to(device)
    model.eval()
    if expert_residency_mb is not None and device.type != "cuda":
        raise ValueError("expert_residency_mb requires device_name='cuda' or CUDA-capable 'auto'")
    parameter_count = model.parameter_count
    native_kernel = None
    if quantization == "int4-groupwise":
        quantize_model_int4(model, tile_groups=int4_tile_groups, backend=int4_backend)
        if int4_backend == "native":
            from training.kacf.native_int4 import load_native_int4
            native_kernel = load_native_int4().int4_backend_info()
    elif quantization == "int8-dynamic":
        quantized_names = {
            name: default_dynamic_qconfig
            for name, module in model.named_modules()
            if name != "lm_head" and isinstance(module, nn.Linear)
        }
        if not quantized_names:
            raise ValueError("model has no eligible Linear layers to quantize")
        model = quantize_dynamic(model, qconfig_spec=quantized_names, dtype=torch.qint8, inplace=True)
    expert_residency = (
        model.enable_cuda_expert_offload(
            max_resident_bytes=expert_residency_mb * 1024 * 1024,
            prefetch_bytes=(expert_prefetch_mb or 0) * 1024 * 1024,
            pinned_host_bytes=(
                expert_pinned_host_mb * 1024 * 1024
                if expert_pinned_host_mb is not None else None
            ),
        )
        if expert_residency_mb is not None
        else model.expert_residency_manifest()
    )
    int4_tile_weight_bytes = 0 if int4_backend == "native" else max((
        module.out_features
        * min(module.tile_groups * module.group_size, module.in_features)
        * 4
        for module in model.modules() if isinstance(module, Int4Linear)
    ), default=0)
    identity = {
        "id": f"kacf:{checkpoint_path.stem}",
        "checkpoint": str(checkpoint_path.resolve()),
        "checkpoint_sha256": sha256_file(checkpoint_path),
        "architecture": manifest.get("architecture", "KACF-Decoder-Prototype"),
        "parameter_count": parameter_count,
        "model_weight_bytes": model_storage_bytes(model),
        "fp32_parameter_bytes_estimate": parameter_count * 4,
        "quantization": quantization,
        "quantized_linear_count": sum(1 for module in model.modules() if isinstance(module, (torch.ao.nn.quantized.dynamic.Linear, Int4Linear))),
        "int4_group_size": 64 if quantization == "int4-groupwise" else None,
        "int4_tile_groups": int4_tile_groups if quantization == "int4-groupwise" else None,
        "int4_backend": int4_backend if quantization == "int4-groupwise" else None,
        "int4_kernel": native_kernel,
        "int4_max_temp_tile_weight_bytes": int4_tile_weight_bytes,
        "expert_residency": expert_residency,
        "vocab_size": config.vocab_size,
        "max_seq_len": config.max_seq_len,
        "layers": config.layers,
        "device": str(device),
        "threads": threads,
        "tokenizer": tokenizer.manifest(),
    }
    return model, tokenizer, device, identity


def _sample_next(
    logits: Tensor,
    *,
    temperature: float,
    top_p: float,
    generator: torch.Generator | None,
) -> int:
    if temperature == 0:
        return int(torch.argmax(logits).item())
    scaled = logits.float() / temperature
    probabilities = torch.softmax(scaled, dim=-1)
    sorted_probs, sorted_indices = torch.sort(probabilities, descending=True)
    cumulative = torch.cumsum(sorted_probs, dim=-1)
    remove = cumulative - sorted_probs >= top_p
    sorted_probs = sorted_probs.masked_fill(remove, 0.0)
    sorted_probs = sorted_probs / sorted_probs.sum().clamp_min(torch.finfo(sorted_probs.dtype).tiny)
    selected = torch.multinomial(sorted_probs, num_samples=1, generator=generator)
    return int(sorted_indices[selected].item())


@torch.inference_mode()
def generate(
    model: KACFModel,
    tokenizer: ByteTokenizer | BytePairTokenizer,
    device: torch.device,
    *,
    prompt: str | None = None,
    system: str | None = None,
    user: str | None = None,
    max_new_tokens: int = 64,
    temperature: float = 0.0,
    top_p: float = 0.95,
    stop: list[str] | None = None,
    seed: int | None = None,
    cache_precision: str = "fp32",
    memory_budget_mb: int | None = None,
) -> dict[str, Any]:
    split_prompt = system is not None or user is not None
    if split_prompt:
        if not isinstance(system, str) or not isinstance(user, str):
            raise ValueError("system and user must both be strings when using split prompts")
        if not user.strip():
            raise ValueError("user prompt must be non-empty")
        if len(system) + len(user) > 1_000_000:
            raise ValueError("prompt exceeds the 1,000,000-character limit")
    else:
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("prompt must be a non-empty string")
        if len(prompt) > 1_000_000:
            raise ValueError("prompt exceeds the 1,000,000-character limit")
    if type(max_new_tokens) is not int or max_new_tokens < 1 or max_new_tokens > 4096:
        raise ValueError("max_new_tokens must be an integer from 1 to 4096")
    if isinstance(temperature, bool) or not isinstance(temperature, (int, float)):
        raise ValueError("temperature must be a number")
    if not math.isfinite(float(temperature)) or not 0.0 <= float(temperature) <= 2.0:
        raise ValueError("temperature must be finite and in [0, 2]")
    if isinstance(top_p, bool) or not isinstance(top_p, (int, float)):
        raise ValueError("top_p must be a number")
    if not math.isfinite(float(top_p)) or not 0.01 <= float(top_p) <= 1.0:
        raise ValueError("top_p must be finite and in [0.01, 1]")
    if stop is not None and (
        not isinstance(stop, list)
        or len(stop) > 16
        or any(not isinstance(item, str) or not item for item in stop)
    ):
        raise ValueError("stop must be an array of at most 16 non-empty strings")

    if cache_precision not in {"fp32", "fp16", "bf16", "int8"}:
        raise ValueError("cache_precision must be fp32, fp16, bf16 or int8")
    cache_dtype = {"fp32": torch.float32, "fp16": torch.float16, "bf16": torch.bfloat16, "int8": torch.int8}[cache_precision]
    if memory_budget_mb is not None and (type(memory_budget_mb) is not int or memory_budget_mb < 1 or memory_budget_mb > 1_048_576):
        raise ValueError("memory_budget_mb must be an integer from 1 to 1048576")
    config = model.config
    # Reserve room for generation instead of silently overflowing the learned
    # positional embedding table. Small prototypes cap generation to half the
    # context so the prompt still has meaningful room.
    output_limit = max(1, min(max_new_tokens, config.max_seq_len // 2, config.max_seq_len - 1))
    prompt_limit = config.max_seq_len - output_limit
    if prompt_limit < 1:
        raise ValueError("model context window must be at least two tokens")
    if split_prompt:
        # KACF is currently next-token pretrained, not ChatML instruction-tuned.
        # Use ordinary text and reserve only a small prefix for the system
        # contract; the packed task and repository context get most of the window.
        system_ids = tokenizer.encode(system.strip() + "\n")
        user_ids = tokenizer.encode(user)
        system_budget = min(len(system_ids), max(1, prompt_limit // 4))
        user_budget = prompt_limit - system_budget
        truncated = len(system_ids) > system_budget or len(user_ids) > user_budget
        encoded = system_ids[:system_budget] + user_ids[:user_budget]
    else:
        encoded = tokenizer.encode(prompt)
        truncated = len(encoded) > prompt_limit
        if truncated:
            encoded = encoded[:prompt_limit]
    if not encoded:
        raise ValueError("prompt produced no model tokens")

    memory_plan = None
    if memory_budget_mb is not None:
        memory_plan = plan_inference_memory(
            layers=config.layers,
            heads=config.heads,
            head_dim=config.width // config.heads,
            batch_size=1,
            model_bytes=model_storage_bytes(model),
            budget_bytes=memory_budget_mb * 1024 * 1024,
            prompt_tokens=len(encoded),
            requested_new_tokens=output_limit,
            max_context=config.max_seq_len,
            precision=cache_precision,
        )
        if memory_plan.prompt_truncated:
            # Keep the tail: the most recent task/repository instructions are
            # generally more useful than the beginning of a long context.
            encoded = encoded[-memory_plan.prompt_capacity:]
            truncated = True
        output_limit = memory_plan.generation_limit

    input_ids = torch.tensor([encoded], dtype=torch.long, device=device)
    generated: list[int] = []
    generator = None
    if seed is not None:
        if type(seed) is not int or seed < 0:
            raise ValueError("seed must be a non-negative integer")
        generator = torch.Generator(device=device)
        generator.manual_seed(seed)

    eos_id = tokenizer.eos_id
    # Allocate only the cache capacity this request can consume. The final
    # sampled token does not need to be fed back through the model.
    cache_capacity = (
        memory_plan.cache_capacity
        if memory_plan is not None
        else min(config.max_seq_len, len(encoded) + max(output_limit - 1, 0))
    )
    output = model.forward_with_cache(
        input_ids, cache_capacity=cache_capacity, cache_dtype=cache_dtype,
        last_logits_only=True,
    )
    cache = output["cache"]
    next_logits = output["logits"][0, -1].float()
    for step_index in range(output_limit):
        next_id = _sample_next(
            next_logits,
            temperature=float(temperature),
            top_p=float(top_p),
            generator=generator,
        )
        if next_id == eos_id:
            break
        generated.append(next_id)
        if step_index + 1 < output_limit:
            next_tensor = torch.tensor([[next_id]], dtype=torch.long, device=device)
            output = model.forward_step(next_tensor, cache)
            cache = output["cache"]
            next_logits = output["logits"][0, -1].float()

    kv_cache_bytes = sum(
        (keys.numel() * keys.element_size())
        + (values.numel() * values.element_size())
        for keys, values in cache.key_values
    )
    if cache.key_value_scales is not None:
        kv_cache_bytes += sum(
            key_scale.numel() * key_scale.element_size()
            + value_scale.numel() * value_scale.element_size()
            for key_scale, value_scale in cache.key_value_scales
        )

    text = tokenizer.decode(generated)
    for marker in stop or []:
        found = text.find(marker)
        if found >= 0:
            text = text[:found]
            break
    return {
        "text": text,
        "usage": {
            "prompt_tokens": len(encoded),
            "completion_tokens": len(generated),
            "context_truncated": truncated,
            "context_limit": config.max_seq_len,
            "generation_limit": output_limit,
            "kv_cache_tokens": cache.length,
            "kv_cache_capacity": cache.capacity,
            "kv_cache_bytes": kv_cache_bytes,
            "kv_cache_precision": cache_precision,
            "memory_budget_mb": memory_budget_mb,
            "memory_plan": (
                {
                    "model_bytes": memory_plan.model_bytes,
                    "estimated_cache_bytes": memory_plan.estimated_cache_bytes,
                    "headroom_bytes": memory_plan.headroom_bytes,
                    "prompt_capacity": memory_plan.prompt_capacity,
                    "generation_limit": memory_plan.generation_limit,
                }
                if memory_plan is not None else None
            ),
            "expert_residency": (
                model.expert_residency_manifest()
                if hasattr(model, "expert_residency_manifest") else None
            ),
        },
    }


def _write(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def run_stdio(runtime: tuple[KACFModel, ByteTokenizer | BytePairTokenizer, torch.device, dict[str, Any]], *, cache_precision: str = "fp32", memory_budget_mb: int | None = None) -> None:
    model, tokenizer, device, identity = runtime
    _write({"type": "ready", "model": identity})
    for line_number, line in enumerate(sys.stdin, start=1):
        if not line.strip():
            continue
        request_id: str | int | None = None
        try:
            if len(line) > 2_000_000:
                raise ValueError("request line exceeds the 2 MB limit")
            request = json.loads(line)
            if not isinstance(request, dict):
                raise ValueError("request must be a JSON object")
            request_id = request.get("id")
            if not isinstance(request_id, (str, int)) or isinstance(request_id, bool):
                raise ValueError("request requires a string or integer id")
            if request.get("type") == "shutdown":
                _write({"type": "shutdown", "id": request_id})
                return
            result = generate(
                model,
                tokenizer,
                device,
                prompt=request.get("prompt"),
                system=request.get("system"),
                user=request.get("user"),
                max_new_tokens=request.get("max_new_tokens", 64),
                temperature=request.get("temperature", 0.0),
                top_p=request.get("top_p", 0.95),
                stop=request.get("stop"),
                seed=request.get("seed"),
                cache_precision=request.get("cache_precision", cache_precision),
                memory_budget_mb=request.get("memory_budget_mb", memory_budget_mb),
            )
            _write({"type": "result", "id": request_id, **result})
        except Exception as error:  # one bad request must not kill the resident model
            _write({
                "type": "error",
                "id": request_id,
                "line": line_number,
                "error": f"{type(error).__name__}: {error}",
            })


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    parser.add_argument("--threads", type=int, default=None)
    parser.add_argument("--quantization", choices=("none", "int8-dynamic", "int4-groupwise"), default="none")
    parser.add_argument("--int4-tile-groups", type=int, default=4)
    parser.add_argument("--int4-backend", choices=("pytorch", "native"), default="pytorch")
    parser.add_argument("--expert-residency-mb", type=int, default=None, help="Optional model-wide CUDA expert-weight LRU budget in MiB")
    parser.add_argument("--expert-prefetch-mb", type=int, default=None, help="Additional bounded CUDA memory for one asynchronous expert prefetch")
    parser.add_argument("--expert-pinned-host-mb", type=int, default=None, help="Bounded page-locked host-memory cache for expert weights")
    parser.add_argument("--kv-cache-precision", choices=("fp32", "fp16", "bf16", "int8"), default="fp32")
    parser.add_argument("--memory-budget-mb", type=int, default=None, help="Optional model-plus-KV accounting budget per request")
    args = parser.parse_args()
    try:
        runtime = load_runtime(
            args.checkpoint, device_name=args.device, threads=args.threads,
            quantization=args.quantization, int4_tile_groups=args.int4_tile_groups,
            int4_backend=args.int4_backend, expert_residency_mb=args.expert_residency_mb,
            expert_prefetch_mb=args.expert_prefetch_mb,
            expert_pinned_host_mb=args.expert_pinned_host_mb,
        )
    except Exception as error:
        _write({"type": "startup_error", "error": f"{type(error).__name__}: {error}"})
        raise SystemExit(2) from error
    if args.memory_budget_mb is not None and not 1 <= args.memory_budget_mb <= 1_048_576:
        parser.error("--memory-budget-mb must be between 1 and 1048576")
    run_stdio(runtime, cache_precision=args.kv_cache_precision, memory_budget_mb=args.memory_budget_mb)


if __name__ == "__main__":
    main()
