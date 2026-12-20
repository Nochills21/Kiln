"""Deterministic, opt-in memory budgeting for local KACF inference.

The planner budgets model storage plus fixed-capacity KV tensors. It deliberately
does not guess activation/workspace costs; callers must leave headroom in the
budget for those and for the Python/PyTorch process.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

import torch

CachePrecision = Literal["fp32", "fp16", "bf16", "int8"]
_PRECISION_BYTES = {"fp32": 4, "fp16": 2, "bf16": 2, "int8": 1}


@dataclass(frozen=True)
class InferenceMemoryPlan:
    cache_precision: CachePrecision
    cache_capacity: int
    prompt_capacity: int
    generation_limit: int
    model_bytes: int
    estimated_cache_bytes: int
    budget_bytes: int
    headroom_bytes: int
    prompt_truncated: bool


def estimate_kv_cache_bytes(
    *, layers: int, heads: int, head_dim: int, batch_size: int,
    capacity: int, precision: CachePrecision,
) -> int:
    values = (layers, heads, head_dim, batch_size, capacity)
    if any(type(value) is not int or value < 1 for value in values):
        raise ValueError("KV dimensions and capacity must be positive integers")
    if precision not in _PRECISION_BYTES:
        raise ValueError("unsupported KV cache precision")
    payload = 2 * layers * batch_size * heads * capacity * head_dim * _PRECISION_BYTES[precision]
    # INT8 stores independent FP32 K and V scales per layer/head/token.
    scales = 2 * layers * batch_size * heads * capacity * 4 if precision == "int8" else 0
    return payload + scales


def plan_inference_memory(
    *,
    layers: int,
    heads: int,
    head_dim: int,
    batch_size: int,
    model_bytes: int,
    budget_bytes: int,
    prompt_tokens: int,
    requested_new_tokens: int,
    max_context: int,
    precision: CachePrecision = "fp32",
    reserve_bytes: int = 0,
) -> InferenceMemoryPlan:
    integers = (model_bytes, budget_bytes, prompt_tokens, requested_new_tokens,
                max_context, reserve_bytes)
    if any(type(value) is not int for value in integers):
        raise ValueError("memory plan sizes and token counts must be integers")
    if model_bytes < 0 or budget_bytes < 1 or reserve_bytes < 0:
        raise ValueError("memory budget values are out of range")
    if prompt_tokens < 1 or requested_new_tokens < 1 or max_context < 2:
        raise ValueError("prompt, generation and context must be positive")
    if precision not in _PRECISION_BYTES:
        raise ValueError("unsupported KV cache precision")
    available = budget_bytes - model_bytes - reserve_bytes
    if available < 1:
        raise MemoryError("memory budget leaves no room for KV cache after model and reserve")

    # Preserve at least one prompt token and one generation token. The
    # remaining capacity is the largest whole-token cache fitting the budget.
    per_token = estimate_kv_cache_bytes(
        layers=layers, heads=heads, head_dim=head_dim, batch_size=batch_size,
        capacity=1, precision=precision,
    )
    requested_capacity = min(max_context, prompt_tokens + requested_new_tokens)
    cache_capacity = min(requested_capacity, available // per_token)
    if cache_capacity < 2:
        raise MemoryError(
            "memory budget cannot fit one prompt token and one generated token"
        )
    generation_limit = min(requested_new_tokens, cache_capacity - 1)
    prompt_capacity = cache_capacity - generation_limit
    # If the requested prompt is short, release unused prompt reservation to
    # generation while never exceeding the model's context limit.
    prompt_capacity = min(prompt_capacity, max(1, prompt_tokens))
    generation_limit = min(requested_new_tokens, cache_capacity - prompt_capacity)
    estimated = estimate_kv_cache_bytes(
        layers=layers, heads=heads, head_dim=head_dim, batch_size=batch_size,
        capacity=cache_capacity, precision=precision,
    )
    return InferenceMemoryPlan(
        cache_precision=precision,
        cache_capacity=cache_capacity,
        prompt_capacity=prompt_capacity,
        generation_limit=generation_limit,
        model_bytes=model_bytes,
        estimated_cache_bytes=estimated,
        budget_bytes=budget_bytes,
        headroom_bytes=budget_bytes - model_bytes - estimated,
        prompt_truncated=prompt_tokens > prompt_capacity,
    )


def available_system_memory_bytes() -> int | None:
    """Best-effort available system RAM; returns None when not discoverable."""
    try:
        with open("/proc/meminfo", encoding="ascii") as handle:
            for line in handle:
                if line.startswith("MemAvailable:"):
                    return int(line.split()[1]) * 1024
    except (OSError, ValueError):
        pass
    try:
        import psutil  # Optional; do not make it a runtime dependency.
        return int(psutil.virtual_memory().available)
    except ImportError:
        return None
