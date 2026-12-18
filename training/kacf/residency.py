"""Bounded expert residency and host-pinned staging cache."""

from __future__ import annotations

from collections import OrderedDict
from typing import Iterable, Sequence

import torch
from torch import nn


def module_storage_bytes(module: nn.Module) -> int:
    """Count unique parameter and buffer storage bytes owned by one module."""
    total = 0
    seen: set[int] = set()
    for tensor in (*module.parameters(), *module.buffers()):
        pointer = tensor.untyped_storage().data_ptr()
        if pointer not in seen:
            seen.add(pointer)
            total += tensor.untyped_storage().nbytes()
    return total


def plan_pinned_cache_evictions(
    entries: Sequence[tuple[str, int]],
    *,
    budget_bytes: int,
    required_bytes: int,
    protected_keys: Sequence[str] = (),
) -> list[str] | None:
    """Return deterministic LRU victims needed to admit one pinned expert.

    Entries are ordered oldest first. None means admission cannot fit without
    evicting an in-flight transfer or exceeding the configured page-lock budget.
    """
    if type(budget_bytes) is not int or budget_bytes < 0:
        raise ValueError("budget_bytes must be a non-negative integer")
    if type(required_bytes) is not int or required_bytes < 0:
        raise ValueError("required_bytes must be a non-negative integer")
    seen: set[str] = set()
    total = 0
    for key, size in entries:
        if not isinstance(key, str) or not key:
            raise ValueError("cache keys must be non-empty strings")
        if key in seen:
            raise ValueError(f"duplicate cache key: {key}")
        if type(size) is not int or size < 0:
            raise ValueError("cache entry sizes must be non-negative integers")
        seen.add(key)
        total += size
    if required_bytes > budget_bytes:
        return None
    protected = set(protected_keys)
    victims: list[str] = []
    for key, size in entries:
        if total + required_bytes <= budget_bytes:
            break
        if key in protected:
            continue
        victims.append(key)
        total -= size
    return victims if total + required_bytes <= budget_bytes else None


