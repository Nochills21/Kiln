"""Conservative per-token KACF depth policy.

The policy consumes externally calibrated uncertainty and risk signals. It
never treats raw model logits as calibrated confidence and fails closed to
maximum depth when calibration is unavailable.
"""

from __future__ import annotations

from dataclasses import dataclass

import torch
from torch import Tensor


@dataclass(frozen=True)
class AdaptiveDepthDecision:
    token_depths: Tensor
    shallow_tokens: int
    medium_tokens: int
    deep_tokens: int
    calibration_used: bool


@dataclass(frozen=True)
class AdaptiveDepthPolicy:
    min_depth: int
    max_depth: int
    low_uncertainty: float = 0.15
    high_uncertainty: float = 0.45
    low_risk: float = 0.10
    high_risk: float = 0.30

    def __post_init__(self) -> None:
        if self.min_depth < 1 or self.max_depth < self.min_depth:
            raise ValueError("depth bounds must satisfy 1 <= min_depth <= max_depth")
        if not 0 <= self.low_uncertainty <= self.high_uncertainty:
            raise ValueError("uncertainty thresholds must be ordered in [0, 1]")
        if not 0 <= self.low_risk <= self.high_risk:
            raise ValueError("risk thresholds must be ordered in [0, 1]")

    def decide_from_continue_probabilities(
        self,
        continue_probabilities: Tensor,
        risk: Tensor,
        *,
        calibrated: bool,
        continue_threshold: float = 0.5,
    ) -> AdaptiveDepthDecision:
        """Convert calibrated per-layer continuation probabilities to budgets.

        Column zero means "continue after layer 1". The first calibrated
        probability at or below the threshold halts that token. Missing
        calibration or high risk always selects maximum depth.
        """
        if risk.ndim < 1 or continue_probabilities.shape[:-1] != risk.shape:
            raise ValueError("probability leading dimensions must match risk")
        if continue_probabilities.shape[-1] != self.max_depth - 1:
            raise ValueError("probabilities must contain max_depth - 1 continuation steps")
        if not 0.0 <= continue_threshold <= 1.0:
            raise ValueError("continue_threshold must be in [0, 1]")
        if not continue_probabilities.is_floating_point() or not risk.is_floating_point():
            raise TypeError("probabilities and risk must be floating-point tensors")
        if not torch.isfinite(continue_probabilities).all() or not torch.isfinite(risk).all():
            raise ValueError("signals must be finite")
        if torch.any(continue_probabilities < 0) or torch.any(continue_probabilities > 1):
            raise ValueError("probabilities must be in [0, 1]")
        if torch.any(risk < 0) or torch.any(risk > 1):
            raise ValueError("risk must be in [0, 1]")

        deep = torch.full_like(risk, self.max_depth, dtype=torch.long)
        if not calibrated:
            return AdaptiveDepthDecision(deep, 0, 0, deep.numel(), False)

        # Find the first layer whose controller predicts that further work
        # is unnecessary. No such layer means continue to maximum depth.
        should_stop = continue_probabilities <= continue_threshold
        if self.min_depth > 1:
            should_stop[..., : self.min_depth - 1] = False
        if self.max_depth == 1:
            return AdaptiveDepthDecision(deep, 0, 0, deep.numel(), True)
        has_stop = should_stop.any(dim=-1)
        first_stop = should_stop.to(torch.int64).argmax(dim=-1) + 1
        depths = torch.where(has_stop, first_stop, deep)
        # A risk signal above the established high-risk threshold overrides
        # the controller and forces the full available depth.
        depths = torch.where(risk > self.high_risk, deep, depths)
        shallow = depths < self.max_depth
        return AdaptiveDepthDecision(
            token_depths=depths,
            shallow_tokens=int(shallow.sum().item()),
            medium_tokens=0,
            deep_tokens=int((~shallow).sum().item()),
            calibration_used=True,
        )

    def decide(
        self,
        uncertainty: Tensor,
        risk: Tensor,
        *,
        calibrated: bool,
    ) -> AdaptiveDepthDecision:
        if uncertainty.shape != risk.shape:
            raise ValueError("uncertainty and risk must have identical shapes")
        if uncertainty.numel() == 0:
            raise ValueError("signals must contain at least one token")
        if not uncertainty.is_floating_point() or not risk.is_floating_point():
            raise TypeError("uncertainty and risk must be floating-point tensors")
        if not torch.isfinite(uncertainty).all() or not torch.isfinite(risk).all():
            raise ValueError("signals must be finite")
        if torch.any(uncertainty < 0) or torch.any(uncertainty > 1):
            raise ValueError("uncertainty must be in [0, 1]")
        if torch.any(risk < 0) or torch.any(risk > 1):
            raise ValueError("risk must be in [0, 1]")

        deep = torch.full_like(uncertainty, self.max_depth, dtype=torch.long)
        if not calibrated:
            return AdaptiveDepthDecision(
                token_depths=deep,
                shallow_tokens=0,
                medium_tokens=0,
                deep_tokens=deep.numel(),
                calibration_used=False,
            )

        middle_depth = (self.min_depth + self.max_depth + 1) // 2
        medium = torch.full_like(deep, middle_depth)
        shallow = (uncertainty <= self.low_uncertainty) & (risk <= self.low_risk)
        moderate = (
            (uncertainty <= self.high_uncertainty)
            & (risk <= self.high_risk)
            & ~shallow
        )
        depths = torch.where(shallow, self.min_depth, deep)
        depths = torch.where(moderate, medium, depths)
        return AdaptiveDepthDecision(
            token_depths=depths,
            shallow_tokens=int(shallow.sum().item()),
            medium_tokens=int(moderate.sum().item()),
            deep_tokens=int((~(shallow | moderate)).sum().item()),
            calibration_used=True,
        )
