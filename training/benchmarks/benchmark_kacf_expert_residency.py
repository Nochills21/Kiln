"""Fresh-process CUDA benchmark for eager versus bounded expert residency."""

from __future__ import annotations

import argparse
import json
import statistics
import time
from pathlib import Path
from typing import Any

import torch

from training.kacf.runtime import load_runtime, generate


def percentile(values: list[float], fraction: float) -> float:
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, int(round((len(ordered) - 1) * fraction))))
    return ordered[index]


def run(args: argparse.Namespace) -> dict[str, Any]:
    if not torch.cuda.is_available():
        raise RuntimeError("the expert-residency benchmark requires CUDA")
    if args.mode == "offload" and args.expert_residency_mb is None:
        raise ValueError("--expert-residency-mb is required in offload mode")
    if args.mode == "eager" and (
        args.expert_residency_mb is not None
        or args.expert_prefetch_mb is not None
        or args.expert_pinned_host_mb is not None
    ):
        raise ValueError("--expert-residency-mb/--expert-prefetch-mb are only valid in offload mode")
    if args.mode == "offload" and args.expert_prefetch_mb is not None and args.expert_residency_mb is None:
        raise ValueError("--expert-prefetch-mb requires --expert-residency-mb")
    if args.mode == "offload" and args.expert_pinned_host_mb is not None and args.expert_residency_mb is None:
        raise ValueError("--expert-pinned-host-mb requires --expert-residency-mb")

    model, tokenizer, device, identity = load_runtime(
        args.checkpoint,
        device_name="cuda",
        threads=args.threads,
        expert_residency_mb=args.expert_residency_mb,
        expert_prefetch_mb=args.expert_prefetch_mb,
        expert_pinned_host_mb=args.expert_pinned_host_mb,
    )
    for _ in range(args.warmup):
        generate(model, tokenizer, device, prompt=args.prompt, max_new_tokens=args.new_tokens, temperature=0)
    torch.cuda.synchronize(device)
    torch.cuda.reset_peak_memory_stats(device)

    durations: list[float] = []
    completion_tokens = 0
    last_usage: dict[str, Any] = {}
    for _ in range(args.iterations):
        start = time.perf_counter()
        result = generate(
            model, tokenizer, device, prompt=args.prompt,
            max_new_tokens=args.new_tokens, temperature=0,
        )
        torch.cuda.synchronize(device)
        durations.append((time.perf_counter() - start) * 1000)
        completion_tokens += int(result["usage"]["completion_tokens"])
        last_usage = result["usage"]

    elapsed_seconds = sum(durations) / 1000
    return {
        "benchmark": "kacf-expert-residency-v1",
        "mode": args.mode,
        "checkpoint_sha256": identity["checkpoint_sha256"],
        "device": torch.cuda.get_device_name(device),
        "threads": args.threads,
        "iterations": args.iterations,
        "warmup": args.warmup,
        "prompt": args.prompt,
        "generation_limit": args.new_tokens,
        "expert_residency_config": identity["expert_residency"],
        "expert_residency_after_last_request": last_usage.get("expert_residency"),
        "pinned_host_cache_bytes": last_usage.get("expert_residency", {}).get("pinned_host_bytes"),
        "pinned_host_cache_budget_bytes": last_usage.get("expert_residency", {}).get("pinned_host_budget_bytes"),
        "median_latency_ms": statistics.median(durations),
        "p90_latency_ms": percentile(durations, 0.90),
        "completion_tokens": completion_tokens,
        "tokens_per_second": completion_tokens / elapsed_seconds if elapsed_seconds > 0 else 0.0,
        "cuda_allocated_bytes": torch.cuda.memory_allocated(device),
        "cuda_reserved_bytes": torch.cuda.memory_reserved(device),
        "cuda_peak_allocated_bytes": torch.cuda.max_memory_allocated(device),
        "cuda_peak_reserved_bytes": torch.cuda.max_memory_reserved(device),
        "measurement_scope": (
            "CUDA allocator measurements include shared model weights, the resident expert working set, "
            "KV cache and runtime allocations; host RSS and total system RAM are not measured."
        ),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--mode", choices=("eager", "offload"), required=True)
    parser.add_argument("--expert-residency-mb", type=int, default=None)
    parser.add_argument("--expert-prefetch-mb", type=int, default=None)
    parser.add_argument("--expert-pinned-host-mb", type=int, default=None)
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--warmup", type=int, default=2)
    parser.add_argument("--iterations", type=int, default=5)
    parser.add_argument("--new-tokens", type=int, default=64)
    parser.add_argument("--prompt", default="Write a small Python function that validates a JSON document.")
    args = parser.parse_args()
    if args.threads < 1 or args.warmup < 0 or args.iterations < 1 or args.new_tokens < 1:
        parser.error("threads/iterations/new-tokens must be positive and warmup must be non-negative")
    if args.expert_residency_mb is not None and not 1 <= args.expert_residency_mb <= 1_048_576:
        parser.error("--expert-residency-mb must be between 1 and 1048576")
    if args.expert_prefetch_mb is not None and not 1 <= args.expert_prefetch_mb <= 1_048_576:
        parser.error("--expert-prefetch-mb must be between 1 and 1048576")
    if args.expert_prefetch_mb is not None and args.expert_residency_mb is None:
        parser.error("--expert-prefetch-mb requires --expert-residency-mb")
    if args.expert_pinned_host_mb is not None and not 1 <= args.expert_pinned_host_mb <= 1_048_576:
        parser.error("--expert-pinned-host-mb must be between 1 and 1048576")
    if args.expert_pinned_host_mb is not None and args.expert_residency_mb is None:
        parser.error("--expert-pinned-host-mb requires --expert-residency-mb")
    print(json.dumps(run(args), indent=2))


if __name__ == "__main__":
    main()