class ExpertResidencyManager:
    """Model-wide LRU with bounded GPU working, prefetch and pinned-host budgets.

    The pinned-host cache contains one CPU copy per cached expert. When an expert
    is resident on GPU, this copy is retained for future staging. If the expert
    is on CPU, its module tensors directly reference the pinned cache storage.
    """

    def __init__(
        self,
        experts: Iterable[tuple[str, nn.Module]],
        *,
        device: torch.device | str,
        budget_bytes: int,
        prefetch_budget_bytes: int = 0,
        pinned_host_budget_bytes: int | None = None,
    ) -> None:
        if type(budget_bytes) is not int or budget_bytes < 1:
            raise ValueError("budget_bytes must be a positive integer")
        if type(prefetch_budget_bytes) is not int or prefetch_budget_bytes < 0:
            raise ValueError("prefetch_budget_bytes must be a non-negative integer")
        if pinned_host_budget_bytes is None:
            pinned_host_budget_bytes = prefetch_budget_bytes
        if type(pinned_host_budget_bytes) is not int or pinned_host_budget_bytes < 0:
            raise ValueError("pinned_host_budget_bytes must be a non-negative integer")

        self.device = torch.device(device)
        entries = list(experts)
        if not entries:
            raise ValueError("at least one expert module is required")

        self._modules: dict[str, nn.Module] = {}
        self._sizes: dict[str, int] = {}
        for key, module in entries:
            if not isinstance(key, str) or not key.strip():
                raise ValueError("expert keys must be non-empty strings")
            if key in self._modules:
                raise ValueError(f"duplicate expert key: {key}")
            if not isinstance(module, nn.Module):
                raise TypeError("expert entries must contain torch modules")
            tensors = (*module.parameters(), *module.buffers())
            if not tensors or any(tensor.device != self.device for tensor in tensors):
                raise ValueError("all expert tensors must already be on the target device")
            size = module_storage_bytes(module)
            if size < 1:
                raise ValueError("expert modules must own non-empty tensor storage")
            if size > budget_bytes + prefetch_budget_bytes:
                raise ValueError(
                    f"expert {key} needs {size} bytes, exceeding the "
                    f"{budget_bytes + prefetch_budget_bytes}-byte total residency budget"
                )
            self._modules[key] = module
            self._sizes[key] = size

        self.working_set_budget_bytes = budget_bytes
        self.prefetch_budget_bytes = prefetch_budget_bytes
        self.pinned_host_budget_bytes = pinned_host_budget_bytes
        self.budget_bytes = budget_bytes + prefetch_budget_bytes
        self.total_expert_weight_bytes = sum(self._sizes.values())
        self._resident: OrderedDict[str, None] = OrderedDict()
        self._resident_weight_bytes = 0
        self._leased: set[str] = set()
        self._prefetched_keys: set[str] = set()
        self._pending_transfers: dict[str, torch.cuda.Event] = {}
        self._last_use_events: dict[str, torch.cuda.Event] = {}
        self._transfer_stream = (
            torch.cuda.Stream(device=self.device)
            if self.device.type == "cuda" and prefetch_budget_bytes > 0
            else None
        )

        # Ordered oldest to newest. Each record is (kind, target, field, pinned).
        self._pinned_host_cache: OrderedDict[
            str, list[tuple[str, object, str | None, torch.Tensor]]
        ] = OrderedDict()
        self._pinned_host_sizes: dict[str, int] = {}
        self._pinned_host_bytes = 0
        self._stats = {
            "stage_sync_loads": 0,
            "stage_pinned_loads": 0,
            "prefetch_attempts": 0,
            "prefetch_started": 0,
            "prefetch_hits": 0,
            "prefetch_already_resident": 0,
            "prefetch_skipped_capacity": 0,
            "prefetch_skipped_unavailable": 0,
            "prefetch_waits": 0,
            "prefetch_evicted_unused": 0,
            "evictions": 0,
            "pinned_host_cache_hits": 0,
            "pinned_host_cache_misses": 0,
            "pinned_host_cache_evictions": 0,
            "pinned_host_pin_failures": 0,
            "pinned_host_unpinned_fallbacks": 0,
        }

        # Validate every module before moving any of them off the execution device.
        for module in self._modules.values():
            module.to(torch.device("cpu"))

    @staticmethod
    def _module_slots(module: nn.Module):
        for child in module.modules():
            for name, parameter in child._parameters.items():
                if parameter is not None:
                    yield ("parameter", parameter, None, parameter.detach())
            for name, buffer in child._buffers.items():
                if buffer is not None:
                    yield ("buffer", child, name, buffer.detach())

    def _attach_pinned_host(self, key: str) -> None:
        for kind, target, field, pinned in self._pinned_host_cache[key]:
            if kind == "parameter":
                parameter = target
                parameter.data = pinned
            else:
                child = target
                child._buffers[field] = pinned

    def _drop_pinned_host(self, key: str) -> None:
        records = self._pinned_host_cache.pop(key, None)
        if records is None:
            return
        for kind, target, field, pinned in records:
            if kind == "parameter":
                parameter = target
                if parameter.device.type == "cpu" and parameter.data_ptr() == pinned.data_ptr():
                    pageable = torch.empty_like(pinned, device="cpu", pin_memory=False)
                    pageable.copy_(pinned)
                    parameter.data = pageable
            else:
                child = target
                buffer = child._buffers.get(field)
                if buffer is not None and buffer.device.type == "cpu" and buffer.data_ptr() == pinned.data_ptr():
                    pageable = torch.empty_like(pinned, device="cpu", pin_memory=False)
                    pageable.copy_(pinned)
                    child._buffers[field] = pageable
        self._pinned_host_bytes -= self._pinned_host_sizes.pop(key)
        self._stats["pinned_host_cache_evictions"] += 1

    def _make_pinned_host_room(self, required_bytes: int) -> bool:
        entries = list(self._pinned_host_sizes.items())
        victims = plan_pinned_cache_evictions(
            entries,
            budget_bytes=self.pinned_host_budget_bytes,
            required_bytes=required_bytes,
            protected_keys=tuple(self._pending_transfers),
        )
        if victims is None:
            return False
        for victim in victims:
            self._drop_pinned_host(victim)
        return True

    def _ensure_pinned_host(self, key: str) -> bool:
        if self.device.type != "cuda" or self.pinned_host_budget_bytes < 1:
            return False
        if key in self._pinned_host_cache:
            self._pinned_host_cache.move_to_end(key)
            if all(
                tensor.device.type == "cpu"
                for tensor in self._modules[key].parameters()
            ):
                self._attach_pinned_host(key)
            self._stats["pinned_host_cache_hits"] += 1
            return True

        self._stats["pinned_host_cache_misses"] += 1
        module = self._modules[key]
        if any(tensor.device.type != "cpu" for _, _, _, tensor in self._module_slots(module)):
            return False
        required = sum(t.numel() * t.element_size() for _, _, _, t in self._module_slots(module))
        if not self._make_pinned_host_room(required):
            return False

        records: list[tuple[str, object, str | None, torch.Tensor]] = []
        pinned_bytes = 0
        try:
            for kind, target, field, source in self._module_slots(module):
                pinned = source.pin_memory()
                records.append((kind, target, field, pinned))
                pinned_bytes += pinned.untyped_storage().nbytes()
        except Exception:
            self._stats["pinned_host_pin_failures"] += 1
            return False

        if pinned_bytes > self.pinned_host_budget_bytes:
            self._stats["pinned_host_pin_failures"] += 1
            return False
        self._pinned_host_cache[key] = records
        self._pinned_host_sizes[key] = pinned_bytes
        self._pinned_host_bytes += pinned_bytes
        self._attach_pinned_host(key)
        return True

    def _cleanup_completed_transfers(self) -> None:
        completed = [key for key, event in self._pending_transfers.items() if event.query()]
        for key in completed:
            self._pending_transfers.pop(key, None)

    def _evict(self, key: str) -> None:
        if key in self._leased:
            raise RuntimeError(f"cannot evict leased expert {key}")
        pending = self._pending_transfers.pop(key, None)
        if pending is not None:
            pending.synchronize()
        last_use = self._last_use_events.pop(key, None)
        if last_use is not None:
            last_use.synchronize()
        if key in self._prefetched_keys:
            self._prefetched_keys.remove(key)
            self._stats["prefetch_evicted_unused"] += 1
        if key in self._pinned_host_cache:
            self._attach_pinned_host(key)
        else:
            self._modules[key].to(torch.device("cpu"))
        self._resident.pop(key, None)
        self._resident_weight_bytes -= self._sizes[key]
        self._stats["evictions"] += 1

    def _make_room(self, required: int) -> bool:
        while self._resident_weight_bytes + required > self.budget_bytes:
            victim = next((key for key in self._resident if key not in self._leased), None)
            if victim is None:
                return False
            self._evict(victim)
        return True

    def stage(self, key: str) -> nn.Module:
        """Acquire an expert on the execution device and protect it until release()."""
        if key not in self._modules:
            raise KeyError(f"unknown expert key: {key}")
        if key in self._leased:
            raise RuntimeError(f"expert {key} is already leased")
        self._cleanup_completed_transfers()
        if key in self._resident:
            self._resident.move_to_end(key)
            was_prefetched = key in self._prefetched_keys
            if was_prefetched:
                self._prefetched_keys.remove(key)
                self._stats["prefetch_hits"] += 1
            pending = self._pending_transfers.get(key)
            if pending is not None:
                torch.cuda.current_stream(self.device).wait_event(pending)
                if was_prefetched:
                    self._stats["prefetch_waits"] += 1
        else:
            if not self._make_room(self._sizes[key]):
                raise RuntimeError("no unleased expert can be evicted within the configured residency budget")
            pinned = self._ensure_pinned_host(key)
            self._modules[key].to(self.device, non_blocking=pinned)
            self._resident[key] = None
            self._resident_weight_bytes += self._sizes[key]
            if pinned:
                self._stats["stage_pinned_loads"] += 1
            else:
                self._stats["stage_sync_loads"] += 1
                if self.pinned_host_budget_bytes > 0:
                    self._stats["pinned_host_unpinned_fallbacks"] += 1
        self._leased.add(key)
        if self._resident_weight_bytes > self.budget_bytes:
            raise RuntimeError("expert residency accounting exceeded its configured budget")
        return self._modules[key]

    def release(self, key: str) -> None:
        """Release a staged expert after enqueueing its compute on the current stream."""
        if key not in self._leased:
            raise RuntimeError(f"expert {key} is not currently leased")
        self._leased.remove(key)
        if self.device.type == "cuda":
            event = torch.cuda.Event()
            event.record(torch.cuda.current_stream(self.device))
            self._last_use_events[key] = event

    def prefetch(self, key: str) -> bool:
        """Asynchronously stage the next expert if the GPU and host budgets allow it."""
        if key not in self._modules:
            raise KeyError(f"unknown expert key: {key}")
        self._stats["prefetch_attempts"] += 1
        if self.prefetch_budget_bytes < 1 or self._transfer_stream is None:
            self._stats["prefetch_skipped_unavailable"] += 1
            return False
        if key in self._resident:
            self._stats["prefetch_already_resident"] += 1
            return True
        if not self._make_room(self._sizes[key]):
            self._stats["prefetch_skipped_capacity"] += 1
            return False
        if not self._ensure_pinned_host(key):
            self._stats["prefetch_skipped_unavailable"] += 1
            return False

        module = self._modules[key]
        try:
            with torch.cuda.stream(self._transfer_stream):
                module.to(self.device, non_blocking=True)
                event = torch.cuda.Event()
                event.record(self._transfer_stream)
        except Exception:
            self._transfer_stream.synchronize()
            self._attach_pinned_host(key)
            self._stats["prefetch_skipped_unavailable"] += 1
            return False
        self._pending_transfers[key] = event
        self._prefetched_keys.add(key)
        self._resident[key] = None
        self._resident_weight_bytes += self._sizes[key]
        self._stats["prefetch_started"] += 1
        if self._resident_weight_bytes > self.budget_bytes:
            raise RuntimeError("prefetch exceeded the configured expert residency budget")
        return True

    def manifest(self) -> dict[str, object]:
        self._cleanup_completed_transfers()
        resident = list(self._resident.keys())
        pinned_resident_bytes = sum(
            self._pinned_host_sizes.get(key, 0) for key in resident
        )
        return {
            "enabled": True,
            "device": str(self.device),
            "working_set_budget_bytes": self.working_set_budget_bytes,
            "prefetch_budget_bytes": self.prefetch_budget_bytes,
            "gpu_expert_budget_bytes": self.budget_bytes,
            "budget_bytes": self.budget_bytes,
            "total_expert_weight_bytes": self.total_expert_weight_bytes,
            "resident_weight_bytes": self._resident_weight_bytes,
            "host_weight_bytes": self.total_expert_weight_bytes - self._resident_weight_bytes + pinned_resident_bytes,
            "pinned_host_budget_bytes": self.pinned_host_budget_bytes,
            "pinned_host_bytes": self._pinned_host_bytes,
            "pinned_host_cached_experts": list(self._pinned_host_cache),
            "resident_expert_count": len(resident),
            "resident_experts": resident,
            "prefetch_in_flight": list(self._pending_transfers),
            **self._stats,
        }
