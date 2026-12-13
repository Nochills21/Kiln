from __future__ import annotations

import pytest

from training.scratch.scale_plan import estimate_scale


def test_six_b_scale_estimate_exposes_compute_and_memory_order_of_magnitude() -> None:
    result = estimate_scale("6b")
    assert 6.0 < result["parameters_billions"] < 6.2
    assert 100_000_000_000 < result["training"]["planning_training_tokens"] < 130_000_000_000
    assert result["training"]["estimated_dense_training_flops"] > 4e21
    assert result["training_memory_lower_bounds"]["combined_gib_before_activations"] > 60
    assert result["inference"]["kv_cache_gib_at_configured_context"] > 0


def test_scale_estimate_changes_with_token_budget_and_cache_precision() -> None:
    baseline = estimate_scale("nano")
    longer = estimate_scale("nano", tokens_per_parameter=40)
    fp32_cache = estimate_scale("nano", kv_cache_dtype_bytes=4)
    assert longer["training"]["planning_training_tokens"] == 2 * baseline["training"]["planning_training_tokens"]
    assert longer["training"]["estimated_dense_training_flops"] == 2 * baseline["training"]["estimated_dense_training_flops"]
    assert fp32_cache["inference"]["kv_cache_bytes_at_configured_context"] == 2 * baseline["inference"]["kv_cache_bytes_at_configured_context"]


def test_scale_estimate_rejects_invalid_assumptions() -> None:
    with pytest.raises(ValueError, match="tokens_per_parameter"):
        estimate_scale("6b", tokens_per_parameter=0)
    with pytest.raises(ValueError, match="q4_bits"):
        estimate_scale("6b", q4_bits_per_parameter=10)
    with pytest.raises(ValueError, match="kv_cache_dtype_bytes"):
        estimate_scale("6b", kv_cache_dtype_bytes=3)
