from __future__ import annotations

import copy

import pytest
import torch
from torch import nn

from training.kacf import KACFConfig, KACFModel
from training.kacf.residency import (
    ExpertResidencyManager,
    module_storage_bytes,
    plan_pinned_cache_evictions,
)
from training.benchmarks.benchmark_kacf_expert_residency import percentile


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
    manager.release("layer-0/expert-0")
    manager.stage("layer-0/expert-1")
    manager.release("layer-0/expert-1")
    manager.stage("layer-0/expert-0")  # Refresh the first expert in the LRU order.
    manager.release("layer-0/expert-0")
    manager.stage("layer-1/expert-0")
    manager.release("layer-1/expert-0")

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
    assert manager.prefetch("known") is False
    assert manager.manifest()["prefetch_skipped_unavailable"] == 1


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


def test_prefetch_reservation_is_separate_from_the_working_set_budget():
    first = nn.Linear(8, 8, bias=False)
    second = nn.Linear(8, 8, bias=False)
    expert_bytes = module_storage_bytes(first)
    manager = ExpertResidencyManager(
        [("first", first), ("second", second)],
        device="cpu",
        budget_bytes=expert_bytes,
        prefetch_budget_bytes=expert_bytes,
    )
    manifest = manager.manifest()
    assert manifest["working_set_budget_bytes"] == expert_bytes
    assert manifest["prefetch_budget_bytes"] == expert_bytes
    assert manifest["budget_bytes"] == expert_bytes * 2
    assert manager.stage("first") is first
    with pytest.raises(RuntimeError, match="already leased"):
        manager.stage("first")
    manager.release("first")
    assert manager.stage("second") is second
    manager.release("second")


def test_sparse_specialists_prefetches_the_next_selected_expert_before_compute():
    from training.kacf.model import SparseSpecialists

    config = KACFConfig(
        vocab_size=97, max_seq_len=8, width=8, layers=1,
        heads=1, experts=2, expert_top_k=1,
    )
    specialists = SparseSpecialists(config).eval()
    with torch.no_grad():
        specialists.router.weight.zero_()
        specialists.router.weight[0, 0] = 1.0
        specialists.router.weight[1, 0] = -1.0

    class RecordingManager:
        def __init__(self):
            self.events = []

        def stage(self, key):
            self.events.append(("stage", key))
            return specialists.experts[int(key.rsplit("-", 1)[1])]

        def prefetch(self, key):
            self.events.append(("prefetch", key))
            return True

        def release(self, key):
            self.events.append(("release", key))

    manager = RecordingManager()
    specialists.bind_residency_manager(manager, prefix="layer-0")
    values = torch.zeros((1, 3, 8))
    values[0, :, 0] = torch.tensor([1.0, -1.0, 1.5])
    output, _, counts, _ = specialists(values)
    assert output.shape == values.shape
    assert counts.tolist() == [2, 1]
    assert manager.events == [
        ("stage", "layer-0/expert-0"),
        ("prefetch", "layer-0/expert-1"),
        ("release", "layer-0/expert-0"),
        ("stage", "layer-0/expert-1"),
        ("release", "layer-0/expert-1"),
    ]


def test_offloaded_expert_schedule_runs_largest_routed_workload_first():
    from training.kacf.model import SparseSpecialists

    config = KACFConfig(
        vocab_size=97, max_seq_len=8, width=8, layers=1,
        heads=1, experts=2, expert_top_k=1,
    )
    specialists = SparseSpecialists(config).eval()
    with torch.no_grad():
        specialists.router.weight.zero_()
        specialists.router.weight[0, 0] = 1.0
        specialists.router.weight[1, 0] = -1.0

    class RecordingManager:
        def __init__(self):
            self.events = []

        def stage(self, key):
            self.events.append(("stage", key))
            return specialists.experts[int(key.rsplit("-", 1)[1])]

        def prefetch(self, key):
            self.events.append(("prefetch", key))
            return True

        def release(self, key):
            self.events.append(("release", key))

    manager = RecordingManager()
    specialists.bind_residency_manager(manager, prefix="layer-0")
    values = torch.zeros((1, 4, 8))
    values[0, :, 0] = torch.tensor([1.0, -1.0, -2.0, -3.0])
    output, _, counts, _ = specialists(values)

    assert output.shape == values.shape
    assert counts.tolist() == [1, 3]
    # Expert 1 owns three rows, so its compute starts first while expert 0
    # is prefetched. Ties remain deterministic by expert ID.
    assert manager.events == [
        ("stage", "layer-0/expert-1"),
        ("prefetch", "layer-0/expert-0"),
        ("release", "layer-0/expert-1"),
        ("stage", "layer-0/expert-0"),
        ("release", "layer-0/expert-0"),
    ]


