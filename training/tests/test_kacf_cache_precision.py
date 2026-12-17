import pytest
import torch

from training.kacf.model import KACFConfig, KACFModel


@pytest.mark.parametrize("cache_dtype", [torch.float16, torch.bfloat16])
def test_reduced_precision_cache_preserves_shape_and_bounds_memory(cache_dtype):
    torch.manual_seed(41)
    model = KACFModel(KACFConfig(
        vocab_size=48, max_seq_len=16, width=16, layers=2,
        heads=2, experts=2, expert_top_k=1,
    )).eval()
    prompt = torch.tensor([[1, 4, 9, 2]], dtype=torch.long)
    reference = model.forward_with_cache(prompt, cache_capacity=8)
    compact = model.forward_with_cache(
        prompt, cache_capacity=8, cache_dtype=cache_dtype
    )
    assert all(k.dtype == cache_dtype and v.dtype == cache_dtype
               for k, v in compact["cache"].key_values)
    fp32_bytes = sum(k.numel() * k.element_size() + v.numel() * v.element_size()
                     for k, v in reference["cache"].key_values)
    compact_bytes = sum(k.numel() * k.element_size() + v.numel() * v.element_size()
                        for k, v in compact["cache"].key_values)
    assert compact_bytes * 2 == fp32_bytes

    # Prefill uses reduced-precision K/V but retains FP32 activations/logits.
    assert compact["logits"].dtype == torch.float32
    assert torch.isfinite(compact["logits"]).all()
    assert torch.max(torch.abs(reference["logits"] - compact["logits"])).item() < 0.02

    next_token = torch.tensor([[7]], dtype=torch.long)
    stepped = model.forward_step(next_token, compact["cache"])
    full = model(torch.cat([prompt, next_token], dim=1))["logits"][:, -1:, :]
    assert torch.isfinite(stepped["logits"]).all()
    assert torch.max(torch.abs(full - stepped["logits"])).item() < 0.03
    assert compact["cache"].length == 5


def test_cache_rejects_storage_dtype_tampering_before_decode():
    model = KACFModel(KACFConfig(
        vocab_size=32, max_seq_len=8, width=8, layers=1,
        heads=1, experts=1, expert_top_k=1,
    )).eval()
    prompt = torch.tensor([[1, 2]], dtype=torch.long)
    cache = model.forward_with_cache(
        prompt, cache_capacity=4, cache_dtype=torch.float16
    )["cache"]
    keys, values = cache.key_values[0]
    cache.key_values = ((keys.float(), values),)
    with pytest.raises(ValueError, match="cache format"):
        model.forward_step(torch.tensor([[3]]), cache)


def test_int8_per_token_per_head_cache_scales_and_decodes():
    torch.manual_seed(73)
    model = KACFModel(KACFConfig(
        vocab_size=48, max_seq_len=16, width=16, layers=2,
        heads=2, experts=2, expert_top_k=1,
    )).eval()
    prompt = torch.tensor([[1, 4, 9, 2]], dtype=torch.long)
    reference = model.forward_with_cache(prompt, cache_capacity=8)
    compact = model.forward_with_cache(
        prompt, cache_capacity=8, cache_dtype=torch.int8
    )
    cache = compact["cache"]
    assert all(k.dtype == torch.int8 and v.dtype == torch.int8 for k, v in cache.key_values)
    assert cache.key_value_scales is not None
    for (ks, vs), (keys, values) in zip(cache.key_value_scales, cache.key_values):
        assert ks.shape == (1, 2, 8, 1)
        assert vs.shape == (1, 2, 8, 1)
        assert torch.isfinite(ks).all() and torch.all(ks > 0)
        assert torch.isfinite(vs).all() and torch.all(vs > 0)
    fp32_bytes = sum(k.numel() * k.element_size() + v.numel() * v.element_size()
                     for k, v in reference["cache"].key_values)
    int8_data_bytes = sum(k.numel() + v.numel() for k, v in cache.key_values)
    scale_bytes = sum(ks.numel() * ks.element_size() + vs.numel() * vs.element_size()
                      for ks, vs in cache.key_value_scales)
    assert int8_data_bytes + scale_bytes < fp32_bytes
    assert compact["logits"].dtype == torch.float32
    assert torch.isfinite(compact["logits"]).all()
    assert torch.max(torch.abs(reference["logits"] - compact["logits"])).item() < 0.25

    next_token = torch.tensor([[7]], dtype=torch.long)
    stepped = model.forward_step(next_token, cache)
    full = model(torch.cat([prompt, next_token], dim=1))["logits"][:, -1:, :]
    assert torch.isfinite(stepped["logits"]).all()
    assert torch.max(torch.abs(full - stepped["logits"])).item() < 0.30
    assert cache.length == 5


def test_int8_cache_rejects_missing_or_invalid_scales_before_writing():
    model = KACFModel(KACFConfig(
        vocab_size=32, max_seq_len=8, width=8, layers=1,
        heads=1, experts=1, expert_top_k=1,
    )).eval()
    prompt = torch.tensor([[1, 2]], dtype=torch.long)
    token = torch.tensor([[3]], dtype=torch.long)

    missing = model.forward_with_cache(
        prompt, cache_capacity=4, cache_dtype=torch.int8
    )["cache"]
    missing.key_value_scales = None
    with pytest.raises(ValueError, match="missing per-layer scales"):
        model.forward_step(token, missing)
    assert missing.length == 2

    for invalid_value in (0.0, float("nan")):
        cache = model.forward_with_cache(
            prompt, cache_capacity=4, cache_dtype=torch.int8
        )["cache"]
        key_scale, value_scale = cache.key_value_scales[0]
        key_scale = key_scale.clone()
        value_scale = value_scale.clone()
        key_scale[:, :, 0, :] = invalid_value
        cache.key_value_scales = ((key_scale, value_scale),)
        before_keys = cache.key_values[0][0].clone()
        before_values = cache.key_values[0][1].clone()
        with pytest.raises(ValueError, match="invalid active scales"):
            model.forward_step(token, cache)
        assert cache.length == 2
        assert torch.equal(cache.key_values[0][0], before_keys)
        assert torch.equal(cache.key_values[0][1], before_values)
