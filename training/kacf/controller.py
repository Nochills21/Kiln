"""Dataset validation and held-out calibration for KACF halting controllers.

Depth labels are never inferred from the controller's own confidence. Each
record must carry a supported provenance tag and a short evidence description.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
from typing import Any

import torch
from torch import Tensor
from torch.nn import functional as F


CALIBRATION_FORMAT = "kiln-kacf-controller-calibration-v1"
DATA_FORMAT = "kiln-kacf-controller-data-v1"
ALLOWED_LABEL_SOURCES = {
    "same_weight_quality_sweep_v1",
    "human_review_v1",
}


def load_controller_records(
    path: Path,
    *,
    vocab_size: int,
    max_seq_len: int,
    max_depth: int,
) -> list[dict[str, Any]]:
    """Load strict token/depth records; reject unprovenanced or malformed labels."""
    records: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    with path.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            try:
                item = json.loads(line)
            except json.JSONDecodeError as error:
                raise ValueError(f"invalid JSON on line {line_number}: {error}") from error
            if not isinstance(item, dict):
                raise ValueError(f"line {line_number} must be a JSON object")
            if item.get("format") != DATA_FORMAT:
                raise ValueError(f"line {line_number} has an unsupported data format")

            sample_id = item.get("sample_id")
            if not isinstance(sample_id, str) or not sample_id.strip():
                raise ValueError(f"line {line_number} requires a non-empty sample_id")
            if sample_id in seen_ids:
                raise ValueError(f"duplicate sample_id on line {line_number}: {sample_id}")
            seen_ids.add(sample_id)

            source = item.get("label_source")
            evidence = item.get("label_evidence")
            if not isinstance(source, str) or source not in ALLOWED_LABEL_SOURCES:
                raise ValueError(
                    f"line {line_number} label_source must be one of "
                    f"{sorted(ALLOWED_LABEL_SOURCES)}"
                )
            if not isinstance(evidence, str) or not evidence.strip():
                raise ValueError(f"line {line_number} requires non-empty label_evidence")

            input_ids = item.get("input_ids")
            depth_targets = item.get("depth_targets")
            if not isinstance(input_ids, list) or not isinstance(depth_targets, list):
                raise ValueError(f"line {line_number} requires input_ids and depth_targets arrays")
            if not input_ids or len(input_ids) != len(depth_targets):
                raise ValueError(f"line {line_number} arrays must have equal non-zero lengths")
            if len(input_ids) > max_seq_len:
                raise ValueError(f"line {line_number} exceeds max_seq_len={max_seq_len}")
            if any(type(value) is not int or not 0 <= value < vocab_size for value in input_ids):
                raise ValueError(f"line {line_number} contains an invalid token ID")
            if any(type(value) is not int or not 1 <= value <= max_depth for value in depth_targets):
                raise ValueError(f"line {line_number} contains an invalid depth target")

            risk = item.get("risk")
            if risk is not None:
                if (
                    not isinstance(risk, list)
                    or len(risk) != len(input_ids)
                    or any(
                        isinstance(value, bool)
                        or not isinstance(value, (int, float))
                        or not math.isfinite(float(value))
                        or not 0.0 <= float(value) <= 1.0
                        for value in risk
                    )
                ):
                    raise ValueError(f"line {line_number} risk must be [0, 1] per token")

            records.append({
                "sample_id": sample_id,
                "input_ids": input_ids,
                "depth_targets": depth_targets,
                "label_source": source,
                "label_evidence": evidence.strip(),
                "risk": risk,
            })

    if not records:
        raise ValueError("controller dataset contains no records")
    return records


def continuation_targets(depth_targets: Tensor, max_depth: int) -> Tensor:
    """Return 1 where a token should continue after a given layer."""
    if depth_targets.ndim < 1:
        raise ValueError("depth_targets must have at least one dimension")
    if max_depth < 1:
        raise ValueError("max_depth must be positive")
    if torch.any(depth_targets < 1) or torch.any(depth_targets > max_depth):
        raise ValueError("depth_targets must be in [1, max_depth]")
    layers = torch.arange(1, max_depth, device=depth_targets.device)
    return (depth_targets.unsqueeze(-1) > layers).to(dtype=torch.float32)


def _binary_metrics(logits: Tensor, targets: Tensor) -> dict[str, float]:
    probabilities = torch.sigmoid(logits)
    return {
        "binary_cross_entropy": float(F.binary_cross_entropy_with_logits(logits, targets).item()),
        "brier_score": float(torch.mean((probabilities - targets) ** 2).item()),
    }


def fit_controller_calibration(
    logits: Tensor,
    targets: Tensor,
    *,
    max_false_stop_rate: float = 0.01,
    min_samples: int = 100,
    high_risk_threshold: float = 0.30,
) -> dict[str, Any]:
    """Fit per-layer temperature scaling and a false-stop-constrained threshold.

    A false stop means the controller would stop on a token whose external
    target says more depth is required. Threshold selection is performed only
    on the supplied held-out calibration set.
    """
    if logits.ndim != 2 or targets.shape != logits.shape:
        raise ValueError("logits and targets must share shape [tokens, layers-1]")
    if logits.shape[0] < 1 or logits.shape[1] < 1:
        raise ValueError("calibration requires tokens and at least one continuation layer")
    if not logits.is_floating_point() or not torch.isfinite(logits).all():
        raise ValueError("logits must be finite floating-point values")
    if not torch.isfinite(targets).all() or torch.any((targets != 0) & (targets != 1)):
        raise ValueError("targets must be finite binary values")
    if not 0.0 <= max_false_stop_rate <= 1.0:
        raise ValueError("max_false_stop_rate must be in [0, 1]")
    if min_samples < 1:
        raise ValueError("min_samples must be positive")
    if not 0.0 <= high_risk_threshold <= 1.0:
        raise ValueError("high_risk_threshold must be in [0, 1]")

    raw_logits = logits.detach().to(device="cpu", dtype=torch.float64)
    binary_targets = targets.detach().to(device="cpu", dtype=torch.float64)
    baseline = _binary_metrics(raw_logits, binary_targets)

    grid = torch.logspace(
        math.log10(0.05), math.log10(20.0), steps=161, dtype=torch.float64
    )
    temperatures: list[float] = []
    scaled_columns: list[Tensor] = []
    for layer_index in range(raw_logits.shape[1]):
        column = raw_logits[:, layer_index]
        labels = binary_targets[:, layer_index]
        if labels.min() == labels.max():
            temperature = 1.0
        else:
            candidate_logits = column.unsqueeze(0) / grid.unsqueeze(1)
            expanded_labels = labels.unsqueeze(0).expand_as(candidate_logits)
            losses = F.binary_cross_entropy_with_logits(
                candidate_logits, expanded_labels, reduction="none"
            ).mean(dim=1)
            temperature = min(20.0, max(0.05, float(grid[int(torch.argmin(losses))].item())))
        temperatures.append(temperature)
        scaled_columns.append(column / temperature)

    scaled_logits = torch.stack(scaled_columns, dim=1)
    calibrated_metrics = _binary_metrics(scaled_logits, binary_targets)
    probabilities = torch.sigmoid(scaled_logits)
    positive = binary_targets == 1
    positive_count = int(positive.sum().item())
    negative_count = int((binary_targets == 0).sum().item())

    threshold = 0.0
    false_stop_rate = 0.0
    stop_rate = 0.0
    if positive_count:
        candidates = torch.unique(torch.cat((
            torch.zeros(1, dtype=probabilities.dtype),
            probabilities.reshape(-1),
        ))).sort().values
        for candidate in candidates:
            stopped = probabilities <= candidate
            candidate_false_stop = float((stopped & positive).sum().item()) / positive_count
            if candidate_false_stop <= max_false_stop_rate:
                threshold = float(candidate.item())
                false_stop_rate = candidate_false_stop
                stop_rate = float(stopped.float().mean().item())

    sample_count = int(raw_logits.shape[0])
    ready = sample_count >= min_samples and positive_count > 0 and negative_count > 0
    return {
        "format": CALIBRATION_FORMAT,
        "ready_for_inference": ready,
        "sample_count": sample_count,
        "decision_count": int(raw_logits.numel()),
        "layer_count": int(raw_logits.shape[1] + 1),
        "temperatures": temperatures,
        "continue_threshold": threshold,
        "max_false_stop_rate": max_false_stop_rate,
        "observed_false_stop_rate": false_stop_rate,
        "observed_stop_rate": stop_rate,
        "high_risk_threshold": high_risk_threshold,
        "metrics_before": baseline,
        "metrics_after": calibrated_metrics,
        "notes": (
            "Held-out controller calibration only; does not prove task-quality "
            "parity or safe early-exit behaviour on out-of-distribution data."
        ),
    }


def save_calibration(path: Path, artifact: dict[str, Any]) -> None:
    """Write calibration JSON atomically."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(artifact, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    os.replace(temporary, path)


def apply_controller_calibration(logits: Tensor, artifact: dict[str, Any]) -> Tensor:
    """Temperature-scale controller logits; reject unusable calibration."""
    if artifact.get("format") != CALIBRATION_FORMAT or artifact.get("ready_for_inference") is not True:
        raise ValueError("calibration artifact is not approved for inference")
    values = artifact.get("temperatures")
    if not isinstance(values, list) or len(values) != logits.shape[-1]:
        raise ValueError("calibration temperature count does not match controller logits")
    if any(
        not isinstance(value, (int, float)) or not 0.05 <= float(value) <= 20.0
        for value in values
    ):
        raise ValueError("calibration contains invalid temperatures")
    temperatures = torch.tensor(values, dtype=logits.dtype, device=logits.device)
    return torch.sigmoid(logits / temperatures)



def sha256_file(path: Path) -> str:
    """Hash a local data/checkpoint file in bounded memory."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()
