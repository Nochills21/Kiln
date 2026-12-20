"""Measure process memory and incremental inference for one KACF cache mode.

Run each precision in a fresh process for comparable RSS measurements:
  python -m training.benchmarks.benchmark_kacf_memory --cache-precision fp32
  python -m training.benchmarks.benchmark_kacf_memory --cache-precision fp16
  python -m training.benchmarks.benchmark_kacf_memory --cache-precision bf16
  python -m training.benchmarks.benchmark_kacf_memory --cache-precision int8

The model is randomly initialized. This is a systems benchmark, not a quality
or production-performance claim. RSS deltas include runtime temporaries and
allocator effects; they are not a direct measurement of activation memory.
"""
from __future__ import annotations

import argparse
import json
import platform
import statistics
import time
from pathlib import Path
from typing import Any

import torch
from torch import Tensor

from training.kacf import KACFConfig, KACFModel


CACHE_DTYPES = {
    "fp32": torch.float32,
    "fp16": torch.float16,
    "bf16": torch.bfloat16,
    "int8": torch.int8,
}


def process_memory_bytes() -> dict[str, int | None]:
    """Return current and peak resident set size where the OS exposes them."""
    current = peak = None
    status = Path("/proc/self/status")
    if status.is_file():
        values: dict[str, int] = {}
        for line in status.read_text(encoding="utf-8").splitlines():
            if line.startswith(("VmRSS:", "VmHWM:")):
                key, raw, *_ = line.split()
                values[key.rstrip(":")] = int(raw) * 1024
        current = values.get("VmRSS")
        peak = values.get("VmHWM")
    if current is None:
        try:
            import psutil  # Optional; no hard dependency.
            info = psutil.Process().memory_info()
            current = int(info.rss)
            peak = int(getattr(info, "peak_wset", 0) or 0) or None
        except ImportError:
            pass
    if peak is None:
        try:
            import resource
            raw_peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            peak = int(raw_peak if platform.system() == "Darwin" else raw_peak * 1024)
        except (ImportError, AttributeError):
            pass
    return {"current_rss_bytes": current, "peak_rss_bytes": peak}


def unique_parameter_bytes(model: torch.nn.Module) -> int:
    seen: set[tuple[str, int]] = set()
    total = 0
    for tensor in list(model.parameters()) + list(model.buffers()):
        storage = tensor.untyped_storage()
        key = (str(tensor.device), storage.data_ptr())
        if key not in seen:
            seen.add(key)
            total += storage.nbytes()
    return total


def cache_storage_bytes(cache: Any) -> dict[str, int]:
    kv_bytes = sum(k.untyped_storage().nbytes() + v.untyped_storage().nbytes()
                   for k, v in cache.key_values)
    scale_bytes = 0
    if cache.key_value_scales is not None:
        scale_bytes = sum(k.untyped_storage().nbytes() + v.untyped_storage().nbytes()
                          for k, v in cache.key_value_scales)
    return {
        "kv_payload_bytes": int(kv_bytes),
        "scale_bytes": int(scale_bytes),
        "total_cache_bytes": int(kv_bytes + scale_bytes),
    }


def synchronize(device: torch.device) -> None:
    if device.type == "cuda":
        torch.cuda.synchronize(device)


def median_ms(samples: list[float]) -> float:
    return round(statistics.median(samples), 4)


