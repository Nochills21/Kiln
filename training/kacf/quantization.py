"""Reference group-wise INT4 weight storage for KACF CPU inference."""
from __future__ import annotations
import math
import torch
from torch import Tensor, nn
from torch.nn import functional as F

class Int4Linear(nn.Module):
    """Linear layer with packed signed INT4 weights and bounded multi-group tiles."""
    def __init__(self, source: nn.Linear, group_size: int = 64, tile_groups: int = 4, backend: str = "pytorch"):
        super().__init__()
        if group_size < 2 or group_size % 2:
            raise ValueError("INT4 group_size must be an even integer >= 2")
        if type(tile_groups) is not int or tile_groups < 1 or tile_groups > 256:
            raise ValueError("tile_groups must be an integer from 1 to 256")
        if backend not in {"pytorch", "native"}:
            raise ValueError("INT4 backend must be pytorch or native")
        if source.weight.device.type != "cpu":
            raise ValueError("reference INT4 storage currently supports CPU weights only")
        self.tile_groups = tile_groups
        self.backend = backend
        self.in_features = source.in_features
        self.out_features = source.out_features
        self.group_size = min(group_size, max(2, self.in_features))
        if self.group_size % 2:
            self.group_size -= 1
        self.padded_in_features = math.ceil(self.in_features / self.group_size) * self.group_size
        weight = source.weight.detach().float()
        padded = F.pad(weight, (0, self.padded_in_features - self.in_features))
        grouped = padded.reshape(self.out_features, -1, self.group_size)
        scales = grouped.abs().amax(dim=-1).clamp_min(1e-8) / 7.0
        quantized = torch.round(grouped / scales.unsqueeze(-1)).clamp(-7, 7).to(torch.int8)
        flat = quantized.reshape(self.out_features, self.padded_in_features)
        unsigned = (flat.to(torch.int16) & 0x0F).to(torch.uint8)
        packed = unsigned[:, 0::2] | (unsigned[:, 1::2] << 4)
        self.register_buffer("packed_weight", packed.contiguous())
        self.register_buffer("scales", scales.contiguous())
        self.register_buffer("bias", source.bias.detach().float().clone() if source.bias is not None else None)

    def dequantize_weight(self, *, dtype: torch.dtype = torch.float32) -> Tensor:
        low = (self.packed_weight & 0x0F).to(torch.int16)
        high = ((self.packed_weight >> 4) & 0x0F).to(torch.int16)
        unpacked = torch.stack((low, high), dim=-1).reshape(self.out_features, self.padded_in_features)
        signed = torch.where(unpacked >= 8, unpacked - 16, unpacked).to(torch.float32)
        grouped = signed.reshape(self.out_features, -1, self.group_size)
        restored = grouped * self.scales.unsqueeze(-1)
        return restored.reshape(self.out_features, self.padded_in_features)[:, :self.in_features].to(dtype=dtype)

    def forward(self, inputs: Tensor) -> Tensor:
        """Execute bounded multi-group tiles without reconstructing the full matrix.

        tile_groups trades temporary memory for fewer Python/PyTorch matmul
        launches. This path never materializes the full FP32 weight matrix
        unless a caller explicitly invokes dequantize_weight.
        """
        if inputs.shape[-1] != self.in_features:
            raise ValueError(
                f"expected input feature width {self.in_features}, got {inputs.shape[-1]}"
            )
        if self.backend == "native":
            from training.kacf.native_int4 import load_native_int4

            extension = load_native_int4()
            return extension.int4_linear_forward(
                inputs, self.packed_weight, self.scales, self.bias,
                self.in_features, self.group_size,
            )
        output = None
        group_count = self.padded_in_features // self.group_size
        for first_group in range(0, group_count, self.tile_groups):
            groups_in_tile = min(self.tile_groups, group_count - first_group)
            feature_start = first_group * self.group_size
            padded_feature_end = feature_start + groups_in_tile * self.group_size
            feature_end = min(padded_feature_end, self.in_features)
            byte_start = feature_start // 2
            byte_end = padded_feature_end // 2
            packed = self.packed_weight[:, byte_start:byte_end]
            low = (packed & 0x0F).to(torch.int16)
            high = ((packed >> 4) & 0x0F).to(torch.int16)
            unpacked = torch.stack((low, high), dim=-1).reshape(
                self.out_features, groups_in_tile * self.group_size
            )
            signed = torch.where(unpacked >= 8, unpacked - 16, unpacked).to(
                dtype=inputs.dtype
            )
            scales = self.scales[:, first_group:first_group + groups_in_tile]
            tile_weight = (
                signed.reshape(self.out_features, groups_in_tile, self.group_size)
                * scales.to(dtype=inputs.dtype).unsqueeze(-1)
            ).reshape(self.out_features, groups_in_tile * self.group_size)
            tile_weight = tile_weight[:, :feature_end - feature_start]
            tile_bias = None
            if output is None and self.bias is not None:
                tile_bias = self.bias.to(dtype=inputs.dtype)
            partial = F.linear(
                inputs[..., feature_start:feature_end], tile_weight, tile_bias
            )
            output = partial if output is None else output + partial
        if output is None:
            raise RuntimeError("INT4 linear has no executable input groups")
        return output

def quantize_model_int4(
    model: nn.Module, *, group_size: int = 64, tile_groups: int = 4,
    backend: str = "pytorch",
) -> int:
    """Replace eligible Linear children in-place, excluding tied LM output head."""
    replaced = 0
    def visit(parent: nn.Module, prefix: str = "") -> None:
        nonlocal replaced
        for name, child in list(parent.named_children()):
            full_name = f"{prefix}.{name}" if prefix else name
            if full_name == "lm_head":
                continue
            if isinstance(child, nn.Linear):
                setattr(parent, name, Int4Linear(
                    child, group_size=group_size, tile_groups=tile_groups, backend=backend
                ))
                replaced += 1
            else:
                visit(child, full_name)
    visit(model)
    if replaced == 0:
        raise ValueError("model has no eligible Linear layers to quantize")
    return replaced
