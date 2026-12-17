"""Same-checkpoint depth sweep utilities for KACF controller supervision."""

from __future__ import annotations

import math

import torch
from torch import Tensor


def select_depth_targets(
    per_depth_losses: Tensor,
    per_depth_predictions: Tensor,
    target_ids: Tensor,
    *,
    max_nll_delta: float,
) -> Tensor:
    """Select the shallowest depth that preserves a correct full-depth token.

    Inputs are [depth, sequence] tensors. A shallow candidate is accepted only
    when the full-depth model is correct, the candidate is also correct, and
    its gold-token NLL is within max_nll_delta of the full-depth NLL. Unscored
    tokens and full-depth mistakes are assigned maximum depth.
    """
    if per_depth_losses.ndim != 2 or per_depth_predictions.shape != per_depth_losses.shape:
        raise ValueError("losses and predictions must share [depth, sequence] shape")
    if target_ids.ndim != 1 or target_ids.shape[0] != per_depth_losses.shape[1]:
        raise ValueError("target_ids must match the sequence dimension")
    if per_depth_losses.shape[0] < 1 or target_ids.numel() < 1:
        raise ValueError("depth sweep inputs must be non-empty")
    if not per_depth_losses.is_floating_point() or not torch.isfinite(per_depth_losses).all():
        raise ValueError("per_depth_losses must be finite floating-point values")
    if not math.isfinite(max_nll_delta) or max_nll_delta < 0:
        raise ValueError("max_nll_delta must be finite and non-negative")

    max_depth = per_depth_losses.shape[0]
    full_losses = per_depth_losses[-1]
    full_predictions = per_depth_predictions[-1]
    scored = target_ids >= 0
    full_correct = scored & (full_predictions == target_ids)
    selected = torch.full_like(target_ids, max_depth, dtype=torch.long)

    for depth_index in range(max_depth):
        candidate_correct = per_depth_predictions[depth_index] == target_ids
        within_loss = per_depth_losses[depth_index] <= full_losses + max_nll_delta
        eligible = full_correct & candidate_correct & within_loss & (selected == max_depth)
        selected = torch.where(
            eligible,
            torch.full_like(selected, depth_index + 1),
            selected,
        )

    return selected


def sweep_quality_metrics(
    per_depth_losses: Tensor,
    per_depth_predictions: Tensor,
    target_ids: Tensor,
) -> list[dict[str, float | int]]:
    """Summarize gold-token NLL and accuracy at every uniform model depth."""
    scored = target_ids >= 0
    count = int(scored.sum().item())
    if count == 0:
        raise ValueError("a depth sweep needs at least one scored target token")
    rows: list[dict[str, float | int]] = []
    for depth_index in range(per_depth_losses.shape[0]):
        losses = per_depth_losses[depth_index][scored]
        correct = (per_depth_predictions[depth_index][scored] == target_ids[scored])
        rows.append({
            "depth": depth_index + 1,
            "mean_nll": float(losses.mean().item()),
            "token_accuracy": float(correct.float().mean().item()),
            "scored_tokens": count,
        })
    return rows
