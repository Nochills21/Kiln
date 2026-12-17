"""Regression tests for bounded multi-group INT4 execution tiles."""
import math

import pytest
import torch
from torch.nn import functional as F

from training.kacf.quantization import Int4Linear


@pytest.mark.parametrize("tile_groups", [1, 2, 4, 8])
@pytest.mark.parametrize("in_features", [17, 70, 129])
def test_multi_group_tiles_match_full_dequantized_reference(tile_groups, in_features):
    torch.manual_seed(100 + in_features + tile_groups)
    source = torch.nn.Linear(in_features, 23, bias=True)
    layer = Int4Linear(source, group_size=16, tile_groups=tile_groups)
    inputs = torch.randn(2, 3, in_features)
    reference = F.linear(inputs, layer.dequantize_weight(), layer.bias)
    actual = layer(inputs)
    torch.testing.assert_close(actual, reference, rtol=1e-5, atol=1e-5)


def test_tiled_forward_never_calls_full_matrix_dequantizer(monkeypatch):
    layer = Int4Linear(torch.nn.Linear(257, 31), group_size=32, tile_groups=3)
    inputs = torch.randn(4, 257)
    expected = F.linear(inputs, layer.dequantize_weight())

    def forbidden(*args, **kwargs):
        raise AssertionError("forward attempted full-matrix dequantization")

    monkeypatch.setattr(layer, "dequantize_weight", forbidden)
    torch.testing.assert_close(layer(inputs), expected, rtol=1e-5, atol=1e-5)


def test_temporary_dequantized_tile_is_bounded_by_configured_group_count(monkeypatch):
    group_size = 16
    tile_groups = 2
    layer = Int4Linear(
        torch.nn.Linear(257, 29), group_size=group_size, tile_groups=tile_groups
    )
    original_linear = F.linear
    observed_widths = []

    def recording_linear(inputs, weight, bias=None):
        observed_widths.append(weight.shape[-1])
        return original_linear(inputs, weight, bias)

    monkeypatch.setattr("training.kacf.quantization.F.linear", recording_linear)
    layer(torch.randn(3, 257))

    group_count = layer.padded_in_features // group_size
    assert len(observed_widths) == math.ceil(group_count / tile_groups)
    assert max(observed_widths) <= group_size * tile_groups
    assert sum(observed_widths) == layer.in_features


@pytest.mark.parametrize("tile_groups", [0, -1, 257, True, 1.5])
def test_invalid_tile_group_counts_are_rejected(tile_groups):
    with pytest.raises(ValueError, match="tile_groups"):
        Int4Linear(torch.nn.Linear(32, 8), tile_groups=tile_groups)


def test_default_tile_groups_reduce_matmul_launch_count_from_one_per_group():
    layer = Int4Linear(torch.nn.Linear(1024, 16), group_size=32)
    assert layer.tile_groups == 4
    assert layer.padded_in_features // layer.group_size == 32
