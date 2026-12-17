"""Kiln Adaptive Compute Fabric from-scratch neural prototype."""
from .adaptive import AdaptiveDepthDecision, AdaptiveDepthPolicy
from .bpe_tokenizer import BytePairTokenizer
from .controller import (
    apply_controller_calibration,
    continuation_targets,
    fit_controller_calibration,
    load_controller_records,
)
from .model import KACFCache, KACFConfig, KACFModel, RMSNorm, SparseSpecialists
from .sweep import select_depth_targets, sweep_quality_metrics

__all__ = [
    "BytePairTokenizer",
    "AdaptiveDepthDecision",
    "AdaptiveDepthPolicy",
    "apply_controller_calibration",
    "continuation_targets",
    "fit_controller_calibration",
    "load_controller_records",
    "select_depth_targets",
    "sweep_quality_metrics",
    "KACFCache",
    "KACFConfig",
    "KACFModel",
    "RMSNorm",
    "SparseSpecialists",
]
