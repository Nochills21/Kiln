"""Memory-aware weight residency.

A `ResidentWeightStore` keeps named tensors on disk (one safe tensor file per
tensor) and only keeps as many of them in RAM as fit inside a fixed byte
budget. Least-recently-used tensors are evicted. Stats prove the budget was
respected and how often tensors had to be reloaded.
"""
from __future__ import annotations

import re
from collections import OrderedDict
from pathlib import Path

import torch

_SAFE = re.compile(r"[^A-Za-z0-9_.-]")


class ResidentWeightStore:
    def __init__(self, directory, budget_bytes: int):
        if budget_bytes <= 0:
            raise ValueError("budget_bytes must be positive")
        self.dir = Path(directory)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.budget = int(budget_bytes)
        self._cache: "OrderedDict[str, torch.Tensor]" = OrderedDict()
        self._sizes: dict[str, int] = {}
        self._resident = 0
        self.stats = {
            "hits": 0,
            "misses": 0,
            "loads": 0,
            "evictions": 0,
            "peak_resident_bytes": 0,
            "budget_bytes": self.budget,
        }

    # ------------------------------------------------------------------ paths
    def _path(self, name: str) -> Path:
        return self.dir / (_SAFE.sub("_", name) + ".pt")

    @staticmethod
    def _nbytes(t: torch.Tensor) -> int:
        return t.numel() * t.element_size()

    # ------------------------------------------------------------------ write
    def put(self, name: str, tensor: torch.Tensor) -> None:
        t = tensor.detach().to("cpu").contiguous()
        torch.save(t, self._path(name))
        self._sizes[name] = self._nbytes(t)

    def save_state_dict(self, state_dict) -> list[str]:
        names = []
        for name, tensor in state_dict.items():
            self.put(name, tensor)
            names.append(name)
        return names

    # ------------------------------------------------------------------- read
    @property
    def resident_bytes(self) -> int:
        return self._resident

    def __contains__(self, name: str) -> bool:
        return name in self._sizes

    @property
    def names(self) -> list[str]:
        return list(self._sizes)

    def _evict_until(self, needed: int, protected: str | None = None):
        while self._cache and self._resident + needed > self.budget:
            old_name, old_tensor = next(iter(self._cache.items()))
            if old_name == protected:
                break
            self._cache.pop(old_name, None)
            self._resident -= self._nbytes(old_tensor)
            self.stats["evictions"] += 1

    def get(self, name: str) -> torch.Tensor:
        if name not in self._sizes:
            raise KeyError(f"unknown weight: {name}")
        if name in self._cache:
            self.stats["hits"] += 1
            self._cache.move_to_end(name)
            return self._cache[name]
        self.stats["misses"] += 1
        size = self._sizes[name]
        if size > self.budget:
            # A single tensor larger than the budget cannot be cached.
            self.stats["loads"] += 1
            return torch.load(self._path(name), weights_only=True)
        self._evict_until(size)
        tensor = torch.load(self._path(name), weights_only=True)
        self.stats["loads"] += 1
        self._cache[name] = tensor
        self._resident += size
        if self._resident > self.stats["peak_resident_bytes"]:
            self.stats["peak_resident_bytes"] = self._resident
        return tensor

    def clear(self) -> None:
        self._cache.clear()
        self._resident = 0

    def stats_snapshot(self) -> dict:
        snap = dict(self.stats)
        snap["resident_bytes"] = self._resident
        snap["tensor_count"] = len(self._sizes)
        snap["total_weight_bytes"] = sum(self._sizes.values())
        return snap
