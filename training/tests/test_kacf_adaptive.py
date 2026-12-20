import pytest
import torch

from training.kacf import AdaptiveDepthPolicy


def test_uncalibrated_signals_fail_closed_to_maximum_depth():
    policy = AdaptiveDepthPolicy(min_depth=1, max_depth=6)
    uncertainty = torch.tensor([[0.0, 0.01, 0.02]])
    risk = torch.tensor([[0.0, 0.0, 0.0]])
    decision = policy.decide(uncertainty, risk, calibrated=False)
    assert decision.token_depths.tolist() == [[6, 6, 6]]
    assert decision.deep_tokens == 3
    assert decision.calibration_used is False


def test_calibrated_signals_choose_shallow_medium_and_deep_depths():
    policy = AdaptiveDepthPolicy(min_depth=1, max_depth=6)
    uncertainty = torch.tensor([[0.05, 0.30, 0.90]])
    risk = torch.tensor([[0.02, 0.20, 0.80]])
    decision = policy.decide(uncertainty, risk, calibrated=True)
    assert decision.token_depths.tolist() == [[1, 4, 6]]
    assert (decision.shallow_tokens, decision.medium_tokens, decision.deep_tokens) == (1, 1, 1)


def test_high_risk_forces_deep_computation_even_with_low_uncertainty():
    policy = AdaptiveDepthPolicy(min_depth=2, max_depth=5)
    decision = policy.decide(
        torch.tensor([0.01]), torch.tensor([0.99]), calibrated=True
    )
    assert decision.token_depths.item() == 5


def test_policy_rejects_invalid_or_nonfinite_signals():
    policy = AdaptiveDepthPolicy(min_depth=1, max_depth=4)
    with pytest.raises(ValueError, match="identical shapes"):
        policy.decide(torch.zeros(2), torch.zeros(3), calibrated=True)
    with pytest.raises(ValueError, match="finite"):
        policy.decide(torch.tensor([float("nan")]), torch.zeros(1), calibrated=True)
    with pytest.raises(ValueError, match="in \\[0, 1\\]"):
        policy.decide(torch.tensor([1.2]), torch.zeros(1), calibrated=True)


def test_policy_validates_depth_and_threshold_configuration():
    with pytest.raises(ValueError, match="depth bounds"):
        AdaptiveDepthPolicy(min_depth=0, max_depth=4)
    with pytest.raises(ValueError, match="ordered"):
        AdaptiveDepthPolicy(min_depth=1, max_depth=4, low_risk=0.5, high_risk=0.2)



def test_calibrated_controller_stops_at_first_low_continue_probability():
    policy = AdaptiveDepthPolicy(min_depth=1, max_depth=4, high_risk=0.3)
    probabilities = torch.tensor([
        [[0.9, 0.8, 0.7], [0.2, 0.9, 0.9], [0.9, 0.3, 0.9]],
    ])
    risk = torch.tensor([[0.1, 0.1, 0.8]])
    decision = policy.decide_from_continue_probabilities(
        probabilities, risk, calibrated=True, continue_threshold=0.5
    )
    assert decision.token_depths.tolist() == [[4, 1, 4]]
    assert decision.shallow_tokens == 1
    assert decision.deep_tokens == 2


def test_uncalibrated_controller_always_uses_maximum_depth():
    policy = AdaptiveDepthPolicy(min_depth=1, max_depth=4)
    probabilities = torch.zeros((1, 3, 3))
    risk = torch.zeros((1, 3))
    decision = policy.decide_from_continue_probabilities(
        probabilities, risk, calibrated=False
    )
    assert decision.token_depths.tolist() == [[4, 4, 4]]
    assert decision.calibration_used is False


def test_controller_policy_rejects_invalid_probability_shapes_and_values():
    policy = AdaptiveDepthPolicy(min_depth=1, max_depth=3)
    with pytest.raises(ValueError, match="max_depth - 1"):
        policy.decide_from_continue_probabilities(
            torch.zeros((1, 2, 1)), torch.zeros((1, 2)), calibrated=True
        )
    with pytest.raises(ValueError, match="finite"):
        policy.decide_from_continue_probabilities(
            torch.tensor([[[float("nan"), 0.2]]]),
            torch.zeros((1, 1)), calibrated=True
        )



def test_controller_policy_respects_minimum_depth():
    policy = AdaptiveDepthPolicy(min_depth=2, max_depth=4)
    decision = policy.decide_from_continue_probabilities(
        torch.zeros((1, 1, 3)), torch.zeros((1, 1)), calibrated=True
    )
    assert decision.token_depths.item() == 2


def test_single_layer_controller_is_valid():
    policy = AdaptiveDepthPolicy(min_depth=1, max_depth=1)
    decision = policy.decide_from_continue_probabilities(
        torch.zeros((1, 2, 0)), torch.zeros((1, 2)), calibrated=True
    )
    assert decision.token_depths.tolist() == [[1, 1]]
