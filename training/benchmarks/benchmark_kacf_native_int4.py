"""Microbenchmark native INT4 Linear execution against the PyTorch reference.

Both backends reuse the exact same packed weights, scales and bias from one
checkpoint. This isolates the Linear kernel more directly than full-model
generation; it is still a microbenchmark, not a workload-level speedup claim.
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import statistics
import sys
import time
from pathlib import Path
from typing import Any

import torch

try:
    import resource
except ImportError:  # Windows
    resource = None

from training.kacf.quantization import Int4Linear
from training.kacf.runtime import load_runtime


def _process_peak_rss_bytes() -> int | None:
    """Return whole-process peak RSS; this is not model-only memory."""
    if resource is None:
        return None
    try:
        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    except (AttributeError, OSError, ValueError):
        return None
    # macOS reports bytes; Linux and the other supported Unix targets report KiB.
    return int(peak if sys.platform == "darwin" else peak * 1024)


def _process_cpu_affinity_count() -> int | None:
    """Return CPUs available to this process when the OS exposes affinity."""
    getter = getattr(os, "sched_getaffinity", None)
    if getter is None:
        return None
    try:
        return len(getter(0))
    except (OSError, NotImplementedError):
        return None


def _summarize(timings: list[float], output: torch.Tensor, batch_size: int) -> dict[str, Any]:
    ordered = sorted(timings)
    median_ms = statistics.median(timings)
    p90_ms = ordered[min(len(ordered) - 1, int((len(ordered) - 1) * 0.9 + 0.5))]
    return {
        "iterations": len(timings),
        "median_latency_ms": median_ms,
        "p90_latency_ms": p90_ms,
        "vectors_per_second": (
            batch_size * 1000.0 / median_ms if median_ms > 0 else None
        ),
        "output": output,
    }


def _measure_pair(
    layer: Int4Linear,
    inputs: torch.Tensor,
    *,
    warmup: int,
    iterations: int,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Interleave backend timings to reduce systematic order and thermal bias."""
    for backend in ("native", "pytorch"):
        layer.backend = backend
        for _ in range(warmup):
            layer(inputs)

    timings = {"native": [], "pytorch": []}
    outputs: dict[str, torch.Tensor] = {}
    with torch.inference_mode():
        for iteration in range(iterations):
            order = ("native", "pytorch") if iteration % 2 == 0 else ("pytorch", "native")
            for backend in order:
                layer.backend = backend
                start = time.perf_counter()
                output = layer(inputs)
                if output.device.type == "cuda":
                    torch.cuda.synchronize(output.device)
                timings[backend].append((time.perf_counter() - start) * 1000.0)
                outputs[backend] = output

    return (
        _summarize(timings["native"], outputs["native"], inputs.shape[0]),
        _summarize(timings["pytorch"], outputs["pytorch"], inputs.shape[0]),
    )


def benchmark_native_int4_linear(
    checkpoint: Path,
    *,
    threads: int = 1,
    warmup: int = 5,
    iterations: int = 30,
    batch_sizes: list[int] | None = None,
    layer_index: int = 0,
) -> dict[str, Any]:
    if warmup < 0 or warmup > 10_000:
        raise ValueError("warmup must be between 0 and 10000")
    if iterations < 1 or iterations > 100_000:
        raise ValueError("iterations must be between 1 and 100000")
    if type(layer_index) is not int or layer_index < 0:
        raise ValueError("layer_index must be a non-negative integer")
    batch_sizes = [1, 8, 32] if batch_sizes is None else batch_sizes
    if not batch_sizes or any(type(size) is not int or size < 1 or size > 65536 for size in batch_sizes):
        raise ValueError("batch_sizes must contain integers from 1 to 65536")

    model, _, device, identity = load_runtime(
        checkpoint,
        device_name="cpu",
        threads=threads,
        quantization="int4-groupwise",
        int4_backend="native",
    )
    layers = [module for module in model.modules() if isinstance(module, Int4Linear)]
    if layer_index >= len(layers):
        raise ValueError(f"layer_index {layer_index} is out of range for {len(layers)} INT4 layers")
    layer = layers[layer_index]
    results = []

    for batch_size in batch_sizes:
        inputs = torch.randn(batch_size, layer.in_features, device=device)
        native, reference = _measure_pair(
            layer, inputs, warmup=warmup, iterations=iterations
        )
        native_output = native.pop("output")
        reference_output = reference.pop("output")
        difference = (native_output - reference_output).float()
        max_abs_error = float(difference.abs().max().item())
        rmse = float(torch.sqrt(torch.mean(difference.square())).item())
        results.append({
            "batch_size": batch_size,
            "input_features": layer.in_features,
            "output_features": layer.out_features,
            "group_size": layer.group_size,
            "native": native,
            "pytorch_reference": reference,
            "native_over_reference_latency_ratio": (
                native["median_latency_ms"] / reference["median_latency_ms"]
                if reference["median_latency_ms"] else None
            ),
            "max_abs_error": max_abs_error,
            "rmse": rmse,
        })

    return {
        "benchmark": "Kiln native INT4 Linear microbenchmark",
        "warning": "Microbenchmark results do not establish end-to-end agent speedups.",
        "checkpoint_sha256": identity["checkpoint_sha256"],
        "hardware": platform.platform(),
        "processor": platform.processor() or "unknown",
        "machine": platform.machine(),
        "logical_cpu_count": os.cpu_count(),
        "process_cpu_affinity_count": _process_cpu_affinity_count(),
        "process_peak_rss_bytes": _process_peak_rss_bytes(),
        "process_peak_rss_scope": "whole Python benchmark process high-water mark; includes interpreter, PyTorch, extension and model; not model-only RAM",
        "torch_version": torch.__version__,
        "threads": threads,
        "torch_threads": torch.get_num_threads(),
        "kernel": identity["int4_kernel"],
        "timing_method": "paired alternating backend order",
        "model_weight_bytes": identity["model_weight_bytes"],
        "selected_layer_index": layer_index,
        "results": results,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--threads", type=int, default=1)
    parser.add_argument("--warmup", type=int, default=5)
    parser.add_argument("--iterations", type=int, default=30)
    parser.add_argument("--batch-sizes", type=int, nargs="+", default=[1, 8, 32])
    parser.add_argument("--layer-index", type=int, default=0)
    args = parser.parse_args()
    report = benchmark_native_int4_linear(
        args.checkpoint,
        threads=args.threads,
        warmup=args.warmup,
        iterations=args.iterations,
        batch_sizes=args.batch_sizes,
        layer_index=args.layer_index,
    )
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
