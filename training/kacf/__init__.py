"""Kiln Adaptive Compute Fabric from-scratch neural prototype."""
from .adaptive import AdaptiveDepthDecision, AdaptiveDepthPolicy
from .controller import (
    apply_controller_calibration,
    continuation_targets,
    fit_controller_calibration,
    load_controller_records,
)
from .model import KACFConfig, KACFModel, RMSNorm, SparseSpecialists

__all__ = [
    "AdaptiveDepthDecision",
    "AdaptiveDepthPolicy",
    "apply_controller_calibration",
    "continuation_targets",
    "fit_controller_calibration",
    "load_controller_records",
    "KACFConfig",
    "KACFModel",
    "RMSNorm",
    "SparseSpecialists",
]
