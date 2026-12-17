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
    result["loss"].backward()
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
