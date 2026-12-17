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
