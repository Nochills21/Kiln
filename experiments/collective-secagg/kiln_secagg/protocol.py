"""Synthetic fixed-vector contract for the Flower SecAgg+ lab.

This module contains no user-data access, contribution upload, or cryptography.
Flower's pinned SecAgg+ workflow performs the cryptographic protocol.
"""
from __future__ import annotations

import numpy as np

OUTCOME_COUNT = 4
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


def expected_synthetic_counts(cohort_size: int) -> np.ndarray:
    """Return the known aggregate for the deterministic synthetic cohort."""
    if isinstance(cohort_size, bool) or not isinstance(cohort_size, int) or cohort_size < 1:
        raise ValueError("cohort_size must be a positive integer")
    return np.bincount(
        np.arange(cohort_size, dtype=np.int64) % OUTCOME_COUNT,
        minlength=OUTCOME_COUNT,
    )


def decode_aggregate_mean(mean_vector: np.ndarray, cohort_size: int) -> np.ndarray:
    """Convert Flower's aggregate mean into counts; never accepts client records."""
    if isinstance(cohort_size, bool) or not isinstance(cohort_size, int) or cohort_size < 1:
        raise ValueError("cohort_size must be a positive integer")
    values = np.asarray(mean_vector, dtype=np.float64)
    if values.shape != (OUTCOME_COUNT,) or not np.isfinite(values).all():
        raise ValueError("aggregate must be a finite four-element vector")
    if np.any(values < -0.02) or np.any(values > 1.02):
        raise ValueError("aggregate proportions are outside the expected bounds")
    if not np.isclose(float(values.sum()), 1.0, atol=0.02):
        raise ValueError("aggregate proportions do not sum to one")
    return np.rint(values * cohort_size).astype(np.int64)
