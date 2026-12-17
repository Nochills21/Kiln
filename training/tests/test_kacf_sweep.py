import pytest
import torch

from training.kacf.sweep import select_depth_targets, sweep_quality_metrics


def test_depth_targets_select_earliest_correct_depth_within_nll_margin():
    losses = torch.tensor([
        [0.8, 0.2, 0.4, 0.3],
        [0.3, 0.3, 0.5, 0.4],
        [0.2, 0.2, 0.3, 0.5],
    ])
    predictions = torch.tensor([
        [4, 2, 7, 8],
        [4, 3, 7, 8],
        [4, 3, 6, 9],
    ])
    targets = torch.tensor([4, 3, 6, -100])
    # Token 0 can stop at depth 1; token 1 needs depth 2; token 2's
    # full-depth prediction is wrong; masked token 3 uses maximum depth.
    selected = select_depth_targets(losses, predictions, targets, max_nll_delta=0.15)
    assert selected.tolist() == [1, 2, 3, 3]


def test_depth_targets_require_full_depth_correctness():
    losses = torch.tensor([[0.1], [0.2]])
    predictions = torch.tensor([[7], [8]])
    target = torch.tensor([9])
    assert select_depth_targets(losses, predictions, target, max_nll_delta=1.0).tolist() == [2]


def test_depth_sweep_rejects_invalid_inputs():
    with pytest.raises(ValueError, match="same \\[depth, sequence\\]"):
        select_depth_targets(torch.ones((2, 3)), torch.ones((2, 2)), torch.ones(3), max_nll_delta=0.1)
    with pytest.raises(ValueError, match="non-negative"):
        select_depth_targets(torch.ones((2, 1)), torch.ones((2, 1)), torch.ones(1), max_nll_delta=-0.1)


def test_depth_metrics_report_nll_and_accuracy_per_depth():
    losses = torch.tensor([[0.5, 0.7], [0.2, 0.4]])
    predictions = torch.tensor([[1, 0], [1, 2]])
    targets = torch.tensor([1, 2])
    rows = sweep_quality_metrics(losses, predictions, targets)
    assert rows[0]["token_accuracy"] == 0.5
    assert rows[1]["token_accuracy"] == 1.0
    assert rows[1]["mean_nll"] == pytest.approx(0.3)
