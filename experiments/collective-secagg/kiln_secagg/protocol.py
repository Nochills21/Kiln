"""Synthetic fixed-vector contract for the Flower SecAgg+ lab.

This module contains no user-data access, contribution upload, or cryptography.
Flower's pinned SecAgg+ workflow performs the cryptographic protocol.
"""
from __future__ import annotations

import numpy as np

OUTCOME_COUNT = 4
DROPOUT_STAGES = {
    "none": "none",
    "setup": "setup",
    "share_keys": "share_keys",
    "collect_masked_vectors": "collect_masked_vectors",
    "unmask": "unmask",
}

DROPOUT_EXPECTATIONS = {
    "none": "aggregate",
    "setup": "abort",
    "share_keys": "abort",
    "collect_masked_vectors": "aggregate",
    "unmask": "aggregate",
}

OUTCOME_LABELS = (
    "verified-success",
    "verified-repair",
    "verified-failure",
    "regression",
)


def synthetic_outcome_vector(partition_id: int) -> np.ndarray:
    """Return one deterministic one-hot vector for a synthetic client."""
    if isinstance(partition_id, bool) or not isinstance(partition_id, int) or partition_id < 0:
        raise ValueError("partition_id must be a non-negative integer")
    vector = np.zeros(OUTCOME_COUNT, dtype=np.float32)
    vector[partition_id % OUTCOME_COUNT] = 1.0
    return vector


def expected_synthetic_counts(
    cohort_size: int, dropped_partition_ids: list[int] | None = None
) -> np.ndarray:
    """Return the deterministic aggregate, excluding clients lost pre-upload."""
    if isinstance(cohort_size, bool) or not isinstance(cohort_size, int) or cohort_size < 1:
        raise ValueError("cohort_size must be a positive integer")
    dropped = dropped_partition_ids or []
    if (
        not isinstance(dropped, list)
        or any(isinstance(item, bool) or not isinstance(item, int) for item in dropped)
        or len(set(dropped)) != len(dropped)
        or any(item < 0 or item >= cohort_size for item in dropped)
    ):
        raise ValueError("dropped partition IDs must be unique valid cohort indices")
    excluded = set(dropped)
    participants = np.array(
        [item for item in range(cohort_size) if item not in excluded],
        dtype=np.int64,
    )
    if participants.size == 0:
        return np.zeros(OUTCOME_COUNT, dtype=np.int64)
    return np.bincount(participants % OUTCOME_COUNT, minlength=OUTCOME_COUNT)


def decode_aggregate_mean(mean_vector: np.ndarray, cohort_size: int) -> np.ndarray:
    """Convert Flower's aggregate mean into counts; never accepts client records.

    Rounding is accepted only when it produces a complete integer cohort. This
    prevents a plausible-looking mean from silently losing or inventing clients.
    """
    if isinstance(cohort_size, bool) or not isinstance(cohort_size, int) or cohort_size < 1:
        raise ValueError("cohort_size must be a positive integer")
    try:
        values = np.asarray(mean_vector, dtype=np.float64)
    except (TypeError, ValueError, OverflowError) as error:
        raise ValueError("aggregate must be a numeric four-element vector") from error
    if values.shape != (OUTCOME_COUNT,) or not np.isfinite(values).all():
        raise ValueError("aggregate must be a finite four-element vector")
    if np.any(values < -0.02) or np.any(values > 1.02):
        raise ValueError("aggregate proportions are outside the expected bounds")
    if not np.isclose(float(values.sum()), 1.0, atol=0.02):
        raise ValueError("aggregate proportions do not sum to one")
    counts = np.rint(values * cohort_size).astype(np.int64)
    if int(counts.sum()) != cohort_size:
        raise ValueError("rounded aggregate counts do not match the completed cohort")
    if np.any(counts < 0):
        raise ValueError("aggregate counts cannot be negative")
    return counts
