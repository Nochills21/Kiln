"""Bounded least-recently-used placement for sparse expert weights."""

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


class ExpertResidencyManager:
    """Stage a byte-bounded LRU set of expert modules onto one execution device.

    Modules not in the working set remain on CPU. This controls accelerator
    weight residency only; host memory continues to own the complete weights.
    """

    def __init__(
        self,
        experts: Iterable[tuple[str, nn.Module]],
        *,
        device: torch.device | str,
        budget_bytes: int,
    ) -> None:
        if type(budget_bytes) is not int or budget_bytes < 1:
            raise ValueError("budget_bytes must be a positive integer")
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
            if size > budget_bytes:
                raise ValueError(
                    f"expert {key} needs {size} bytes, exceeding the {budget_bytes}-byte residency budget"
                )
            self._modules[key] = module
            self._sizes[key] = size

        self.budget_bytes = budget_bytes
        self.total_expert_weight_bytes = sum(self._sizes.values())
        self._resident: OrderedDict[str, None] = OrderedDict()
        self._resident_weight_bytes = 0

        # Validate every module before moving any of them, so a malformed
        # entry cannot leave a partially offloaded model behind.
        for module in self._modules.values():
            module.to(torch.device("cpu"))

    def stage(self, key: str) -> nn.Module:
        """Return an expert on the execution device, evicting LRU weights as needed."""
        if key not in self._modules:
            raise KeyError(f"unknown expert key: {key}")
        if key in self._resident:
            self._resident.move_to_end(key)
            return self._modules[key]

        required = self._sizes[key]
        while self._resident and self._resident_weight_bytes + required > self.budget_bytes:
            evicted_key, _ = self._resident.popitem(last=False)
            self._modules[evicted_key].to(torch.device("cpu"))
            self._resident_weight_bytes -= self._sizes[evicted_key]

        module = self._modules[key]
        module.to(self.device)
        self._resident[key] = None
        self._resident_weight_bytes += required
        if self._resident_weight_bytes > self.budget_bytes:
            raise RuntimeError("expert residency accounting exceeded its configured budget")
        return module

    def manifest(self) -> dict[str, object]:
        resident = list(self._resident.keys())
        return {
            "enabled": True,
            "device": str(self.device),
            "budget_bytes": self.budget_bytes,
            "total_expert_weight_bytes": self.total_expert_weight_bytes,
            "resident_weight_bytes": self._resident_weight_bytes,
            "host_weight_bytes": self.total_expert_weight_bytes - self._resident_weight_bytes,
            "resident_expert_count": len(resident),
            "resident_experts": resident,
        }
