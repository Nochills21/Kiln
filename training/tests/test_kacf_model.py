import pytest
import torch

from training.kacf import KACFConfig, KACFModel


@pytest.fixture()
def tiny_model():
    torch.manual_seed(7)
    return KACFModel(KACFConfig(
        vocab_size=97, max_seq_len=32, width=32, layers=3,
        heads=4, experts=4, expert_top_k=2,
    ))


def test_model_initializes_without_external_checkpoint(tiny_model):
    manifest = tiny_model.architecture_manifest()
    assert manifest["architecture"] == "KACF-Decoder-Prototype"
    assert manifest["external_checkpoint_required"] is False
    assert manifest["parameter_count"] == tiny_model.parameter_count
    assert manifest["tied_embeddings"] is True


def test_forward_returns_logits_and_sparse_router_activity(tiny_model):
    result = tiny_model(torch.randint(0, 97, (2, 12)))
    assert result["logits"].shape == (2, 12, 97)
    assert result["depth"] == 3
    assert len(result["routing_logits"]) == 3
    assert all(int(count.sum()) == 2 * 12 * 2 for count in result["expert_counts"])
    assert result["router_aux_loss"].ndim == 0
    assert torch.isfinite(result["router_aux_loss"])
    assert result["router_aux_loss"].item() >= 0


def test_depth_budget_executes_only_requested_blocks(tiny_model):
    tokens = torch.randint(0, 97, (1, 8))
    shallow, deep = tiny_model(tokens, depth=1), tiny_model(tokens, depth=3)
    assert shallow["depth"] == 1 and deep["depth"] == 3
    assert len(shallow["routing_logits"]) == 1
    assert len(deep["routing_logits"]) == 3


def test_loss_backpropagates_through_core_and_router(tiny_model):
    tokens = torch.randint(0, 97, (2, 10))
    result = tiny_model(tokens, labels=tokens)
    assert result["loss"] is not None and torch.isfinite(result["loss"])
    (result["loss"] + 0.01 * result["router_aux_loss"]).backward()
    assert tiny_model.token_embedding.weight.grad is not None
    for block in tiny_model.blocks:
        assert block.experts.router.weight.grad is not None
        assert torch.isfinite(block.experts.router.weight.grad).all()


def test_invalid_depth_and_token_inputs_fail_closed(tiny_model):
    with pytest.raises(ValueError, match="depth"):
        tiny_model(torch.randint(0, 97, (1, 8)), depth=0)
    with pytest.raises(ValueError, match="sequence length"):
        tiny_model(torch.randint(0, 97, (1, 33)))
    with pytest.raises(ValueError, match="out-of-vocabulary"):
        tiny_model(torch.tensor([[97, 1]]))



def test_router_z_loss_is_finite_and_backpropagates_to_every_router(tiny_model):
    tokens = torch.randint(0, 97, (2, 12))
    result = tiny_model(tokens)
    assert result["router_z_loss"].ndim == 0
    assert torch.isfinite(result["router_z_loss"])
    assert result["router_z_loss"].item() >= 0
    result["router_z_loss"].backward()
    for block in tiny_model.blocks:
        grad = block.experts.router.weight.grad
        assert grad is not None
        assert torch.isfinite(grad).all()
        assert grad.abs().sum().item() > 0


def test_router_z_loss_ignores_layers_with_no_active_tokens(tiny_model):
    tokens = torch.randint(0, 97, (1, 5))
    result = tiny_model(tokens, token_depths=torch.ones_like(tokens))
    assert torch.isfinite(result["router_z_loss"])
    assert result["routing_logits"][1].shape[0] == 0
    assert result["routing_logits"][2].shape[0] == 0


def test_router_balance_loss_backpropagates_to_every_router(tiny_model):
    tokens = torch.randint(0, 97, (2, 12))
    result = tiny_model(tokens)
    result["router_aux_loss"].backward()
    for block in tiny_model.blocks:
        grad = block.experts.router.weight.grad
        assert grad is not None
        assert torch.isfinite(grad).all()
        assert grad.abs().sum().item() > 0


def test_router_balance_loss_is_finite_for_single_expert(tiny_model):
    tiny_model.eval()
    for block in tiny_model.blocks:
        block.experts.top_k = 1
    result = tiny_model(torch.randint(0, 97, (1, 1)))
    assert torch.isfinite(result["router_aux_loss"])



def test_per_token_depth_skips_later_specialist_compute(tiny_model):
    tokens = torch.randint(0, 97, (2, 6))
    depths = torch.tensor([
        [1, 2, 3, 1, 2, 3],
        [3, 1, 1, 2, 2, 3],
    ])
    result = tiny_model(tokens, token_depths=depths)
    assert result["depth"] is None
    assert torch.equal(result["token_depths"], depths)
    assert len(result["routing_logits"]) == 3
    for layer, counts in enumerate(result["expert_counts"], start=1):
        active_tokens = int((depths >= layer).sum())
        assert int(counts.sum()) == active_tokens * tiny_model.config.expert_top_k


def test_per_token_depth_preserves_halted_token_states(tiny_model):
    tokens = torch.randint(0, 97, (1, 5))
    all_shallow = torch.ones_like(tokens)
    result = tiny_model(tokens, token_depths=all_shallow)
    uniform_shallow = tiny_model(tokens, depth=1)
    torch.testing.assert_close(result["logits"], uniform_shallow["logits"])


