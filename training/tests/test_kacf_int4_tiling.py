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
    expected = F.linear(inputs, layer.dequantize_weight(), layer.bias)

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

def test_runtime_exposes_and_reports_int4_tile_group_setting(tmp_path):
    from training.tests.test_kacf_runtime import write_checkpoint
    from training.kacf.runtime import load_runtime

    checkpoint = tmp_path / "int4-tiles.pt"
    write_checkpoint(checkpoint)
    model, _, _, identity = load_runtime(
        checkpoint,
        device_name="cpu",
        threads=1,
        quantization="int4-groupwise",
        int4_tile_groups=2,
    )
    layers = [module for module in model.modules() if isinstance(module, Int4Linear)]
    assert layers
    assert all(layer.tile_groups == 2 for layer in layers)
    assert identity["int4_tile_groups"] == 2


def test_runtime_rejects_invalid_int4_tile_group_setting(tmp_path):
    from training.tests.test_kacf_runtime import write_checkpoint
    from training.kacf.runtime import load_runtime

    checkpoint = tmp_path / "int4-invalid-tiles.pt"
    write_checkpoint(checkpoint)
    with pytest.raises(ValueError, match="int4_tile_groups"):
        load_runtime(
            checkpoint,
            device_name="cpu",
            threads=1,
            quantization="int4-groupwise",
            int4_tile_groups=0,
        )


def test_runtime_reports_bounded_fp32_weight_tile_memory(tmp_path):
    from training.tests.test_kacf_runtime import write_checkpoint
    from training.kacf.runtime import load_runtime

    checkpoint = tmp_path / "int4-memory-estimate.pt"
    write_checkpoint(checkpoint)
    model, _, _, identity = load_runtime(
        checkpoint,
        device_name="cpu",
        threads=1,
        quantization="int4-groupwise",
        int4_tile_groups=2,
    )
    expected = max(
        layer.out_features * min(2 * layer.group_size, layer.in_features) * 4
        for layer in model.modules() if isinstance(layer, Int4Linear)
    )
    assert identity["int4_max_temp_tile_weight_bytes"] == expected
    assert expected > 0


def test_native_int4_cpu_kernel_matches_pytorch_reference_and_preserves_shape():
    import shutil
    from torch.utils.cpp_extension import is_ninja_available
    from training.kacf.quantization import Int4Linear

    if not is_ninja_available() or not (
        shutil.which("c++") or shutil.which("g++") or shutil.which("clang++")
    ):
        pytest.skip("native INT4 test requires Ninja and a C++ compiler")

    torch.manual_seed(2026)
    source = torch.nn.Linear(70, 19, bias=True)
    layer = Int4Linear(source, group_size=16, backend="native")
    inputs = torch.randn(2, 3, 70)
    reference = F.linear(inputs, layer.dequantize_weight(), layer.bias)
    actual = layer(inputs)
    assert actual.shape == (2, 3, 19)
    torch.testing.assert_close(actual, reference, rtol=1e-4, atol=1e-5)


def test_native_int4_model_conversion_marks_each_layer():
    model = torch.nn.Sequential(torch.nn.Linear(32, 16), torch.nn.ReLU(), torch.nn.Linear(16, 8))
    from training.kacf.quantization import quantize_model_int4

    count = quantize_model_int4(model, backend="native")
    assert count == 2
    layers = [module for module in model.modules() if isinstance(module, Int4Linear)]
    assert len(layers) == 2
    assert all(layer.backend == "native" for layer in layers)


def test_native_int4_backend_is_rejected_for_non_int4_quantization(tmp_path):
    from training.tests.test_kacf_runtime import write_checkpoint
    from training.kacf.runtime import load_runtime

    checkpoint = tmp_path / "native-backend-invalid.pt"
    write_checkpoint(checkpoint)
    with pytest.raises(ValueError, match="requires int4-groupwise"):
        load_runtime(
            checkpoint, device_name="cpu", threads=1,
            quantization="none", int4_backend="native",
        )


def test_runtime_reports_native_backend_and_no_dequantized_tile(tmp_path):
    from training.tests.test_kacf_runtime import write_checkpoint
    from training.kacf.runtime import load_runtime

    checkpoint = tmp_path / "native-int4-identity.pt"
    write_checkpoint(checkpoint)
    model, _, _, identity = load_runtime(
        checkpoint,
        device_name="cpu",
        threads=1,
        quantization="int4-groupwise",
        int4_backend="native",
    )
    layers = [module for module in model.modules() if isinstance(module, Int4Linear)]
    assert layers
    assert all(layer.backend == "native" for layer in layers)
    assert identity["int4_backend"] == "native"
    assert identity["int4_kernel"] in {"avx512f", "avx2", "neon", "scalar"}
    assert identity["int4_max_temp_tile_weight_bytes"] == 0


