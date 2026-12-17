"""Measure native INT4 kernel scaling across CPU thread counts.

Each point reloads the same checkpoint and benchmarks native vs PyTorch with
paired alternating backend order. Thread-count order rotates between rounds
to reduce systematic thermal/order bias. This is a layer microbenchmark, not
an end-to-end agent performance claim.
"""
from __future__ import annotations

import argparse
import json
import statistics
from pathlib import Path
from typing import Any

from training.benchmarks.benchmark_kacf_native_int4 import benchmark_native_int4_linear


def benchmark_thread_scaling(
    checkpoint: Path,
    *,
    thread_counts: list[int],
    repeats: int = 3,
    warmup: int = 5,
    iterations: int = 30,
    batch_sizes: list[int] | None = None,
    layer_index: int = 0,
) -> dict[str, Any]:
    if not thread_counts or any(type(value) is not int or not 1 <= value <= 256 for value in thread_counts):
        raise ValueError("thread_counts must contain integers from 1 to 256")
    if len(set(thread_counts)) != len(thread_counts):
        raise ValueError("thread_counts must not contain duplicates")
    if type(repeats) is not int or not 1 <= repeats <= 20:
        raise ValueError("repeats must be between 1 and 20")

    reports: dict[int, list[dict[str, Any]]] = {count: [] for count in thread_counts}
    for repeat in range(repeats):
        offset = repeat % len(thread_counts)
        order = thread_counts[offset:] + thread_counts[:offset]
        for count in order:
            reports[count].append(benchmark_native_int4_linear(
                checkpoint, threads=count, warmup=warmup, iterations=iterations,
                batch_sizes=batch_sizes, layer_index=layer_index,
            ))

    baseline_medians: dict[int, float] = {}
    for sample in reports.get(1, []):
        for point in sample["results"]:
            baseline_medians.setdefault(point["batch_size"], []).append(
                point["native"]["median_latency_ms"]
            )
    baseline_medians = {
        batch: statistics.median(values) for batch, values in baseline_medians.items()
    }

    summaries = []
    for count in thread_counts:
        samples = reports[count]
        batches = []
        for index, point in enumerate(samples[0]["results"]):
            batch = point["batch_size"]
            latencies = [
                sample["results"][index]["native"]["median_latency_ms"]
                for sample in samples
            ]
            median_latency = statistics.median(latencies)
            baseline = baseline_medians.get(batch)
            ratios = [
                sample["results"][index]["native_over_reference_latency_ratio"]
                for sample in samples
            ]
            batches.append({
                "batch_size": batch,
                "native_median_latency_ms_across_repeats": median_latency,
                "repeat_latencies_ms": latencies,
                "speedup_vs_one_thread": (
                    baseline / median_latency if baseline and median_latency else None
                ),
                "parallel_efficiency_vs_one_thread": (
                    baseline / median_latency / count
                    if baseline and median_latency else None
                ),
                "native_over_pytorch_ratio_median": statistics.median(ratios),
            })
        summaries.append({"threads": count, "batches": batches})

    return {
        "benchmark": "Kiln native INT4 CPU thread-scaling study",
        "warning": "Layer microbenchmark only; does not establish end-to-end agent speed or quality.",
        "checkpoint_sha256": reports[thread_counts[0]][0]["checkpoint_sha256"],
        "thread_counts": thread_counts,
        "repeats": repeats,
        "measurement_order": "rotated thread-count order; paired alternating backend order within each run",
        "summaries": summaries,
        "raw_reports": {str(count): reports[count] for count in thread_counts},
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--thread-counts", type=int, nargs="+", default=[1, 2, 4, 8])
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--warmup", type=int, default=5)
    parser.add_argument("--iterations", type=int, default=30)
    parser.add_argument("--batch-sizes", type=int, nargs="+", default=[1, 8, 32])
    parser.add_argument("--layer-index", type=int, default=0)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    report = benchmark_thread_scaling(
        args.checkpoint, thread_counts=args.thread_counts, repeats=args.repeats,
        warmup=args.warmup, iterations=args.iterations,
        batch_sizes=args.batch_sizes, layer_index=args.layer_index,
    )
    rendered = json.dumps(report, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)


if __name__ == "__main__":
    main()
