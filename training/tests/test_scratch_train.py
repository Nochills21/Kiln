from __future__ import annotations

import numpy as np
import torch

from training.scratch.train import get_batch, learning_rate_at


def test_batch_is_a_contiguous_next_token_window() -> None:
    tokens = np.arange(100, dtype=np.uint32)
    x, targets = get_batch(
        tokens,
        batch_size=4,
        block_size=12,
        device=torch.device("cpu"),
    )
    assert x.shape == (4, 12)
    assert targets.shape == (4, 12)
    assert torch.equal(x, targets)
    assert torch.equal(x[:, 1:], targets[:, 1:])


def test_learning_rate_warmup_and_cosine_decay() -> None:
    peak = 1e-3
    minimum = 1e-4
    assert learning_rate_at(
        0, max_steps=10, warmup_steps=2, peak_lr=peak, min_lr=minimum
    ) == peak / 2
    assert learning_rate_at(
        1, max_steps=10, warmup_steps=2, peak_lr=peak, min_lr=minimum
    ) == peak
    assert learning_rate_at(
        10, max_steps=10, warmup_steps=2, peak_lr=peak, min_lr=minimum
    ) == minimum
