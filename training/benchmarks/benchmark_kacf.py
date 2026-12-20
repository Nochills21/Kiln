"""Reproducible KACF inference microbenchmark; reports measurements, not claims.

Example:
  python training/benchmarks/benchmark_kacf.py --device cpu --warmup 5 --iterations 30
"""

from __future__ import annotations

import argparse
import json
import platform
import statistics
import time
from pathlib import Path

import torch

from training.kacf import KACFConfig, KACFModel


def percentile(values: list[float], fraction: float) -> float:
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, int((len(ordered) - 1) * fraction + 0.5)))
    return ordered[index]


def peak_rss_bytes() -> int | None:
    try:
        import resource
        value = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        # Linux reports KiB; macOS reports bytes. Windows has no resource module.
        return int(value if platform.system() == "Darwin" else value * 1024)
    except (ImportError, AttributeError):
        return None


def synchronize(device: torch.device) -> None:
    if device.type == "cuda":
        torch.cuda.synchronize(device)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--sequence-length", type=int, default=128)
    parser.add_argument("--width", type=int, default=128)
    parser.add_argument("--layers", type=int, default=4)
    parser.add_argument("--heads", type=int, default=4)
    parser.add_argument("--experts", type=int, default=4)
    parser.add_argument("--top-k", type=int, default=2)
    parser.add_argument("--warmup", type=int, default=5)
    parser.add_argument("--iterations", type=int, default=30)
    parser.add_argument("--seed", type=int, default=23)
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()

    if min(args.batch_size, args.sequence_length, args.width, args.layers,
           args.heads, args.experts, args.top_k, args.iterations) < 1:
        parser.error("model dimensions, batch size and iterations must be positive")
    if args.warmup < 0:
        parser.error("--warmup must be non-negative")
    if args.width % args.heads:
        parser.error("--width must be divisible by --heads")
    if args.top_k > args.experts:
        parser.error("--top-k cannot exceed --experts")
    if args.device == "cuda" and not torch.cuda.is_available():
        parser.error("CUDA requested but unavailable")

    torch.manual_seed(args.seed)
    device = torch.device(args.device)
    config = KACFConfig(
        vocab_size=260,
        max_seq_len=args.sequence_length,
        width=args.width,
        layers=args.layers,
        heads=args.heads,
        experts=args.experts,
        expert_top_k=args.top_k,
    )
    model = KACFModel(config).to(device).eval()
    tokens = torch.randint(
        0, config.vocab_size, (args.batch_size, args.sequence_length), device=device
    )
    results = []

    with torch.inference_mode():
        for depth in range(1, args.layers + 1):
            for _ in range(args.warmup):
                model(tokens, depth=depth)
            synchronize(device)
            samples_ms = []
            expert_totals = torch.zeros(args.experts, dtype=torch.long)
            for _ in range(args.iterations):
                start = time.perf_counter()
                output = model(tokens, depth=depth)
                synchronize(device)
                samples_ms.append((time.perf_counter() - start) * 1000)
                for counts in output["expert_counts"]:
                    expert_totals += counts.detach().cpu()

            median_ms = statistics.median(samples_ms)
            token_count = args.batch_size * args.sequence_length
            results.append({
                "depth": depth,
                "median_latency_ms": round(median_ms, 4),
                "p90_latency_ms": round(percentile(samples_ms, 0.90), 4),
                "tokens_per_second": round(token_count * 1000 / median_ms, 2),
                "expert_assignments_by_layer_sum": expert_totals.tolist(),
            })

    report = {
        "benchmark": "KACF prototype inference",
        "warning": "Randomly initialized model; latency only, no quality claim.",
        "device": str(device),
        "hardware": platform.platform(),
        "torch_version": torch.__version__,
        "config": config.__dict__,
        "parameter_count": model.parameter_count,
        "batch_size": args.batch_size,
        "sequence_length": args.sequence_length,
        "warmup_iterations": args.warmup,
        "measured_iterations": args.iterations,
        "peak_process_rss_bytes": peak_rss_bytes(),
        "depth_results": results,
    }
    rendered = json.dumps(report, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered + "\\n", encoding="utf-8")
    print(rendered)


if __name__ == "__main__":
    main()
