import pytest
import torch

from training.train.train_kacf import summarize_router_load


def test_router_load_summary_identifies_collapsed_experts():
    result = summarize_router_load([
        torch.tensor([8, 0, 0, 0]),
        torch.tensor([2, 2, 2, 2]),
    ])
    assert result[0]["dead_experts"] == 3
    assert result[0]["normalized_entropy"] == pytest.approx(0.0)
    assert result[0]["max_to_mean_load"] == pytest.approx(4.0)
    assert result[1]["dead_experts"] == 0
    assert result[1]["normalized_entropy"] == pytest.approx(1.0)
    assert result[1]["max_to_mean_load"] == pytest.approx(1.0)


def test_router_load_summary_handles_empty_assignments_without_nan():
    result = summarize_router_load([torch.zeros(4, dtype=torch.long)])
    assert result[0]["assignments"] == 0
    assert result[0]["dead_experts"] == 4
    assert result[0]["normalized_entropy"] == 0.0
    assert result[0]["max_to_mean_load"] == 0.0
    assert result[0]["load_coefficient_of_variation"] == 0.0


def test_router_load_summary_rejects_invalid_counts():
    with pytest.raises(ValueError, match="non-empty vector"):
        summarize_router_load([torch.empty(0)])
    with pytest.raises(ValueError, match="cannot be negative"):
        summarize_router_load([torch.tensor([1, -1])])