def run(args: argparse.Namespace) -> dict[str, Any]:
    torch.manual_seed(args.seed)
    if args.device == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA requested but unavailable")
    device = torch.device(args.device)
    torch.set_num_threads(args.threads)

    baseline = process_memory_bytes()
    if device.type == "cuda":
        torch.cuda.reset_peak_memory_stats(device)

    config = KACFConfig(
        vocab_size=260,
        max_seq_len=args.context,
        width=args.width,
        layers=args.layers,
        heads=args.heads,
        experts=args.experts,
        expert_top_k=args.top_k,
    )
    model = KACFModel(config).to(device).eval()
    tokens = torch.randint(0, config.vocab_size, (args.batch_size, args.prompt_tokens), device=device)
    model_ready = process_memory_bytes()

    prefill_samples: list[float] = []
    decode_samples: list[float] = []
    cache = None
    with torch.inference_mode():
        for _ in range(args.warmup):
            warm = model.forward_with_cache(
                tokens, cache_capacity=args.context,
                cache_dtype=CACHE_DTYPES[args.cache_precision],
            )
            warm_cache = warm["cache"]
            model.forward_step(torch.randint(0, config.vocab_size, (args.batch_size, 1), device=device), warm_cache)
        synchronize(device)

        for _ in range(args.iterations):
            start = time.perf_counter()
            output = model.forward_with_cache(
                tokens, cache_capacity=args.context,
                cache_dtype=CACHE_DTYPES[args.cache_precision],
            )
            synchronize(device)
            prefill_samples.append((time.perf_counter() - start) * 1000)
            cache = output["cache"]
        after_prefill = process_memory_bytes()

        for _ in range(args.decode_tokens):
            next_token = torch.randint(0, config.vocab_size, (args.batch_size, 1), device=device)
            start = time.perf_counter()
            model.forward_step(next_token, cache)
            synchronize(device)
            decode_samples.append((time.perf_counter() - start) * 1000)
        after_decode = process_memory_bytes()

    assert cache is not None
    cache_bytes = cache_storage_bytes(cache)
    cuda_memory = None
    if device.type == "cuda":
        cuda_memory = {
            "peak_allocated_bytes": int(torch.cuda.max_memory_allocated(device)),
            "peak_reserved_bytes": int(torch.cuda.max_memory_reserved(device)),
        }

    def delta(after: int | None, before: int | None) -> int | None:
        return after - before if after is not None and before is not None else None

    return {
        "benchmark": "KACF process-memory and cached-decode benchmark",
        "warning": (
            "Randomly initialized model. RSS includes PyTorch/runtime allocator "
            "effects and is not an isolated activation-memory measurement. "
            "No task-quality or production-speed claim."
        ),
        "device": str(device),
        "hardware": platform.platform(),
        "python": platform.python_version(),
        "torch": torch.__version__,
        "cache_precision": args.cache_precision,
        "config": config.__dict__,
        "parameter_count": model.parameter_count,
        "model_parameter_and_buffer_bytes": unique_parameter_bytes(model),
        "batch_size": args.batch_size,
        "prompt_tokens": args.prompt_tokens,
        "decode_tokens": args.decode_tokens,
        "cache_capacity_tokens": args.context,
        "warmup_iterations": args.warmup,
        "measured_iterations": args.iterations,
        "memory": {
            "after_imports": baseline,
            "after_model_load": model_ready,
            "after_cache_prefill": after_prefill,
            "after_incremental_decode": after_decode,
            "rss_delta_model_load_bytes": delta(model_ready["current_rss_bytes"], baseline["current_rss_bytes"]),
            "rss_delta_prefill_bytes": delta(after_prefill["current_rss_bytes"], model_ready["current_rss_bytes"]),
            "rss_delta_decode_bytes": delta(after_decode["current_rss_bytes"], after_prefill["current_rss_bytes"]),
            "cache_tensor_storage": cache_bytes,
            "cuda": cuda_memory,
        },
        "latency": {
            "prefill_median_ms": median_ms(prefill_samples),
            "prefill_samples_ms": [round(x, 4) for x in prefill_samples],
            "decode_token_median_ms": median_ms(decode_samples),
            "decode_token_samples_ms": [round(x, 4) for x in decode_samples],
            "decode_tokens_per_second": round(1000 / statistics.median(decode_samples), 2),
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--cache-precision", choices=tuple(CACHE_DTYPES), default="fp32")
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--prompt-tokens", type=int, default=128)
    parser.add_argument("--decode-tokens", type=int, default=32)
    parser.add_argument("--context", type=int, default=256)
    parser.add_argument("--width", type=int, default=128)
    parser.add_argument("--layers", type=int, default=4)
    parser.add_argument("--heads", type=int, default=4)
    parser.add_argument("--experts", type=int, default=4)
    parser.add_argument("--top-k", type=int, default=2)
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--warmup", type=int, default=2)
    parser.add_argument("--iterations", type=int, default=5)
    parser.add_argument("--seed", type=int, default=23)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if min(args.batch_size, args.prompt_tokens, args.decode_tokens, args.context,
           args.width, args.layers, args.heads, args.experts, args.top_k,
           args.threads, args.iterations) < 1 or args.warmup < 0:
        parser.error("dimensions, threads and iterations must be positive; warmup must be non-negative")
    if args.prompt_tokens + args.decode_tokens > args.context:
        parser.error("prompt tokens + decode tokens cannot exceed cache context")
    if args.width % args.heads or args.top_k > args.experts:
        parser.error("width must divide evenly by heads and top-k cannot exceed experts")
    report = run(args)
    rendered = json.dumps(report, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)


if __name__ == "__main__":
    main()
