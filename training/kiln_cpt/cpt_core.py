"""Torch-free planning logic for Kiln continued pretraining.

Kept separate from train_cpt.py so the schedule, budget and acceptance rules
can be unit-tested anywhere, without a GPU or PyTorch installed.

The recipe follows the research brief of 2026-12-17:
- re-warm, hold, then re-decay the learning rate (a WSD schedule), because the
  base checkpoint was released after its own decay;
- replay general text from the base model's own pretraining data so a small
  model keeps its general ability (30-50% for a narrow domain);
- cap the number of passes over the small domain corpus instead of picking a
  token count, so the model adapts rather than memorises;
- accept a run only if domain perplexity improves and general perplexity does
  not get meaningfully worse.
"""

from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass
from typing import Any


def wsd_lr_factor(step: int, total_steps: int, warmup_frac: float = 0.01, decay_frac: float = 0.15, min_ratio: float = 0.1) -> float:
    """Warmup-Stable-Decay multiplier on the peak learning rate for `step` (0-based)."""
    if total_steps <= 0:
        raise ValueError("total_steps must be positive")
    warmup = max(1, int(round(total_steps * warmup_frac)))
    decay = max(1, int(round(total_steps * decay_frac)))
    decay_start = max(warmup, total_steps - decay)
    if step < warmup:
        return (step + 1) / warmup
    if step < decay_start:
        return 1.0
    progress = min(1.0, (step - decay_start + 1) / max(1, total_steps - decay_start))
    # Cosine-shaped tail from 1.0 down to min_ratio.
    return min_ratio + (1.0 - min_ratio) * 0.5 * (1.0 + math.cos(math.pi * progress))


def plan_tokens(domain_tokens: int, domain_epochs: float, replay_ratio: float) -> int:
    """Total training tokens so the domain corpus is seen `domain_epochs` times."""
    if not 0.0 <= replay_ratio < 1.0:
        raise ValueError("replay_ratio must be in [0, 1)")
    if domain_tokens <= 0 or domain_epochs <= 0:
        raise ValueError("domain_tokens and domain_epochs must be positive")
    return int(math.ceil(domain_tokens * domain_epochs / (1.0 - replay_ratio)))


def steps_for(total_tokens: int, seq_len: int, micro_batch: int, grad_accum: int) -> int:
    per_step = seq_len * micro_batch * grad_accum
    return max(1, int(math.ceil(total_tokens / per_step)))


def is_heldout(text: str, percent: int = 1) -> bool:
    """Stable hold-out decision for replay documents, by content hash."""
    digest = hashlib.sha256(" ".join(text.split()).encode("utf-8")).hexdigest()
    return int(digest[:8], 16) % 100 < percent


@dataclass(frozen=True)
class Acceptance:
    accept: bool
    domain_change: float
    general_change: float
    reasons: tuple[str, ...]

    def as_dict(self) -> dict[str, Any]:
        return {
            "accept": self.accept,
            "domain_ppl_change": round(self.domain_change, 4),
            "general_ppl_change": round(self.general_change, 4),
            "reasons": list(self.reasons),
        }


def decide(before: dict[str, float], after: dict[str, float], max_general_increase: float = 0.05, min_domain_gain: float = 0.02) -> Acceptance:
    """Accept a checkpoint only if it got better at the domain without forgetting.

    `before`/`after` hold perplexities under the keys "domain" and "general".
    Changes are relative: -0.10 means 10% lower perplexity (better).
    """
    domain = after["domain"] / before["domain"] - 1.0
    general = after["general"] / before["general"] - 1.0
    reasons = []
    if domain > -min_domain_gain:
        reasons.append(f"domain perplexity improved by less than {min_domain_gain:.0%}")
    if general > max_general_increase:
        reasons.append(f"general perplexity rose more than {max_general_increase:.0%} (forgetting)")
    if not all(math.isfinite(v) for v in (*before.values(), *after.values())):
        reasons.append("a perplexity is not finite")
    return Acceptance(accept=not reasons, domain_change=domain, general_change=general, reasons=tuple(reasons))


def choose_precision(requested: str, device_type: str, capability: tuple[int, int] | None) -> str:
    """bf16 on GPUs that do it natively (compute capability 8+ or ROCm), fp16
    with loss scaling on older NVIDIA GPUs such as Kaggle's T4/P100, fp32 on CPU."""
    if requested != "auto":
        return requested
    if device_type != "cuda":
        return "fp32"
    if capability is None or capability[0] >= 8:  # ROCm reports no NVIDIA capability
        return "bf16"
    return "fp16"
