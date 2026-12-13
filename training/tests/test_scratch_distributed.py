from __future__ import annotations

import pytest

from training.scratch.train_distributed import (
    effective_batch_tokens,
    rank_seed,
)


def test_effective_batch_tokens_accounts_for_all_data_parallel_axes() -> None:
    assert effective_batch_tokens(
        world_size=4,
        batch_size=2,
        grad_accum=8,
        block_size=4096,
    ) == 262_144


@pytest.mark.parametrize(
    "values",
    [
        {"world_size": 0, "batch_size": 1, "grad_accum": 1, "block_size": 8},
        {"world_size": 2, "batch_size": -1, "grad_accum": 1, "block_size": 8},
        {"world_size": 2, "batch_size": 1, "grad_accum": 0, "block_size": 8},
        {"world_size": 2, "batch_size": 1, "grad_accum": 1, "block_size": 0},
        {"world_size": 2.0, "batch_size": 1, "grad_accum": 1, "block_size": 8},
        {"world_size": True, "batch_size": 1, "grad_accum": 1, "block_size": 8},
    ],
)
def test_effective_batch_tokens_rejects_invalid_dimensions(values: dict) -> None:
    with pytest.raises(ValueError):
        effective_batch_tokens(**values)


def test_rank_seeds_are_reproducible_but_distinct_between_ranks() -> None:
    assert rank_seed(1337, rank=0, step=9) == rank_seed(1337, rank=0, step=9)
    assert rank_seed(1337, rank=0, step=9) != rank_seed(1337, rank=1, step=9)
    assert rank_seed(1337, rank=0, step=9) != rank_seed(1337, rank=0, step=10)


def test_rank_seed_is_non_negative_and_bounded() -> None:
    for rank in (0, 1, 15, 1024):
        for step in (0, 1, 10_000):
            seed = rank_seed(42, rank, step, stream=3)
            assert 0 <= seed < 2**32 - 1