def test_per_token_depth_rejects_invalid_maps(tiny_model):
    tokens = torch.randint(0, 97, (1, 5))
    with pytest.raises(ValueError, match="same shape"):
        tiny_model(tokens, token_depths=torch.ones((1, 4), dtype=torch.long))
    with pytest.raises(ValueError, match="both"):
        tiny_model(tokens, depth=1, token_depths=torch.ones_like(tokens))
    with pytest.raises(ValueError, match="between 1"):
        tiny_model(tokens, token_depths=torch.zeros_like(tokens))



def test_halting_controller_emits_per_token_layer_logits(tiny_model):
    tokens = torch.randint(0, 97, (2, 7))
    result = tiny_model(tokens)
    assert result["halting_logits"].shape == (2, 7, tiny_model.config.layers - 1)
    assert result["halting_loss"] is None


def test_supervised_halting_loss_trains_controller_and_model(tiny_model):
    tokens = torch.randint(0, 97, (2, 7))
    targets = torch.tensor([
        [1, 2, 3, 1, 2, 3, 1],
        [3, 2, 1, 3, 2, 1, 3],
    ])
    result = tiny_model(tokens, labels=tokens, depth_targets=targets)
    assert result["halting_loss"] is not None
    assert torch.isfinite(result["halting_loss"])
    (result["loss"] + result["halting_loss"]).backward()
    assert tiny_model.halting_heads[0].weight.grad is not None
    assert torch.isfinite(tiny_model.halting_heads[0].weight.grad).all()


def test_halting_targets_validate_shape_and_bounds(tiny_model):
    tokens = torch.randint(0, 97, (1, 5))
    with pytest.raises(ValueError, match="same shape"):
        tiny_model(tokens, depth_targets=torch.ones((1, 4), dtype=torch.long))
    with pytest.raises(ValueError, match="between 1"):
        tiny_model(tokens, depth_targets=torch.zeros_like(tokens))



def test_one_layer_model_has_empty_but_finite_halting_loss():
    model = KACFModel(KACFConfig(
        vocab_size=32, max_seq_len=8, width=8, layers=1,
        heads=2, experts=1, expert_top_k=1,
    ))
    tokens = torch.randint(0, 32, (1, 4))
    result = model(tokens, depth_targets=torch.ones_like(tokens))
    assert result["halting_logits"].shape == (1, 4, 0)
    assert result["halting_loss"].item() == 0.0


def test_adaptive_forward_uses_checkpoint_bound_calibration_and_risk_override(tiny_model):
    tokens = torch.randint(0, 97, (1, 2))
    risk = torch.tensor([[0.05, 0.95]])
    fingerprint = "a" * 64
    calibration = {
        "format": "kiln-kacf-controller-calibration-v1",
        "ready_for_inference": True,
        "checkpoint_sha256": fingerprint,
        "sample_count": 1000,
        "temperatures": [1.0] * (tiny_model.config.layers - 1),
        "continue_threshold": 1.0,
        "high_risk_threshold": 0.3,
    }
    tiny_model.eval()
    result = tiny_model.forward_adaptive(
        tokens, risk=risk, calibration=calibration, model_fingerprint=fingerprint
    )
    assert result["token_depths"].tolist() == [[1, tiny_model.config.layers]]
    assert result["adaptive_fallback"] is False
    assert result["calibration_used"] is True
    assert torch.isfinite(result["router_z_loss"])
    assert result["logits"].requires_grad is False


def test_adaptive_forward_fails_closed_for_missing_or_mismatched_calibration(tiny_model):
    tokens = torch.randint(0, 97, (1, 3))
    risk = torch.zeros((1, 3))
    tiny_model.eval()
    result = tiny_model.forward_adaptive(
        tokens, risk=risk, calibration=None, model_fingerprint=None
    )
    assert result["token_depths"].tolist() == [[3, 3, 3]]
    assert result["adaptive_fallback"] is True
    stale = {
        "format": "kiln-kacf-controller-calibration-v1",
        "ready_for_inference": True,
        "checkpoint_sha256": "b" * 64,
        "sample_count": 1000,
        "temperatures": [1.0, 1.0],
        "continue_threshold": 1.0,
        "high_risk_threshold": 0.3,
    }
    mismatch = tiny_model.forward_adaptive(
        tokens, risk=risk, calibration=stale, model_fingerprint="c" * 64
    )
    assert mismatch["token_depths"].tolist() == [[3, 3, 3]]
    assert mismatch["adaptive_fallback"] is True


def test_adaptive_forward_respects_minimum_depth(tiny_model):
    tokens = torch.randint(0, 97, (1, 2))
    calibration = {
        "format": "kiln-kacf-controller-calibration-v1",
        "ready_for_inference": True,
        "checkpoint_sha256": "d" * 64,
        "sample_count": 1000,
        "temperatures": [1.0, 1.0],
        "continue_threshold": 1.0,
        "high_risk_threshold": 0.3,
    }
    tiny_model.eval()
    result = tiny_model.forward_adaptive(
        tokens, risk=torch.zeros((1, 2)), calibration=calibration,
        model_fingerprint="d" * 64, min_depth=2,
    )
    assert result["token_depths"].tolist() == [[2, 2]]

def test_cached_prefill_can_project_only_last_token_logits(tiny_model):
    tiny_model.eval()
    tokens = torch.randint(0, 97, (2, 11))
    full = tiny_model.forward_with_cache(tokens, cache_capacity=16)
    compact = tiny_model.forward_with_cache(
        tokens, cache_capacity=16, last_logits_only=True,
    )
    assert full["logits"].shape == (2, 11, 97)
    assert compact["logits"].shape == (2, 1, 97)
    torch.testing.assert_close(compact["logits"], full["logits"][:, -1:, :])
    assert compact["cache"].length == full["cache"].length == tokens.shape[1]
    assert compact["cache"].capacity == full["cache"].capacity == 16

