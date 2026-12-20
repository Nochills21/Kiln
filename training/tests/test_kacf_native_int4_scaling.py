"""Tests for the native INT4 CPU thread-scaling benchmark."""
import pytest

from training.benchmarks import benchmark_kacf_native_int4_scaling as scaling


def _report(threads):
    return {
        "checkpoint_sha256": "abc123",
        "results": [{
            "batch_size": 1,
            "native": {"median_latency_ms": 10.0 / threads},
            "native_over_reference_latency_ratio": 0.8,
        }],
    }


def test_scaling_rotates_order_and_reports_speedup(monkeypatch, tmp_path):
    calls = []

    def fake_benchmark(checkpoint, **kwargs):
        calls.append(kwargs["threads"])
        return _report(kwargs["threads"])

    monkeypatch.setattr(scaling, "benchmark_native_int4_linear", fake_benchmark)
    report = scaling.benchmark_thread_scaling(
        tmp_path / "unused.pt", thread_counts=[1, 2], repeats=2, warmup=0, iterations=1
    )
    assert calls == [1, 2, 2, 1]
    assert report["checkpoint_sha256"] == "abc123"
    assert report["measurement_order"].startswith("rotated thread-count order")
    assert report["summaries"][1]["batches"][0]["speedup_vs_one_thread"] == 2.0
    assert report["summaries"][1]["batches"][0]["parallel_efficiency_vs_one_thread"] == 1.0


@pytest.mark.parametrize("counts", [[], [0], [257], [1, 1], [1, True]])
def test_invalid_thread_count_sweeps_are_rejected(counts, tmp_path):
    with pytest.raises(ValueError):
        scaling.benchmark_thread_scaling(tmp_path / "unused.pt", thread_counts=counts)


@pytest.mark.parametrize("repeats", [0, 21, True])
def test_invalid_repeat_counts_are_rejected(repeats, tmp_path):
    with pytest.raises(ValueError):
        scaling.benchmark_thread_scaling(
            tmp_path / "unused.pt", thread_counts=[1], repeats=repeats
        )