def test_same_checkpoint_benchmark_executes_native_int4_end_to_end(tmp_path):
    from training.tests.test_kacf_runtime import write_checkpoint
    from training.benchmarks.benchmark_kacf_quantization import compare_modes

    checkpoint = tmp_path / "native-int4-benchmark.pt"
    write_checkpoint(checkpoint)
    report = compare_modes(
        checkpoint,
        ["Kiln builds local models.", "Reliable local inference needs tests."],
        threads=1,
        max_new_tokens=2,
        warmup=0,
        iterations=1,
        int4_tile_groups=2,
        int4_backend="native",
    )
    native = report["modes"][2]
    assert report["int4_backend"] == "native"
    assert native["mode"] == "int4-groupwise"
    assert native["int4_backend"] == "native"
    assert native["int4_max_temp_tile_weight_bytes"] == 0
    assert native["quality"]["prediction_tokens"] > 0
    assert native["generation"]["generated_tokens_total"] >= 0


def test_native_int4_kernel_dispatch_is_reported_by_extension():
    import shutil
    from torch.utils.cpp_extension import is_ninja_available
    from training.kacf.native_int4 import load_native_int4

    if not is_ninja_available() or not (
        shutil.which("c++") or shutil.which("g++") or shutil.which("clang++")
    ):
        pytest.skip("native INT4 test requires Ninja and a C++ compiler")
    extension = load_native_int4()
    assert extension.int4_backend_info() in {"avx512f", "avx2", "neon", "scalar"}


@pytest.mark.parametrize("group_size", [2, 4, 6, 8, 10, 16, 32, 64])
def test_native_int4_vector_and_scalar_group_tails_match_reference(group_size):
    import shutil
    from torch.utils.cpp_extension import is_ninja_available

    if not is_ninja_available() or not (
        shutil.which("c++") or shutil.which("g++") or shutil.which("clang++")
    ):
        pytest.skip("native INT4 test requires Ninja and a C++ compiler")
    torch.manual_seed(9000 + group_size)
    source = torch.nn.Linear(137, 11, bias=True)
    layer = Int4Linear(source, group_size=group_size, backend="native")
    inputs = torch.randn(5, 137)
    expected = F.linear(inputs, layer.dequantize_weight(), layer.bias)
    torch.testing.assert_close(layer(inputs), expected, rtol=2e-4, atol=2e-5)


def test_native_int4_microbenchmark_compares_same_packed_weights(tmp_path):
    import shutil
    from torch.utils.cpp_extension import is_ninja_available
    from training.tests.test_kacf_runtime import write_checkpoint
    from training.benchmarks.benchmark_kacf_native_int4 import benchmark_native_int4_linear

    if not is_ninja_available() or not (
        shutil.which("c++") or shutil.which("g++") or shutil.which("clang++")
    ):
        pytest.skip("native INT4 test requires Ninja and a C++ compiler")
    checkpoint = tmp_path / "native-int4-microbenchmark.pt"
    write_checkpoint(checkpoint)
    report = benchmark_native_int4_linear(
        checkpoint,
        threads=1,
        warmup=0,
        iterations=1,
        batch_sizes=[1, 2],
    )
    assert report["kernel"] in {"avx512f", "avx2", "neon", "scalar"}
    assert report["timing_method"] == "paired alternating backend order"
    assert report["machine"]
    assert report["torch_threads"] == 1
    assert len(report["results"]) == 2
    for result in report["results"]:
        assert result["native"]["median_latency_ms"] > 0
        assert result["pytorch_reference"]["median_latency_ms"] > 0
        assert result["native_over_reference_latency_ratio"] > 0
        assert result["max_abs_error"] < 1e-3


def test_native_int4_benchmark_reports_process_memory_and_cpu_affinity():
    from training.benchmarks.benchmark_kacf_native_int4 import (
        _process_cpu_affinity_count,
        _process_peak_rss_bytes,
    )

    peak_rss = _process_peak_rss_bytes()
    affinity = _process_cpu_affinity_count()
    assert peak_rss is None or peak_rss > 0
    assert affinity is None or affinity > 0
