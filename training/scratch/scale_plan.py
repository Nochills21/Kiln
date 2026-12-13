"""Estimate storage, KV-cache and training-compute scale for Kiln Foundry."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from .config import get_preset


GIB = 1024 ** 3


def estimate_scale(
    preset: str,
    *,
    tokens_per_parameter: float = 20.0,
    q4_bits_per_parameter: float = 4.5,
    kv_cache_dtype_bytes: int = 2,
) -> dict[str, Any]:
    if tokens_per_parameter <= 0:
        raise ValueError("tokens_per_parameter must be positive")
    if not 2.0 <= q4_bits_per_parameter <= 8.0:
        raise ValueError("q4_bits_per_parameter must be between 2 and 8")
    if kv_cache_dtype_bytes not in {1, 2, 4}:
        raise ValueError("kv_cache_dtype_bytes must be 1, 2, or 4")

    config = get_preset(preset)
    parameters = config.estimated_parameters()
    training_tokens = int(parameters * tokens_per_parameter)
    training_flops = 6 * parameters * training_tokens

    bf16_weights = parameters * 2
    fp32_weights = parameters * 4
    q4_weights = parameters * (q4_bits_per_parameter / 8)
    adam_moments_fp32 = parameters * 8
    bf16_gradients = parameters * 2

    kv_cache = (
        2
        * config.n_layer
        * config.n_kv_head
        * config.head_dim
        * config.block_size
        * kv_cache_dtype_bytes
    )

    return {
        "schema": "kiln.foundry.scale-estimate.v1",
        "preset": preset,
        "parameters": parameters,
        "parameters_billions": round(parameters / 1e9, 4),
        "context_tokens": config.block_size,
        "architecture": config.to_dict(),
        "training": {
            "tokens_per_parameter_assumption": tokens_per_parameter,
            "planning_training_tokens": training_tokens,
            "estimated_dense_training_flops": training_flops,
            "estimated_dense_training_flops_scientific": f"{training_flops:.3e}",
            "note": (
                "A rough compute-planning estimate, not a guaranteed optimum. "
                "It excludes data preprocessing, evaluation, failed runs, "
                "communication overhead and post-training."
            ),
        },
        "storage": {
            "bf16_weights_bytes": bf16_weights,
            "bf16_weights_gib": round(bf16_weights / GIB, 2),
            "fp32_weights_bytes": fp32_weights,
            "fp32_weights_gib": round(fp32_weights / GIB, 2),
            "q4_estimated_weights_bytes": int(q4_weights),
            "q4_estimated_weights_gib": round(q4_weights / GIB, 2),
            "note": (
                "Q4 uses an approximate average bits-per-parameter figure. "
                "Real file sizes depend on quantization format, block scales, "
                "metadata and tensors that remain at higher precision."
            ),
        },
        "training_memory_lower_bounds": {
            "bf16_weights_gib": round(bf16_weights / GIB, 2),
            "bf16_gradients_gib": round(bf16_gradients / GIB, 2),
            "adam_fp32_moments_gib": round(adam_moments_fp32 / GIB, 2),
            "combined_gib_before_activations": round(
                (bf16_weights + bf16_gradients + adam_moments_fp32) / GIB, 2
            ),
            "note": (
                "A rough replicated-training lower bound, not a GPU-memory "
                "fit guarantee. Activations, temporary buffers, allocator "
                "fragmentation, optimizer implementation and communication "
                "buffers add more memory. Multi-GPU sharding is required for "
                "the 6B target on ordinary workstation GPUs."
            ),
        },
        "inference": {
            "kv_cache_dtype_bytes": kv_cache_dtype_bytes,
            "kv_cache_bytes_at_configured_context": kv_cache,
            "kv_cache_gib_at_configured_context": round(kv_cache / GIB, 3),
            "note": (
                "KV-cache estimate for one sequence and the configured context. "
                "Batch size multiplies this approximately linearly."
            ),
        },
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preset", choices=["smoke", "nano", "desktop", "1b", "3b", "6b"], default="6b")
    parser.add_argument("--tokens-per-parameter", type=float, default=20.0)
    parser.add_argument("--q4-bits-per-parameter", type=float, default=4.5)
    parser.add_argument("--kv-cache-dtype-bytes", type=int, choices=[1, 2, 4], default=2)
    parser.add_argument("--output", type=Path, default=None)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    result = estimate_scale(
        args.preset,
        tokens_per_parameter=args.tokens_per_parameter,
        q4_bits_per_parameter=args.q4_bits_per_parameter,
        kv_cache_dtype_bytes=args.kv_cache_dtype_bytes,
    )
    rendered = json.dumps(result, indent=2, sort_keys=True)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