@pytest.mark.skipif(not torch.cuda.is_available(), reason="CUDA is required for physical expert prefetch")
def test_cuda_prefetch_uses_an_extra_slot_and_matches_eager_logits():
    torch.manual_seed(29)
    config = KACFConfig(
        vocab_size=97, max_seq_len=24, width=16, layers=2,
        heads=2, experts=2, expert_top_k=1,
    )
    source = KACFModel(config).eval()
    eager = copy.deepcopy(source).to("cuda").eval()
    prefetched = copy.deepcopy(source).to("cuda").eval()
    per_expert_bytes = module_storage_bytes(prefetched.blocks[0].experts.experts[0])
    prefetched.enable_cuda_expert_offload(
        max_resident_bytes=per_expert_bytes,
        prefetch_bytes=per_expert_bytes,
    )
    tokens = torch.randint(0, config.vocab_size, (1, 12), device="cuda")
    eager_output = eager.forward_with_cache(tokens, cache_capacity=16, last_logits_only=True)
    prefetch_output = prefetched.forward_with_cache(tokens, cache_capacity=16, last_logits_only=True)
    torch.cuda.synchronize()
    torch.testing.assert_close(prefetch_output["logits"], eager_output["logits"])
    stats = prefetched.expert_residency_manifest()
    assert stats["resident_weight_bytes"] <= stats["budget_bytes"]
    next_token = torch.randint(0, config.vocab_size, (1, 1), device="cuda")
    eager_next = eager.forward_step(next_token, eager_output["cache"])
    prefetch_next = prefetched.forward_step(next_token, prefetch_output["cache"])
    torch.cuda.synchronize()
    torch.testing.assert_close(prefetch_next["logits"], eager_next["logits"])


@pytest.mark.skipif(not torch.cuda.is_available(), reason="CUDA is required for asynchronous tensor copies")
def test_cuda_expert_prefetch_loads_next_expert_and_records_a_hit():
    first = nn.Linear(8, 8, bias=False).to("cuda")
    second = nn.Linear(8, 8, bias=False).to("cuda")
    expert_bytes = module_storage_bytes(first)
    manager = ExpertResidencyManager(
        [("first", first), ("second", second)],
        device=first.weight.device,
        budget_bytes=expert_bytes,
        prefetch_budget_bytes=expert_bytes,
    )

    active = manager.stage("first")
    assert manager.prefetch("second") is True
    output = active(torch.ones((2, 8), device="cuda"))
    manager.release("first")
    staged = manager.stage("second")
    next_output = staged(output)
    manager.release("second")
    torch.cuda.synchronize()

    assert next_output.shape == (2, 8)
    manifest = manager.manifest()
    assert manifest["prefetch_started"] == 1
    assert manifest["prefetch_hits"] == 1
    assert manifest["resident_weight_bytes"] <= manifest["budget_bytes"]


def test_expert_residency_benchmark_percentile_handles_ordered_measurements():
    assert percentile([5.0, 1.0, 4.0, 2.0, 3.0], 0.90) == 5.0


def test_pinned_cache_admission_evicts_oldest_entries_to_stay_within_budget():
    entries = [("expert-a", 80), ("expert-b", 100)]
    assert plan_pinned_cache_evictions(
        entries, budget_bytes=200, required_bytes=60,
    ) == ["expert-a"]
    assert plan_pinned_cache_evictions(
        entries, budget_bytes=200, required_bytes=90,
        protected_keys=("expert-a",),
    ) == ["expert-b"]
    assert plan_pinned_cache_evictions(
        entries, budget_bytes=200, required_bytes=90,
        protected_keys=("expert-a", "expert-b"),
    ) is None


