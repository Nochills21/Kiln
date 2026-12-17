from types import SimpleNamespace

import torch

from training.benchmarks.benchmark_kacf_memory import (
    cache_storage_bytes,
    process_memory_bytes,
    unique_parameter_bytes,
)


def test_cache_storage_accounting_includes_int8_scale_buffers():
    keys = torch.empty((1, 2, 8, 4), dtype=torch.int8)
    values = torch.empty_like(keys)
    key_scales = torch.empty((1, 2, 8, 1), dtype=torch.float32)
    value_scales = torch.empty_like(key_scales)
    cache = SimpleNamespace(
        key_values=((keys, values),),
        key_value_scales=((key_scales, value_scales),),
    )
    measured = cache_storage_bytes(cache)
    assert measured["kv_payload_bytes"] == keys.numel() + values.numel()
    assert measured["scale_bytes"] == (
        key_scales.numel() * key_scales.element_size()
        + value_scales.numel() * value_scales.element_size()
    )
    assert measured["total_cache_bytes"] == (
        measured["kv_payload_bytes"] + measured["scale_bytes"]
    )


def test_cache_storage_accounting_without_scales():
    keys = torch.empty((1, 1, 4, 4), dtype=torch.float16)
    values = torch.empty_like(keys)
    measured = cache_storage_bytes(SimpleNamespace(
        key_values=((keys, values),),
        key_value_scales=None,
    ))
    assert measured["scale_bytes"] == 0
    assert measured["total_cache_bytes"] == measured["kv_payload_bytes"]


def test_unique_parameter_accounting_does_not_double_count_tied_weights():
    class Tied(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.embedding = torch.nn.Embedding(8, 4)
            self.output = torch.nn.Linear(4, 8, bias=False)
            self.output.weight = self.embedding.weight

    model = Tied()
    assert unique_parameter_bytes(model) == model.embedding.weight.untyped_storage().nbytes()


def test_process_memory_report_has_stable_keys():
    measured = process_memory_bytes()
    assert set(measured) == {"current_rss_bytes", "peak_rss_bytes"}
    for value in measured.values():
        assert value is None or (isinstance(value, int) and value > 0)
