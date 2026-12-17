import pytest

from training.kacf.memory import (
    available_system_memory_bytes,
    estimate_kv_cache_bytes,
    plan_inference_memory,
)


def test_kv_cache_estimator_accounts_for_int8_scale_overhead():
    fp32 = estimate_kv_cache_bytes(
        layers=2, heads=4, head_dim=8, batch_size=1,
        capacity=16, precision="fp32",
    )
    int8 = estimate_kv_cache_bytes(
        layers=2, heads=4, head_dim=8, batch_size=1,
        capacity=16, precision="int8",
    )
    assert fp32 == 2 * 2 * 1 * 4 * 16 * 8 * 4
    assert int8 == 2 * 2 * 1 * 4 * 16 * 8 + 2 * 2 * 1 * 4 * 16 * 4
    assert int8 < fp32


def test_memory_planner_fits_budget_and_reserves_model_and_headroom():
    plan = plan_inference_memory(
        layers=2, heads=2, head_dim=8, batch_size=1,
        model_bytes=1_000, budget_bytes=20_000,
        prompt_tokens=80, requested_new_tokens=32, max_context=128,
        precision="fp16", reserve_bytes=2_000,
    )
    assert plan.model_bytes + plan.estimated_cache_bytes <= plan.budget_bytes
    assert plan.headroom_bytes >= 2_000
    assert plan.cache_capacity == plan.prompt_capacity + plan.generation_limit
    assert plan.prompt_truncated is True
    assert plan.generation_limit >= 1


def test_memory_planner_preserves_full_short_prompt_and_requested_generation():
    plan = plan_inference_memory(
        layers=1, heads=1, head_dim=8, batch_size=1,
        model_bytes=0, budget_bytes=100_000,
        prompt_tokens=5, requested_new_tokens=8, max_context=64,
        precision="fp32",
    )
    assert plan.prompt_capacity == 5
    assert plan.generation_limit == 8
    assert plan.prompt_truncated is False


def test_memory_planner_fails_closed_when_model_or_cache_cannot_fit():
    with pytest.raises(MemoryError, match="no room"):
        plan_inference_memory(
            layers=1, heads=1, head_dim=8, batch_size=1,
            model_bytes=10_000, budget_bytes=9_999,
            prompt_tokens=4, requested_new_tokens=4, max_context=16,
        )
    with pytest.raises(MemoryError, match="cannot fit"):
        plan_inference_memory(
            layers=8, heads=8, head_dim=128, batch_size=1,
            model_bytes=0, budget_bytes=100,
            prompt_tokens=4, requested_new_tokens=4, max_context=16,
        )


def test_memory_planner_rejects_invalid_inputs():
    with pytest.raises(ValueError, match="positive integers"):
        estimate_kv_cache_bytes(
            layers=1, heads=1, head_dim=8, batch_size=1,
            capacity=0, precision="fp32",
        )
    with pytest.raises(ValueError, match="integer"):
        plan_inference_memory(
            layers=1, heads=1, head_dim=8, batch_size=1,
            model_bytes=True, budget_bytes=1000,
            prompt_tokens=4, requested_new_tokens=4, max_context=16,
        )


def test_available_memory_probe_is_optional_and_nonnegative():
    available = available_system_memory_bytes()
    assert available is None or available > 0
