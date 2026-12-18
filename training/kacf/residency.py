"""Bounded LRU expert placement with optional asynchronous CUDA prefetch."""

from __future__ import annotations

from collections import OrderedDict
from typing import Iterable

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


def _pin_cpu_tensors(module: nn.Module) -> list[torch.Tensor]:
    """Pin CPU storage immediately before an asynchronous host-to-device copy."""
    pinned: list[torch.Tensor] = []
    for child in module.modules():
        for parameter in child._parameters.values():
            if parameter is None or parameter.device.type != "cpu" or parameter.is_pinned():
                continue
            storage = parameter.detach().pin_memory()
            parameter.data = storage
            pinned.append(storage)
        for name, buffer in tuple(child._buffers.items()):
            if buffer is None or buffer.device.type != "cpu" or buffer.is_pinned():
                continue
            storage = buffer.pin_memory()
            child._buffers[name] = storage
            pinned.append(storage)
    return pinned


class ExpertResidencyManager:
    """Model-wide LRU with a separate, bounded slot for one expert prefetch.

    budget_bytes is the normal working-set budget. prefetch_budget_bytes is an
    additional GPU-memory reservation. The sum bounds live expert tensor storage.

    stage() leases an expert until release(). Releases record CUDA events so
    eviction cannot move weights while queued kernels still reference them.
    Inference calls through a manager must be serialized.
    """

    def __init__(
        self,
        experts: Iterable[tuple[str, nn.Module]],
        *,
        device: torch.device | str,
        budget_bytes: int,
        prefetch_budget_bytes: int = 0,
    ) -> None:
        if type(budget_bytes) is not int or budget_bytes < 1:
            raise ValueError("budget_bytes must be a positive integer")
        if type(prefetch_budget_bytes) is not int or prefetch_budget_bytes < 0:
            raise ValueError("prefetch_budget_bytes must be a non-negative integer")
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
        self.budget_bytes = budget_bytes + prefetch_budget_bytes
        self.total_expert_weight_bytes = sum(self._sizes.values())
        self._resident: OrderedDict[str, None] = OrderedDict()
        self._resident_weight_bytes = 0
        self._leased: set[str] = set()
        self._prefetched_keys: set[str] = set()
        self._pending_transfers: dict[str, torch.cuda.Event] = {}
        self._pinned_sources: dict[str, list[torch.Tensor]] = {}
        self._last_use_events: dict[str, torch.cuda.Event] = {}
        self._transfer_stream = (
            torch.cuda.Stream(device=self.device)
            if self.device.type == "cuda" and prefetch_budget_bytes > 0
            else None
        )
        self._stats = {
            "stage_sync_loads": 0,
            "prefetch_attempts": 0,
            "prefetch_started": 0,
            "prefetch_hits": 0,
            "prefetch_skipped_capacity": 0,
            "prefetch_skipped_unavailable": 0,
            "prefetch_waits": 0,
            "prefetch_evicted_unused": 0,
            "evictions": 0,
        }
        for module in self._modules.values():
            module.to(torch.device("cpu"))

    def _cleanup_completed_transfers(self) -> None:
        completed = [key for key, event in self._pending_transfers.items() if event.query()]
        for key in completed:
            self._pending_transfers.pop(key, None)
            self._pinned_sources.pop(key, None)

    def _evict(self, key: str) -> None:
        if key in self._leased:
            raise RuntimeError(f"cannot evict leased expert {key}")
        pending = self._pending_transfers.pop(key, None)
        if pending is not None:
            pending.synchronize()
            self._pinned_sources.pop(key, None)
        last_use = self._last_use_events.pop(key, None)
        if last_use is not None:
            last_use.synchronize()
        if key in self._prefetched_keys:
            self._prefetched_keys.remove(key)
            self._stats["prefetch_evicted_unused"] += 1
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
            if key in self._prefetched_keys:
                self._prefetched_keys.remove(key)
                self._stats["prefetch_hits"] += 1
            pending = self._pending_transfers.get(key)
            if pending is not None:
                torch.cuda.current_stream(self.device).wait_event(pending)
                self._stats["prefetch_waits"] += 1
        else:
            if not self._make_room(self._sizes[key]):
                raise RuntimeError("no unleased expert can be evicted within the configured residency budget")
            self._modules[key].to(self.device)
            self._resident[key] = None
            self._resident_weight_bytes += self._sizes[key]
            self._stats["stage_sync_loads"] += 1
        self._leased.add(key)
        if self._resident_weight_bytes > self.budget_bytes:
            raise RuntimeError("expert residency accounting exceeded its configured budget")
        return self._modules[key]

    def release(self, key: str) -> None:
        """Release a staged expert after enqueueing its compute on the current CUDA stream."""
        if key not in self._leased:
            raise RuntimeError(f"expert {key} is not currently leased")
        self._leased.remove(key)
        if self.device.type == "cuda":
            event = torch.cuda.Event()
            event.record(torch.cuda.current_stream(self.device))
            self._last_use_events[key] = event

    def prefetch(self, key: str) -> bool:
        """Asynchronously stage the next expert if the additional slot can hold it."""
        if key not in self._modules:
            raise KeyError(f"unknown expert key: {key}")
        self._stats["prefetch_attempts"] += 1
        if self.prefetch_budget_bytes < 1 or self._transfer_stream is None:
            self._stats["prefetch_skipped_unavailable"] += 1
            return False
        if key in self._resident:
            self._resident.move_to_end(key)
            if key not in self._prefetched_keys:
                self._stats["prefetch_hits"] += 1
            return True
        if not self._make_room(self._sizes[key]):
            self._stats["prefetch_skipped_capacity"] += 1
            return False

        module = self._modules[key]
        try:
            pinned_sources = _pin_cpu_tensors(module)
            with torch.cuda.stream(self._transfer_stream):
                module.to(self.device, non_blocking=True)
                event = torch.cuda.Event()
                event.record(self._transfer_stream)
        except Exception:
            # Prefetch is an optimization only. Restore the module to host
            # memory and let the next stage() use the synchronous safe path.
            self._transfer_stream.synchronize()
            module.to(torch.device("cpu"))
            self._stats["prefetch_skipped_unavailable"] += 1
            return False
        self._pinned_sources[key] = pinned_sources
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
        pinned_source_bytes = sum(
            tensor.numel() * tensor.element_size()
            for sources in self._pinned_sources.values()
            for tensor in sources
        )
        return {
            "enabled": True,
            "device": str(self.device),
            "working_set_budget_bytes": self.working_set_budget_bytes,
            "prefetch_budget_bytes": self.prefetch_budget_bytes,
            "budget_bytes": self.budget_bytes,
            "total_expert_weight_bytes": self.total_expert_weight_bytes,
            "resident_weight_bytes": self._resident_weight_bytes,
            "host_weight_bytes": self.total_expert_weight_bytes - self._resident_weight_bytes + pinned_source_bytes,
            "pinned_source_bytes": pinned_source_bytes,
            "resident_expert_count": len(resident),
            "resident_experts": resident,
            "prefetch_in_flight": list(self._pending_transfers),
            **self._stats,
        }
