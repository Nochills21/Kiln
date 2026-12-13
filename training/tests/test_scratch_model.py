from __future__ import annotations

import pytest
import torch

from training.scratch.config import ModelConfig, get_preset
from training.scratch.model import KilnLanguageModel, RMSNorm, apply_rotary


def tiny_config(**overrides) -> ModelConfig:
    values = {
        "vocab_size": 97,
        "block_size": 32,
        "n_layer": 2,
        "n_head": 4,
        "n_kv_head": 2,
        "n_embd": 32,
        "intermediate_size": 64,
    }
    values.update(overrides)
    return ModelConfig(**values)


def test_config_rejects_invalid_attention_geometry() -> None:
    with pytest.raises(ValueError, match="divisible by n_head"):
        tiny_config(n_embd=30)
    with pytest.raises(ValueError, match="divisible by n_kv_head"):
        tiny_config(n_head=4, n_kv_head=3)
    with pytest.raises(ValueError, match="head dimension must be even"):
        tiny_config(n_embd=20, n_head=4, n_kv_head=2)


def test_preset_parameter_counts_are_plausible() -> None:
    smoke = get_preset("smoke")
    nano = get_preset("nano")
    desktop = get_preset("desktop")
    one_b = get_preset("1b")
    three_b = get_preset("3b")
    six_b = get_preset("6b")
    assert 1_000_000 < smoke.estimated_parameters() < 10_000_000
    assert 50_000_000 < nano.estimated_parameters() < 150_000_000
    assert 250_000_000 < desktop.estimated_parameters() < 450_000_000
    assert 1_000_000_000 < one_b.estimated_parameters() < 1_300_000_000
    assert 2_700_000_000 < three_b.estimated_parameters() < 3_200_000_000
    assert 6_000_000_000 < six_b.estimated_parameters() < 6_200_000_000
    assert six_b.n_layer == 33
    assert six_b.n_embd == 4096
    assert six_b.n_kv_head == 8
    assert desktop.block_size > nano.block_size


def test_model_is_randomly_initialized_and_has_no_external_model_loader() -> None:
    torch.manual_seed(4)
    first = KilnLanguageModel(tiny_config())
    torch.manual_seed(4)
    second = KilnLanguageModel(tiny_config())

    assert torch.equal(first.token_embedding.weight, second.token_embedding.weight)
    assert first.parameter_count() == sum(p.numel() for p in first.parameters())
    assert not hasattr(first, "from_pretrained")
    assert first.config.tie_embeddings
    assert first.lm_head is None


def test_forward_returns_logits_and_next_token_loss() -> None:
    model = KilnLanguageModel(tiny_config())
    input_ids = torch.randint(0, 97, (2, 16), dtype=torch.long)
    logits, loss = model(input_ids, input_ids)

    assert logits.shape == (2, 16, 97)
    assert loss is not None
    assert torch.isfinite(loss)
    assert loss.item() > 0


def test_forward_backpropagates_through_gqa_and_swiglu() -> None:
    model = KilnLanguageModel(tiny_config())
    input_ids = torch.randint(0, 97, (2, 16), dtype=torch.long)
    _, loss = model(input_ids, input_ids)
    assert loss is not None
    loss.backward()

    assert model.token_embedding.weight.grad is not None
    assert model.blocks[0].attention.q_proj.weight.grad is not None
    assert model.blocks[0].attention.k_proj.weight.grad is not None
    assert model.blocks[0].mlp.gate_proj.weight.grad is not None
    assert torch.isfinite(model.blocks[0].attention.q_proj.weight.grad).all()


def test_gradient_checkpointing_produces_gradients() -> None:
    model = KilnLanguageModel(tiny_config())
    model.enable_gradient_checkpointing()
    model.train()
    input_ids = torch.randint(0, 97, (2, 16), dtype=torch.long)
    _, loss = model(input_ids, input_ids)
    assert loss is not None
    loss.backward()
    assert model.blocks[1].mlp.down_proj.weight.grad is not None


def test_model_rejects_sequences_longer_than_configured_context() -> None:
    model = KilnLanguageModel(tiny_config(block_size=8))
    with pytest.raises(ValueError, match="exceeds block_size"):
        model(torch.ones((1, 9), dtype=torch.long))


def test_model_rejects_wrong_token_ids_and_target_shape() -> None:
    model = KilnLanguageModel(tiny_config())
    with pytest.raises(IndexError):
        model(torch.tensor([[0, 1, 99]]))
    with pytest.raises(ValueError, match="same shape"):
        model(torch.zeros((1, 4), dtype=torch.long), torch.zeros((1, 3), dtype=torch.long))


def test_rotary_embedding_keeps_shape_and_finite_values() -> None:
    values = torch.randn(2, 4, 8, 16)
    positions = torch.arange(8).float()
    inv_freq = 1.0 / (10_000 ** (torch.arange(0, 16, 2).float() / 16))
    frequencies = torch.outer(positions, inv_freq)
    cos = frequencies.cos()[None, None, :, :]
    sin = frequencies.sin()[None, None, :, :]
    rotated = apply_rotary(values, cos, sin)
    assert rotated.shape == values.shape
    assert torch.isfinite(rotated).all()


def test_rmsnorm_preserves_shape_and_stays_finite() -> None:
    norm = RMSNorm(32)
    values = torch.randn(2, 5, 32)
    output = norm(values)
    assert output.shape == values.shape
    assert torch.isfinite(output).all()

def test_meta_device_model_can_allocate_and_reset_all_parameters() -> None:
    config = tiny_config()
    with torch.device("meta"):
        model = KilnLanguageModel(config)

    assert all(parameter.is_meta for parameter in model.parameters())
    model.to_empty(device="cpu")
    torch.manual_seed(1234)
    model.reset_parameters()

    assert all(not parameter.is_meta for parameter in model.parameters())
    assert torch.equal(
        model.blocks[0].attention_norm.weight,
        torch.ones_like(model.blocks[0].attention_norm.weight),
    )

    expected = 1.0 / (
        config.rope_theta
        ** (
            torch.arange(0, config.head_dim, 2, dtype=torch.float32)
            / config.head_dim
        )
    )
    actual = model.blocks[0].attention.rope.inverse_frequency
    assert torch.allclose(actual, expected)

    token_ids = torch.randint(0, config.vocab_size, (2, 8))
    logits, loss = model(token_ids, token_ids)
    assert torch.isfinite(logits).all()
    assert loss is not None and torch.isfinite(loss)