def test_pinned_cache_admission_rejects_invalid_budgets_and_duplicate_keys():
    with pytest.raises(ValueError, match="budget_bytes"):
        plan_pinned_cache_evictions([], budget_bytes=-1, required_bytes=1)
    with pytest.raises(ValueError, match="required_bytes"):
        plan_pinned_cache_evictions([], budget_bytes=10, required_bytes=-1)
    with pytest.raises(ValueError, match="duplicate"):
        plan_pinned_cache_evictions(
            [("same", 10), ("same", 10)], budget_bytes=20, required_bytes=1,
        )
    assert plan_pinned_cache_evictions(
        [], budget_bytes=8, required_bytes=9,
    ) is None


def test_expert_residency_exposes_separate_gpu_and_pinned_host_budgets():
    expert = nn.Linear(8, 8, bias=False)
    size = module_storage_bytes(expert)
    manager = ExpertResidencyManager(
        [("one", expert)],
        device="cpu",
        budget_bytes=size,
        prefetch_budget_bytes=size // 2,
        pinned_host_budget_bytes=size * 2,
    )
    manifest = manager.manifest()
    assert manifest["working_set_budget_bytes"] == size
    assert manifest["prefetch_budget_bytes"] == size // 2
    assert manifest["gpu_expert_budget_bytes"] == size + size // 2
    assert manifest["pinned_host_budget_bytes"] == size * 2
    assert manifest["pinned_host_bytes"] == 0


def test_pinned_host_budget_defaults_to_prefetch_budget():
    expert = nn.Linear(8, 8, bias=False)
    size = module_storage_bytes(expert)
    manager = ExpertResidencyManager(
        [("one", expert)], device="cpu",
        budget_bytes=size, prefetch_budget_bytes=256,
    )
    assert manager.manifest()["pinned_host_budget_bytes"] == 256


def test_pinned_host_lru_eviction_detaches_cpu_parameters_from_cached_storage():
    first = nn.Linear(8, 8, bias=False)
    second = nn.Linear(8, 8, bias=False)
    size = module_storage_bytes(first)
    manager = ExpertResidencyManager(
        [("first", first), ("second", second)],
        device="cpu",
        budget_bytes=size,
        pinned_host_budget_bytes=size * 2,
    )
    first_snapshot = first.weight.detach().clone()
    second_snapshot = second.weight.detach().clone()
    pinned_first = first_snapshot.clone()
    pinned_second = second_snapshot.clone()
    first.weight.data = pinned_first
    second.weight.data = pinned_second
    manager._pinned_host_cache["first"] = [("parameter", first.weight, None, pinned_first)]
    manager._pinned_host_cache["second"] = [("parameter", second.weight, None, pinned_second)]
    manager._pinned_host_sizes["first"] = size
    manager._pinned_host_sizes["second"] = size
    manager._pinned_host_bytes = size * 2

    assert manager._make_pinned_host_room(size) is True
    assert list(manager._pinned_host_cache) == ["second"]
    assert manager._pinned_host_bytes == size
    assert first.weight.data_ptr() != pinned_first.data_ptr()
    torch.testing.assert_close(first.weight, first_snapshot)
    assert second.weight.data_ptr() == pinned_second.data_ptr()


def test_pinned_host_lru_will_not_evict_an_inflight_transfer_source():
    first = nn.Linear(8, 8, bias=False)
    second = nn.Linear(8, 8, bias=False)
    size = module_storage_bytes(first)
    manager = ExpertResidencyManager(
        [("first", first), ("second", second)],
        device="cpu",
        budget_bytes=size,
        pinned_host_budget_bytes=size,
    )
    pinned = first.weight.detach().clone()
    first.weight.data = pinned
    manager._pinned_host_cache["first"] = [("parameter", first.weight, None, pinned)]
    manager._pinned_host_sizes["first"] = size
    manager._pinned_host_bytes = size
    manager._pending_transfers["first"] = object()

    assert manager._make_pinned_host_room(size) is False
    assert list(manager._pinned_host_cache) == ["first"]
    assert manager._pinned_host_bytes == size
