"""Weight-only quantisation for Kiln models.

Two modes:
- `int8`: per-output-row symmetric int8 (one float scale per row).
- `int4`: group-wise symmetric int4 (packed two nibbles per byte, one scale
  per group of `group_size` columns).

Both store quantised weights as buffers and dequantise on the fly in
`forward`. The module is a drop-in replacement for bias-free `nn.Linear`.
"""
from __future__ import annotations

import torch
import torch.nn as nn
import torch.nn.functional as F


def quantize_int8_per_row(weight: torch.Tensor):
    w = weight.detach().float()
    scale = w.abs().amax(dim=1, keepdim=True).clamp_min(1e-8) / 127.0
    q = torch.clamp(torch.round(w / scale), -127, 127).to(torch.int8)
    return q, scale


def dequantize_int8(q: torch.Tensor, scale: torch.Tensor) -> torch.Tensor:
    return q.float() * scale


def quantize_int4_groupwise(weight: torch.Tensor, group_size: int = 32):
    """Return (packed_uint8, scale, original_cols)."""
    w = weight.detach().float()
    out_f, in_f = w.shape
    pad = (group_size - in_f % group_size) % group_size
    if pad:
        w = F.pad(w, (0, pad))
    groups = w.shape[1] // group_size
    wg = w.view(out_f, groups, group_size)
    scale = wg.abs().amax(dim=-1, keepdim=True).clamp_min(1e-8) / 7.0
    q = torch.clamp(torch.round(wg / scale), -8, 7).to(torch.int8) + 8  # 0..15
    q = q.view(out_f, -1)
    if q.shape[1] % 2:
        q = F.pad(q, (0, 1))
    packed = (q[:, 0::2] | (q[:, 1::2] << 4)).to(torch.uint8)
    return packed, scale.squeeze(-1), in_f


def dequantize_int4_groupwise(packed: torch.Tensor, scale: torch.Tensor,
                              original_cols: int,
                              group_size: int = 32) -> torch.Tensor:
    low = (packed & 0x0F).to(torch.int16) - 8
    high = ((packed >> 4) & 0x0F).to(torch.int16) - 8
    q = torch.stack([low, high], dim=-1).reshape(packed.shape[0], -1)
    groups = scale.shape[1]
    q = q[:, : groups * group_size].float().view(q.shape[0], groups, group_size)
    w = (q * scale.unsqueeze(-1)).view(q.shape[0], -1)
    return w[:, :original_cols]


class QuantLinear(nn.Module):
    """Bias-free linear layer backed by int8 or int4 quantised weights."""

    def __init__(self, weight: torch.Tensor, mode: str = "int8",
                 group_size: int = 32):
        super().__init__()
        if mode not in ("int8", "int4"):
            raise ValueError(f"unknown quantisation mode: {mode}")
        self.mode = mode
        self.group_size = group_size
        self.in_features = int(weight.shape[1])
        self.out_features = int(weight.shape[0])
        if mode == "int8":
            q, scale = quantize_int8_per_row(weight)
            self.register_buffer("qweight", q)
            self.register_buffer("scale", scale)
        else:
            packed, scale, cols = quantize_int4_groupwise(weight, group_size)
            self.register_buffer("qweight", packed)
            self.register_buffer("scale", scale)
            self.in_features = cols

    def dequantize(self) -> torch.Tensor:
        if self.mode == "int8":
            return dequantize_int8(self.qweight, self.scale)
        return dequantize_int4_groupwise(
            self.qweight, self.scale, self.in_features, self.group_size
        )

    def forward(self, x):
        return F.linear(x, self.dequantize())


DEFAULT_SKIP = ("lm_head", "exit_gate", "router")


def quantize_model(model: nn.Module, mode: str = "int8",
                   group_size: int = 32, skip=DEFAULT_SKIP) -> int:
    """Replace eligible nn.Linear layers in-place. Returns the count replaced."""
    replaced = 0

    def _convert(module, prefix=""):
        nonlocal replaced
        for name, child in list(module.named_children()):
            qname = f"{prefix}.{name}" if prefix else name
            if isinstance(child, nn.Linear):
                if any(s in qname for s in skip):
                    continue
                setattr(
                    module, name,
                    QuantLinear(child.weight.detach(), mode=mode,
                                group_size=group_size),
                )
                replaced += 1
            else:
                _convert(child, qname)

    _convert(model)
    return replaced


def model_weight_bytes(model: nn.Module) -> int:
    """Bytes used by parameters and persistent quantisation buffers."""
    seen = set()
    total = 0
    for p in model.parameters():
        if id(p) in seen:
            continue
        seen.add(id(p))
        total += p.numel() * p.element_size()
    for name, b in model.named_buffers():
        if name in ("rope_cos", "rope_sin"):
            continue
        total += b.numel() * b.element_size()
    return total


def model_weight_mb(model: nn.Module) -> float:
    return model_weight_bytes(model) / 1e6
