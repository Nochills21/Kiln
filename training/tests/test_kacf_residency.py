from __future__ import annotations

import copy

import pytest
import torch
from torch import nn

from training.kacf import KACFConfig, KACFModel
from training.kacf.residency import ExpertResidencyManager, module_storage_bytes


def test_expert_residency_manager_enforces_byte_budget_with_lru_eviction():
    first = nn.Linear(8, 8, bias=False)
    second = nn.Linear(8, 8, bias=False)
    third = nn.Linear(8, 8, bias=False)
    expert_bytes = module_storage_bytes(first)
    assert module_storage_bytes(second) == expert_bytes

    manager = ExpertResidencyManager(
        [("layer-0/expert-0", first), ("layer-0/expert-1", second), ("layer-1/expert-0", third)],
        device="cpu",
        budget_bytes=expert_bytes * 2,
    )
    assert manager.manifest()["resident_weight_bytes"] == 0
    assert manager.manifest()["host_weight_bytes"] == expert_bytes * 3

    manager.stage("layer-0/expert-0")
    manager.stage("layer-0/expert-1")
    manager.stage("layer-0/expert-0")  # Refresh the first expert in the LRU order.
    manager.stage("layer-1/expert-0")

    manifest = manager.manifest()
    assert manifest["resident_experts"] == ["layer-0/expert-0", "layer-1/expert-0"]
    assert manifest["resident_weight_bytes"] == expert_bytes * 2
    assert manifest["host_weight_bytes"] == expert_bytes
    assert manifest["resident_weight_bytes"] <= manifest["budget_bytes"]


def test_expert_residency_rejects_budget_smaller_than_one_expert():
    expert = nn.Linear(8, 8, bias=False)
    with pytest.raises(ValueError, match="exceeding"):
        ExpertResidencyManager(
            [("large", expert)],
            device="cpu",
            budget_bytes=module_storage_bytes(expert) - 1,
        )
    assert next(expert.parameters()).device.type == "cpu"


def test_expert_residency_rejects_invalid_inputs_and_duplicate_keys():
    expert = nn.Linear(4, 4, bias=False)
    with pytest.raises(ValueError, match="budget_bytes"):
        ExpertResidencyManager([("a", expert)], device="cpu", budget_bytes=0)
    with pytest.raises(ValueError, match="duplicate"):
        ExpertResidencyManager(
            [("same", expert), ("same", nn.Linear(4, 4, bias=False))],
            device="cpu",
            budget_bytes=1024,
        )
    manager = ExpertResidencyManager([("known", expert)], device="cpu", budget_bytes=1024)
    with pytest.raises(KeyError, match="unknown"):
        manager.stage("missing")


@pytest.mark.skipif(not torch.cuda.is_available(), reason="CUDA is required for physical expert offload")
def test_cuda_expert_offload_preserves_cached_logits_under_a_global_lru_budget():
    torch.manual_seed(19)
    config = KACFConfig(
        vocab_size=97, max_seq_len=24, width=16, layers=2,
        heads=2, experts=2, expert_top_k=1,
    )
    source = KACFModel(config).eval()
    eager = copy.deepcopy(source).to("cuda").eval()
    offloaded = copy.deepcopy(source).to("cuda").eval()
    per_expert_bytes = module_storage_bytes(offloaded.blocks[0].experts.experts[0])
    manifest = offloaded.enable_cuda_expert_offload(max_resident_bytes=per_expert_bytes)
    assert manifest["enabled"] is True
    assert manifest["resident_weight_bytes"] == 0
    assert manifest["total_expert_weight_bytes"] > per_expert_bytes

    tokens = torch.randint(0, config.vocab_size, (1, 9), device="cuda")
    eager_output = eager.forward_with_cache(tokens, cache_capacity=12, last_logits_only=True)
    offloaded_output = offloaded.forward_with_cache(tokens, cache_capacity=12, last_logits_only=True)
    torch.testing.assert_close(offloaded_output["logits"], eager_output["logits"])
    assert offloaded.expert_residency_manifest()["resident_weight_bytes"] <= per_expert_bytes

    next_token = torch.randint(0, config.vocab_size, (1, 1), device="cuda")
    eager_next = eager.forward_step(next_token, eager_output["cache"])
    offloaded_next = offloaded.forward_step(next_token, offloaded_output["cache"])
    torch.testing.assert_close(offloaded_next["logits"], eager_next["logits"])
    assert offloaded.expert_residency_manifest()["resident_weight_bytes"] <= per_expert_bytes
    with pytest.raises(RuntimeError, match="cannot be returned to training"):
        offloaded.train()
