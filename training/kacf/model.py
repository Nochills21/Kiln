"""First-party KACF neural model prototype.

From-scratch PyTorch implementation: no imported model classes, external
checkpoints, tokenizer, or pretrained weights. Architecture prototype only.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

import torch
from torch import Tensor, nn
from torch.nn import functional as F

from .residency import ExpertResidencyManager


@dataclass(frozen=True)
class KACFConfig:
    vocab_size: int = 4096
    max_seq_len: int = 512
    width: int = 256
    layers: int = 6
    heads: int = 4
    experts: int = 4
    expert_top_k: int = 2
    dropout: float = 0.0
    bias: bool = False

    def __post_init__(self) -> None:
        if self.vocab_size < 2 or self.max_seq_len < 1:
            raise ValueError("vocab_size must be >= 2 and max_seq_len >= 1")
        if self.width < 8 or self.layers < 1 or self.heads < 1:
            raise ValueError("width, layers and heads must be positive")
        if self.width % self.heads:
            raise ValueError("width must be divisible by heads")
        if self.experts < 1 or not 1 <= self.expert_top_k <= self.experts:
            raise ValueError("expert_top_k must be between 1 and experts")
        if not 0.0 <= self.dropout < 1.0:
            raise ValueError("dropout must be in [0, 1)")


@dataclass
class KACFCache:
    """Fixed-capacity per-layer key/value storage for incremental inference."""

    key_values: tuple[tuple[Tensor, Tensor], ...]
    length: int
    capacity: int
    batch_size: int
    device: torch.device
    dtype: torch.dtype
    model_identity: object
    cache_dtype: torch.dtype | None = None
    key_value_scales: tuple[tuple[Tensor, Tensor], ...] | None = None


class RMSNorm(nn.Module):
    def __init__(self, width: int, eps: float = 1e-6) -> None:
        super().__init__()
        self.weight = nn.Parameter(torch.ones(width))
        self.eps = eps

    def forward(self, x: Tensor) -> Tensor:
        scale = torch.rsqrt(x.float().pow(2).mean(dim=-1, keepdim=True) + self.eps)
        return (x * scale.to(dtype=x.dtype)) * self.weight


class CausalSelfAttention(nn.Module):
    def __init__(self, config: KACFConfig) -> None:
        super().__init__()
        self.heads = config.heads
        self.head_dim = config.width // config.heads
        self.qkv = nn.Linear(config.width, 3 * config.width, bias=config.bias)
        self.proj = nn.Linear(config.width, config.width, bias=config.bias)
        self.dropout = config.dropout

    def forward(self, x: Tensor, active_mask: Tensor | None = None) -> Tensor:
        batch, length, width = x.shape
        dropout_p = self.dropout if self.training else 0.0
        if active_mask is None:
            qkv = self.qkv(x).view(batch, length, 3, self.heads, self.head_dim)
            q, k, v = qkv.unbind(dim=2)
            q, k, v = q.transpose(1, 2), k.transpose(1, 2), v.transpose(1, 2)
            attended = F.scaled_dot_product_attention(
                q, k, v, is_causal=True, dropout_p=dropout_p,
            )
            attended = attended.transpose(1, 2).contiguous().view(batch, length, width)
            return self.proj(attended)

        # K/V are needed for every causal position, but Q and output projection
        # are computed only for tokens whose depth budget is still active.
        flat = x.reshape(batch * length, width)
        active_rows = torch.where(active_mask.reshape(-1))[0]
        if active_rows.numel() == 0:
            return torch.zeros_like(x)
        batch_rows = torch.div(active_rows, length, rounding_mode="floor")
        query_positions = active_rows.remainder(length)
        q_weight, k_weight, v_weight = self.qkv.weight.split(width, dim=0)
        if self.qkv.bias is None:
            q_bias = k_bias = v_bias = None
        else:
            q_bias, k_bias, v_bias = self.qkv.bias.split(width, dim=0)
        keys = F.linear(flat, k_weight, k_bias).view(batch, length, self.heads, self.head_dim)
        values = F.linear(flat, v_weight, v_bias).view(batch, length, self.heads, self.head_dim)
        queries = F.linear(flat.index_select(0, active_rows), q_weight, q_bias)
        queries = queries.view(-1, self.heads, 1, self.head_dim)
        keys = keys.index_select(0, batch_rows).transpose(1, 2)
        values = values.index_select(0, batch_rows).transpose(1, 2)
        key_positions = torch.arange(length, device=x.device)
        causal_mask = (key_positions[None, :] <= query_positions[:, None])[:, None, None, :]
        attended = F.scaled_dot_product_attention(
            queries, keys, values, attn_mask=causal_mask,
            is_causal=False, dropout_p=dropout_p,
        )
        attended = attended.transpose(1, 2).reshape(-1, width)
        projected = self.proj(attended)
        scattered = torch.zeros_like(flat).index_copy(0, active_rows, projected)
        return scattered.view(batch, length, width)


    def forward_with_cache(
        self, x: Tensor, cache_capacity: int, cache_dtype: torch.dtype | None = None
    ) -> tuple[Tensor, tuple[Tensor, Tensor], tuple[Tensor, Tensor] | None]:
        """Prefill once into fixed-capacity K/V buffers."""
        batch, length, width = x.shape
        if not length <= cache_capacity:
            raise ValueError("cache capacity is smaller than the prompt")
        qkv = self.qkv(x).view(batch, length, 3, self.heads, self.head_dim)
        q, k, v = qkv.unbind(dim=2)
        q, k, v = q.transpose(1, 2), k.transpose(1, 2), v.transpose(1, 2)

        storage_dtype = cache_dtype or x.dtype
        key_buffer = torch.empty((batch, self.heads, cache_capacity, self.head_dim), device=x.device, dtype=storage_dtype)
        value_buffer = torch.empty((batch, self.heads, cache_capacity, self.head_dim), device=x.device, dtype=storage_dtype)
        scales = None
        if storage_dtype == torch.int8:
            key_scales = torch.ones((batch, self.heads, cache_capacity, 1), device=x.device, dtype=torch.float32)
            value_scales = torch.ones_like(key_scales)
            key_scale = k.float().abs().amax(dim=-1, keepdim=True).clamp_min(1e-8) / 127.0
            value_scale = v.float().abs().amax(dim=-1, keepdim=True).clamp_min(1e-8) / 127.0
            key_buffer[:, :, :length, :].copy_(torch.round(k.float() / key_scale).clamp(-127, 127).to(torch.int8))
            value_buffer[:, :, :length, :].copy_(torch.round(v.float() / value_scale).clamp(-127, 127).to(torch.int8))
            key_scales[:, :, :length, :].copy_(key_scale)
            value_scales[:, :, :length, :].copy_(value_scale)
            scales = (key_scales, value_scales)
            active_keys = key_buffer[:, :, :length, :].float() * key_scales[:, :, :length, :]
            active_values = value_buffer[:, :, :length, :].float() * value_scales[:, :, :length, :]
        else:
            key_buffer[:, :, :length, :].copy_(k.to(storage_dtype))
            value_buffer[:, :, :length, :].copy_(v.to(storage_dtype))
            active_keys = key_buffer[:, :, :length, :].to(dtype=q.dtype)
            active_values = value_buffer[:, :, :length, :].to(dtype=q.dtype)
        attended = F.scaled_dot_product_attention(
            q,
            active_keys.to(dtype=q.dtype),
            active_values.to(dtype=q.dtype),
            is_causal=True,
            dropout_p=0.0,
        )
        attended = attended.transpose(1, 2).contiguous().view(batch, length, width)
        return self.proj(attended), (key_buffer, value_buffer), scales

    def forward_step(
        self,
        x: Tensor,
        cache: tuple[Tensor, Tensor],
        cache_length: int,
        scales: tuple[Tensor, Tensor] | None = None,
    ) -> tuple[Tensor, tuple[Tensor, Tensor]]:
        """Write one token into the next cache slot without reallocating."""
        batch, length, width = x.shape
        if length != 1:
            raise ValueError("cached attention accepts exactly one new token")
        key_buffer, value_buffer = cache
        qkv = self.qkv(x).view(batch, 1, 3, self.heads, self.head_dim)
        q, k, v = qkv.unbind(dim=2)
        q, k, v = q.transpose(1, 2), k.transpose(1, 2), v.transpose(1, 2)

        # In-place writes preserve the original fixed-capacity storage.
        if key_buffer.dtype == torch.int8:
            if scales is None:
                raise ValueError("INT8 KV cache is missing per-token scales")
            key_scale = k.float().abs().amax(dim=-1, keepdim=True).clamp_min(1e-8) / 127.0
            value_scale = v.float().abs().amax(dim=-1, keepdim=True).clamp_min(1e-8) / 127.0
            key_buffer[:, :, cache_length:cache_length + 1, :].copy_(torch.round(k.float() / key_scale).clamp(-127, 127).to(torch.int8))
            value_buffer[:, :, cache_length:cache_length + 1, :].copy_(torch.round(v.float() / value_scale).clamp(-127, 127).to(torch.int8))
            scales[0][:, :, cache_length:cache_length + 1, :].copy_(key_scale)
            scales[1][:, :, cache_length:cache_length + 1, :].copy_(value_scale)
            active_keys = key_buffer[:, :, :cache_length + 1, :].float() * scales[0][:, :, :cache_length + 1, :]
            active_values = value_buffer[:, :, :cache_length + 1, :].float() * scales[1][:, :, :cache_length + 1, :]
        else:
            key_buffer[:, :, cache_length:cache_length + 1, :].copy_(k.to(key_buffer.dtype))
            value_buffer[:, :, cache_length:cache_length + 1, :].copy_(v.to(value_buffer.dtype))
            active_keys = key_buffer[:, :, :cache_length + 1, :].to(dtype=q.dtype)
            active_values = value_buffer[:, :, :cache_length + 1, :].to(dtype=q.dtype)
        attended = F.scaled_dot_product_attention(
            q,
            active_keys.to(dtype=q.dtype),
            active_values.to(dtype=q.dtype),
            is_causal=False,
            dropout_p=0.0,
        )
        attended = attended.transpose(1, 2).contiguous().view(batch, 1, width)
        return self.proj(attended), cache


class SwiGLU(nn.Module):
    def __init__(self, width: int, hidden: int, bias: bool) -> None:
        super().__init__()
        self.gate = nn.Linear(width, hidden, bias=bias)
        self.value = nn.Linear(width, hidden, bias=bias)
        self.down = nn.Linear(hidden, width, bias=bias)

    def forward(self, x: Tensor) -> Tensor:
        return self.down(F.silu(self.gate(x)) * self.value(x))


class SparseSpecialists(nn.Module):
    """Top-k token routing; only selected expert modules execute per token."""

    def __init__(self, config: KACFConfig) -> None:
        super().__init__()
        hidden = 4 * config.width
        self.router = nn.Linear(config.width, config.experts, bias=False)
        self.experts = nn.ModuleList(
            SwiGLU(config.width, hidden, config.bias)
            for _ in range(config.experts)
        )
        self.top_k = config.expert_top_k
        self.expert_count = config.experts
        self._residency_manager: ExpertResidencyManager | None = None
        self._residency_prefix = ""

    def bind_residency_manager(
        self, manager: ExpertResidencyManager, *, prefix: str
    ) -> None:
        if self._residency_manager is not None:
            raise RuntimeError("expert residency manager is already configured")
        self._residency_manager = manager
        self._residency_prefix = prefix

    def forward(
        self, x: Tensor, active_mask: Tensor | None = None
    ) -> tuple[Tensor, Tensor, Tensor, Tensor]:
        batch, length, width = x.shape
        flat_all = x.reshape(batch * length, width)
        if active_mask is None:
            active_rows = torch.arange(flat_all.shape[0], device=x.device)
        else:
            active_rows = torch.where(active_mask.reshape(-1))[0]
        flat = flat_all.index_select(0, active_rows)
        if flat.shape[0] == 0:
            zero = x.sum() * 0.0
            return torch.zeros_like(x), x.new_zeros((0, self.expert_count)), torch.zeros(
                self.expert_count, device=x.device, dtype=torch.long
            ), zero
        router_logits = self.router(flat)
        probabilities = F.softmax(router_logits.float(), dim=-1)
        top_values, top_indices = torch.topk(router_logits, self.top_k, dim=-1)
        top_weights = F.softmax(top_values.float(), dim=-1).to(dtype=x.dtype)
        routed = torch.zeros_like(flat)
        counts = torch.zeros(self.expert_count, device=x.device, dtype=torch.long)

        # Keep the no-offload path free of a GPU-to-host route-ID sync. When
        # offloading, rank active experts by routed work so the largest
        # compute slice runs first and can hide the next expert's H2D transfer.
        if self._residency_manager is not None:
            active_expert_ids = torch.unique(top_indices).detach().cpu().tolist()
        else:
            active_expert_ids = range(self.expert_count)
        expert_routes = []
        for expert_id in active_expert_ids:
            token_rows, route_slots = torch.where(top_indices == expert_id)
            if token_rows.numel():
                expert_routes.append((expert_id, token_rows, route_slots))
        if self._residency_manager is not None:
            expert_routes.sort(key=lambda route: (-route[1].numel(), route[0]))

        for active_index, (expert_id, token_rows, route_slots) in enumerate(expert_routes):
            expert = self.experts[expert_id]
            if self._residency_manager is not None:
                expert_key = f"{self._residency_prefix}/expert-{expert_id}"
                expert = self._residency_manager.stage(expert_key)
                try:
                    if active_index + 1 < len(expert_routes):
                        next_expert_id = expert_routes[active_index + 1][0]
                        next_key = f"{self._residency_prefix}/expert-{next_expert_id}"
                        self._residency_manager.prefetch(next_key)
                    expert_output = expert(flat.index_select(0, token_rows))
                finally:
                    self._residency_manager.release(expert_key)
            else:
                expert_output = expert(flat.index_select(0, token_rows))
            weights = top_weights[token_rows, route_slots].unsqueeze(-1)
            routed = routed.index_add(0, token_rows, expert_output * weights)
            counts[expert_id] = token_rows.numel()

        # Switch-style auxiliary objective: align probability mass with the
        # observed top-k assignment distribution. Counts are diagnostics only;
        # the probability term carries gradients into the router.
        assignment_fraction = counts.float() / max(flat.shape[0] * self.top_k, 1)
        load_balance_loss = self.expert_count * torch.sum(
            probabilities.mean(dim=0) * assignment_fraction
        )
        scattered = torch.zeros_like(flat_all).index_copy(0, active_rows, routed)
        return (
            scattered.view(batch, length, width),
            router_logits,
            counts,
            load_balance_loss,
        )


class KACFBlock(nn.Module):
    def __init__(self, config: KACFConfig) -> None:
        super().__init__()
        self.attn_norm = RMSNorm(config.width)
        self.attention = CausalSelfAttention(config)
        self.ffn_norm = RMSNorm(config.width)
        self.shared_ffn = SwiGLU(config.width, 4 * config.width, config.bias)
        self.experts = SparseSpecialists(config)
        self.dropout = nn.Dropout(config.dropout)

    def forward(
        self, x: Tensor, active_mask: Tensor | None = None
    ) -> tuple[Tensor, Tensor, Tensor, Tensor]:
        # Every token remains available as a causal key/value. Only active
        # token queries are committed, and inactive tokens keep their state.
        attended = self.attention(self.attn_norm(x), active_mask)
        if active_mask is None:
            x = x + self.dropout(attended)
        else:
            x = torch.where(
                active_mask.unsqueeze(-1),
                x + self.dropout(attended),
                x,
            )
        normalized = self.ffn_norm(x)
        if active_mask is None:
            shared = self.shared_ffn(normalized)
        else:
            flat = normalized.reshape(-1, normalized.shape[-1])
            active_rows = torch.where(active_mask.reshape(-1))[0]
            active_values = self.shared_ffn(flat.index_select(0, active_rows))
            shared = torch.zeros_like(flat).index_copy(0, active_rows, active_values)
            shared = shared.view_as(normalized)
        specialist, router_logits, expert_counts, balance_loss = self.experts(
            normalized, active_mask
        )
        updated = x + self.dropout(shared + specialist)
        if active_mask is not None:
            updated = torch.where(active_mask.unsqueeze(-1), updated, x)
        return updated, router_logits, expert_counts, balance_loss


    def forward_with_cache(
        self, x: Tensor, cache_capacity: int, cache_dtype: torch.dtype | None = None
    ) -> tuple[Tensor, tuple[Tensor, Tensor], tuple[Tensor, Tensor] | None]:
        attended, cache, scales = self.attention.forward_with_cache(
            self.attn_norm(x), cache_capacity, cache_dtype
        )
        x = x + self.dropout(attended)
        normalized = self.ffn_norm(x)
        shared = self.shared_ffn(normalized)
        specialist, _, _, _ = self.experts(normalized)
        return x + self.dropout(shared + specialist), cache, scales

    def forward_step(
        self, x: Tensor, cache: tuple[Tensor, Tensor], cache_length: int,
        scales: tuple[Tensor, Tensor] | None = None,
    ) -> tuple[Tensor, tuple[Tensor, Tensor]]:
        attended, updated_cache = self.attention.forward_step(
            self.attn_norm(x), cache, cache_length, scales
        )
        x = x + self.dropout(attended)
        normalized = self.ffn_norm(x)
        shared = self.shared_ffn(normalized)
        specialist, _, _, _ = self.experts(normalized)
        return x + self.dropout(shared + specialist), updated_cache


class KACFModel(nn.Module):
    """Compact decoder with shared computation and sparse specialist capacity.

    The explicit depth argument is controlled by KACF's calibrated scheduler.
    This prototype does not make its own uncalibrated early-exit decisions.
    """

    def __init__(self, config: KACFConfig | None = None) -> None:
        super().__init__()
        self.config = config or KACFConfig()
        self._cache_identity = object()
        self._expert_residency_manager: ExpertResidencyManager | None = None
        self.token_embedding = nn.Embedding(self.config.vocab_size, self.config.width)
        self.position_embedding = nn.Embedding(self.config.max_seq_len, self.config.width)
        self.blocks = nn.ModuleList(KACFBlock(self.config) for _ in range(self.config.layers))
        # Predict whether each token needs another layer. This head is trained
        # only against explicit depth targets; it is not confidence estimation.
        self.halting_heads = nn.ModuleList(
            nn.Linear(self.config.width, 1, bias=True)
            for _ in range(max(self.config.layers - 1, 0))
        )
        self.final_norm = RMSNorm(self.config.width)
        self.lm_head = nn.Linear(self.config.width, self.config.vocab_size, bias=False)
        self.lm_head.weight = self.token_embedding.weight
        self.apply(self._init_weights)

    @staticmethod
    def _init_weights(module: nn.Module) -> None:
        if isinstance(module, nn.Linear):
            nn.init.normal_(module.weight, mean=0.0, std=0.02)
            if module.bias is not None:
                nn.init.zeros_(module.bias)
        elif isinstance(module, nn.Embedding):
            nn.init.normal_(module.weight, mean=0.0, std=0.02)

    @staticmethod
    def _router_z_loss(routing_logits: list[Tensor], reference: Tensor) -> Tensor:
        """Penalize extreme router log-partition values without detaching gradients."""
        active_logits = [logits for logits in routing_logits if logits.numel() > 0]
        if not active_logits:
            return reference.sum() * 0.0
        return torch.stack([
            torch.logsumexp(logits.float(), dim=-1).square().mean()
            for logits in active_logits
        ]).mean()

    @property
    def parameter_count(self) -> int:
        return sum(parameter.numel() for parameter in self.parameters())

    def architecture_manifest(self) -> dict[str, Any]:
        return {
            "architecture": "KACF-Decoder-Prototype",
            "config": asdict(self.config),
            "parameter_count": self.parameter_count,
            "tied_embeddings": self.lm_head.weight.data_ptr() == self.token_embedding.weight.data_ptr(),
            "external_checkpoint_required": False,
        }


    def train(self, mode: bool = True) -> "KACFModel":
        if mode and self._expert_residency_manager is not None:
            raise RuntimeError("a model with CUDA expert offload cannot be returned to training mode")
        return super().train(mode)

    def enable_cuda_expert_offload(
        self, *, max_resident_bytes: int, prefetch_bytes: int = 0,
        pinned_host_bytes: int | None = None,
    ) -> dict[str, Any]:
        """Keep expert weights on host memory and stage a bounded CUDA LRU working set."""
        if self.training:
            raise RuntimeError("call model.eval() before enabling expert offload")
        if not torch.cuda.is_available():
            raise RuntimeError("CUDA expert offload requires an available CUDA device")
        if type(max_resident_bytes) is not int or max_resident_bytes < 1:
            raise ValueError("max_resident_bytes must be a positive integer")
        if self._expert_residency_manager is not None:
            raise RuntimeError("CUDA expert offload is already enabled")

        devices = {parameter.device for parameter in self.parameters()}
        if len(devices) != 1 or next(iter(devices)).type != "cuda":
            raise ValueError("move the complete model to one CUDA device before enabling expert offload")
        target_device = next(iter(devices))
        entries = [
            (f"layer-{layer_index}/expert-{expert_id}", expert)
            for layer_index, block in enumerate(self.blocks)
            for expert_id, expert in enumerate(block.experts.experts)
        ]
        manager = ExpertResidencyManager(
            entries, device=target_device, budget_bytes=max_resident_bytes,
            prefetch_budget_bytes=prefetch_bytes,
            pinned_host_budget_bytes=pinned_host_bytes,
        )
        for layer_index, block in enumerate(self.blocks):
            block.experts.bind_residency_manager(
                manager, prefix=f"layer-{layer_index}",
            )
        self._expert_residency_manager = manager
        return manager.manifest()

    def expert_residency_manifest(self) -> dict[str, Any]:
        if self._expert_residency_manager is None:
            return {
                "enabled": False,
                "device": None,
                "working_set_budget_bytes": 0,
                "prefetch_budget_bytes": 0,
                "gpu_expert_budget_bytes": 0,
                "pinned_host_budget_bytes": 0,
                "pinned_host_bytes": 0,
                "pinned_host_cached_experts": [],
                "budget_bytes": 0,
                "total_expert_weight_bytes": 0,
                "resident_weight_bytes": 0,
                "host_weight_bytes": 0,
                "resident_experts": [],
            }
        return self._expert_residency_manager.manifest()


    @torch.inference_mode()
    def forward_with_cache(
        self, input_ids: Tensor, *, cache_capacity: int | None = None,
        cache_dtype: torch.dtype | None = None,
        last_logits_only: bool = False,
    ) -> dict[str, Any]:
        """Prefill a prompt into fixed-capacity per-layer KV buffers."""
        if self.training:
            raise RuntimeError("call model.eval() before cached inference")
        if type(last_logits_only) is not bool:
            raise TypeError("last_logits_only must be a boolean")
        if input_ids.ndim != 2:
            raise ValueError("input_ids must have shape [batch, sequence]")
        batch, length = input_ids.shape
        if length < 1 or length > self.config.max_seq_len:
            raise ValueError("sequence length is outside the configured limit")
        if input_ids.dtype not in (torch.int32, torch.int64):
            raise TypeError("input_ids must contain integer token IDs")
        if torch.any(input_ids < 0) or torch.any(input_ids >= self.config.vocab_size):
            raise ValueError("input_ids contain an out-of-vocabulary token")
        if cache_capacity is None:
            cache_capacity = self.config.max_seq_len
        if type(cache_capacity) is not int or not length <= cache_capacity <= self.config.max_seq_len:
            raise ValueError("cache_capacity must fit the prompt and model context window")

        positions = torch.arange(length, device=input_ids.device)
        x = self.token_embedding(input_ids) + self.position_embedding(positions)[None, :, :]
        if cache_dtype is None:
            cache_dtype = x.dtype
        if cache_dtype not in (torch.float32, torch.float16, torch.bfloat16, torch.int8):
            raise ValueError("cache_dtype must be float32, float16, bfloat16 or int8")
        caches: list[tuple[Tensor, Tensor]] = []
        cache_scales: list[tuple[Tensor, Tensor]] = []
        for block in self.blocks:
            x, layer_cache, layer_scales = block.forward_with_cache(x, cache_capacity, cache_dtype)
            caches.append(layer_cache)
            if layer_scales is not None:
                cache_scales.append(layer_scales)
        cache = KACFCache(
            key_values=tuple(caches),
            length=length,
            capacity=cache_capacity,
            batch_size=batch,
            device=input_ids.device,
            dtype=x.dtype,
            cache_dtype=cache_dtype,
            model_identity=self._cache_identity,
            key_value_scales=tuple(cache_scales) if cache_scales else None,
        )
        logits_input = x[:, -1:, :] if last_logits_only else x
        return {
            "logits": self.lm_head(self.final_norm(logits_input)),
            "cache": cache,
            # Compatibility alias retained for callers using the old field name.
            "past_key_values": cache,
            "cache_length": length,
            "cache_capacity": cache_capacity,
        }

    @torch.inference_mode()
    def forward_step(
        self, input_ids: Tensor, cache: KACFCache
    ) -> dict[str, Any]:
        """Append one token into the next preallocated cache slot."""
        if self.training:
            raise RuntimeError("call model.eval() before cached inference")
        if input_ids.ndim != 2 or input_ids.shape[1] != 1:
            raise ValueError("cached decoding requires input_ids shaped [batch, 1]")
        if input_ids.dtype not in (torch.int32, torch.int64):
            raise TypeError("input_ids must contain integer token IDs")
        if torch.any(input_ids < 0) or torch.any(input_ids >= self.config.vocab_size):
            raise ValueError("input_ids contain an out-of-vocabulary token")
        if not isinstance(cache, KACFCache):
            raise TypeError("cache must be a KACFCache created by this model")
        if cache.model_identity is not self._cache_identity:
            raise ValueError("cache belongs to a different model instance")
        if cache.batch_size != input_ids.shape[0]:
            raise ValueError("cache batch size does not match the model input")
        if cache.device != input_ids.device:
            raise ValueError("cache and input must be on the same device")
        if cache.dtype != self.token_embedding.weight.dtype:
            raise ValueError("cache dtype does not match model weights")
        if not 1 <= cache.length <= cache.capacity <= self.config.max_seq_len:
            raise ValueError("cache length or capacity is invalid")
        if cache.length >= cache.capacity:
            raise ValueError("preallocated KV cache is full")
        if len(cache.key_values) != self.config.layers:
            raise ValueError("cache must contain one key/value pair per model layer")

        expected = (
            cache.batch_size,
            self.config.heads,
            cache.capacity,
            self.config.width // self.config.heads,
        )
        # Validate every layer before writing any cache slot. A malformed cache
        # therefore fails without partially advancing or modifying earlier layers.
        for keys, values in cache.key_values:
            if tuple(keys.shape) != expected or tuple(values.shape) != expected:
                raise ValueError("preallocated cache tensor shape does not match the model")
            if keys.device != cache.device or values.device != cache.device:
                raise ValueError("preallocated cache tensors are on the wrong device")
            expected_cache_dtype = cache.cache_dtype or cache.dtype
            if keys.dtype != expected_cache_dtype or values.dtype != expected_cache_dtype:
                raise ValueError("preallocated cache tensor dtype does not match the cache format")
        if cache.cache_dtype == torch.int8:
            if cache.key_value_scales is None or len(cache.key_value_scales) != self.config.layers:
                raise ValueError("INT8 KV cache is missing per-layer scales")
            for (key_scale, value_scale), (keys, values) in zip(cache.key_value_scales, cache.key_values):
                expected_scale_shape = (cache.batch_size, self.config.heads, cache.capacity, 1)
                if tuple(key_scale.shape) != expected_scale_shape or tuple(value_scale.shape) != expected_scale_shape:
                    raise ValueError("INT8 KV cache scale shape does not match the model")
                if key_scale.dtype != torch.float32 or value_scale.dtype != torch.float32 or key_scale.device != cache.device or value_scale.device != cache.device:
                    raise ValueError("INT8 KV cache scales have invalid dtype or device")
                active_key_scales = key_scale[:, :, :cache.length, :]
                active_value_scales = value_scale[:, :, :cache.length, :]
                if (
                    not torch.isfinite(active_key_scales).all()
                    or not torch.isfinite(active_value_scales).all()
                    or torch.any(active_key_scales <= 0)
                    or torch.any(active_value_scales <= 0)
                ):
                    raise ValueError("INT8 KV cache contains invalid active scales")

        position = torch.tensor([cache.length], device=input_ids.device)
        x = self.token_embedding(input_ids) + self.position_embedding(position)[None, :, :]
        scales_by_layer = cache.key_value_scales or (None,) * len(cache.key_values)
        for block, layer_cache, layer_scales in zip(self.blocks, cache.key_values, scales_by_layer):
            x, _ = block.forward_step(x, layer_cache, cache.length, layer_scales)

        cache.length += 1
        return {
            "logits": self.lm_head(self.final_norm(x)),
            "cache": cache,
            "past_key_values": cache,
            "cache_length": cache.length,
            "cache_capacity": cache.capacity,
        }

    def forward(
        self, input_ids: Tensor, *, depth: int | None = None,
        token_depths: Tensor | None = None,
        labels: Tensor | None = None,
        depth_targets: Tensor | None = None,
    ) -> dict[str, Any]:
        if input_ids.ndim != 2:
            raise ValueError("input_ids must have shape [batch, sequence]")
        _, length = input_ids.shape
        if length < 1 or length > self.config.max_seq_len:
            raise ValueError("sequence length is outside the configured limit")
        if input_ids.dtype not in (torch.int32, torch.int64):
            raise TypeError("input_ids must contain integer token IDs")
        if torch.any(input_ids < 0) or torch.any(input_ids >= self.config.vocab_size):
            raise ValueError("input_ids contain an out-of-vocabulary token")

        if depth is not None and token_depths is not None:
            raise ValueError("provide either depth or token_depths, not both")
        active_depth = self.config.layers if depth is None and token_depths is None else depth
        if token_depths is not None:
            if token_depths.shape != input_ids.shape:
                raise ValueError("token_depths must have the same shape as input_ids")
            if token_depths.dtype not in (torch.int32, torch.int64):
                raise TypeError("token_depths must contain integer depths")
            if torch.any(token_depths < 1) or torch.any(token_depths > self.config.layers):
                raise ValueError("token_depths must be between 1 and configured layers")
            token_depths = token_depths.to(device=input_ids.device)
        elif not isinstance(active_depth, int) or not 1 <= active_depth <= self.config.layers:
            raise ValueError("depth must be between 1 and configured layers")

        if depth_targets is not None:
            if token_depths is not None or (depth is not None and depth != self.config.layers):
                raise ValueError("depth_targets training requires full-depth execution")
            if depth_targets.shape != input_ids.shape:
                raise ValueError("depth_targets must have the same shape as input_ids")
            if depth_targets.dtype not in (torch.int32, torch.int64):
                raise TypeError("depth_targets must contain integer depths")
            if torch.any(depth_targets < 1) or torch.any(depth_targets > self.config.layers):
                raise ValueError("depth_targets must be between 1 and configured layers")
            depth_targets = depth_targets.to(device=input_ids.device)

        positions = torch.arange(length, device=input_ids.device)
        x = self.token_embedding(input_ids) + self.position_embedding(positions)[None, :, :]
        routing_logits, expert_counts, balance_losses, halting_logits = [], [], [], []
        executed_depth = self.config.layers if token_depths is not None else active_depth
        for layer_index, block in enumerate(self.blocks[:executed_depth], start=1):
            active_mask = None if token_depths is None else token_depths >= layer_index
            x, route_logits, counts, balance_loss = block(x, active_mask)
            if layer_index < self.config.layers:
                halting_logits.append(self.halting_heads[layer_index - 1](x).squeeze(-1))
            routing_logits.append(route_logits)
            expert_counts.append(counts)
            balance_losses.append(balance_loss)
        router_aux_loss = torch.stack(balance_losses).mean()
        router_z_loss = self._router_z_loss(routing_logits, x)
        halting_logits_tensor = (
            torch.stack(halting_logits, dim=-1)
            if halting_logits else x.new_empty((*input_ids.shape, 0))
        )
        halting_loss = None
        if depth_targets is not None:
            # At layer d, continue iff the target requires a deeper layer.
            # The final layer is always a stop; its target is therefore zero.
            layer_numbers = torch.arange(1, self.config.layers, device=input_ids.device)
            continue_targets = (depth_targets.unsqueeze(-1) > layer_numbers).to(
                dtype=halting_logits_tensor.dtype
            )
            halting_loss = (
                F.binary_cross_entropy_with_logits(halting_logits_tensor, continue_targets)
                if halting_logits_tensor.shape[-1] > 0 else halting_logits_tensor.sum()
            )

        router_z_loss = self._router_z_loss(routing_logits, x)
        logits = self.lm_head(self.final_norm(x))
        router_z_loss = self._router_z_loss(routing_logits, x)
        loss = None
        if labels is not None:
            if labels.shape != input_ids.shape:
                raise ValueError("labels must have the same shape as input_ids")
            loss = F.cross_entropy(
                logits[:, :-1, :].contiguous().view(-1, logits.size(-1)),
                labels[:, 1:].contiguous().view(-1),
                ignore_index=-100,
            ) if length > 1 else logits.sum() * 0.0

        return {
            "logits": logits, "loss": loss, "depth": active_depth,
            "token_depths": token_depths,
            "routing_logits": routing_logits, "expert_counts": expert_counts,
            "router_aux_loss": router_aux_loss,
            "router_z_loss": router_z_loss,
            "halting_logits": halting_logits_tensor,
            "halting_loss": halting_loss,
        }

    @torch.inference_mode()
    def forward_adaptive(
        self,
        input_ids: Tensor,
        *,
        risk: Tensor,
        calibration: dict[str, Any] | None,
        model_fingerprint: str | None = None,
        labels: Tensor | None = None,
        min_depth: int = 1,
        high_risk_threshold: float = 0.30,
    ) -> dict[str, Any]:
        """Run layer-by-layer token halting using a verified calibration artifact.

        The caller must put the model in eval mode. Invalid or unavailable calibration
        fails closed to ordinary full-depth
        inference. Risk is an external [0, 1] signal; high-risk tokens cannot
        halt early. Halted token states remain causal context for later tokens.
        """
        if self.training:
            raise RuntimeError("call model.eval() before adaptive inference")
        if input_ids.ndim != 2:
            raise ValueError("input_ids must have shape [batch, sequence]")
        batch, length = input_ids.shape
        if length < 1 or length > self.config.max_seq_len:
            raise ValueError("sequence length is outside the configured limit")
        if input_ids.dtype not in (torch.int32, torch.int64):
            raise TypeError("input_ids must contain integer token IDs")
        if torch.any(input_ids < 0) or torch.any(input_ids >= self.config.vocab_size):
            raise ValueError("input_ids contain an out-of-vocabulary token")
        if risk.shape != input_ids.shape:
            raise ValueError("risk must have the same shape as input_ids")
        if not risk.is_floating_point() or not torch.isfinite(risk).all():
            raise ValueError("risk must be finite floating-point values")
        if torch.any(risk < 0) or torch.any(risk > 1):
            raise ValueError("risk must be in [0, 1]")
        if not 1 <= min_depth <= self.config.layers:
            raise ValueError("min_depth must be between 1 and configured layers")
        if not 0.0 <= high_risk_threshold <= 1.0:
            raise ValueError("high_risk_threshold must be in [0, 1]")

        calibration_ready = (
            isinstance(calibration, dict)
            and calibration.get("format") == "kiln-kacf-controller-calibration-v1"
            and calibration.get("ready_for_inference") is True
            and isinstance(model_fingerprint, str)
            and calibration.get("checkpoint_sha256") == model_fingerprint
        )
        temperatures: Tensor | None = None
        threshold = 0.5
        if calibration_ready:
            raw_temperatures = calibration.get("temperatures")
            threshold = calibration.get("continue_threshold")
            if (
                not isinstance(raw_temperatures, list)
                or len(raw_temperatures) != max(self.config.layers - 1, 0)
                or not isinstance(threshold, (int, float))
                or not 0.0 <= float(threshold) <= 1.0
                or not isinstance(calibration.get("high_risk_threshold"), (int, float))
                or not 0.0 <= float(calibration.get("high_risk_threshold")) <= 1.0
                or not isinstance(calibration.get("sample_count"), int)
                or calibration.get("sample_count", 0) < 1
                or any(
                    not isinstance(value, (int, float))
                    or not 0.05 <= float(value) <= 20.0
                    for value in raw_temperatures
                )
            ):
                calibration_ready = False
            else:
                temperatures = torch.tensor(
                    raw_temperatures, dtype=torch.float32, device=input_ids.device
                )
                threshold = float(threshold)
                high_risk_threshold = float(calibration["high_risk_threshold"])

        # An untrusted, stale, absent, or undersized calibration artifact must
        # never activate speculative early exit.
        if not calibration_ready or self.config.layers == 1:
            result = self.forward(input_ids, labels=labels)
            result["token_depths"] = torch.full_like(input_ids, self.config.layers)
            result["calibration_used"] = False
            result["adaptive_fallback"] = True
            return result

        positions = torch.arange(length, device=input_ids.device)
        x = self.token_embedding(input_ids) + self.position_embedding(positions)[None, :, :]
        active = torch.ones((batch, length), dtype=torch.bool, device=input_ids.device)
        token_depths = torch.zeros((batch, length), dtype=torch.long, device=input_ids.device)
        routing_logits, expert_counts, balance_losses = [], [], []
        controller_scores, controller_masks = [], []

        for layer_index, block in enumerate(self.blocks, start=1):
            x, route_logits, counts, balance_loss = block(x, active)
            routing_logits.append(route_logits)
            expert_counts.append(counts)
            balance_losses.append(balance_loss)

            if layer_index < self.config.layers:
                flat = x.reshape(batch * length, -1)
                active_rows = torch.where(active.reshape(-1))[0]
                scores = x.new_zeros((batch * length,))
                if active_rows.numel() > 0:
                    active_scores = self.halting_heads[layer_index - 1](
                        flat.index_select(0, active_rows)
                    ).squeeze(-1)
                    scores = scores.index_copy(0, active_rows, active_scores)
                scores = scores.view(batch, length)
                controller_scores.append(scores)
                controller_masks.append(active.clone())

                if layer_index >= min_depth:
                    probabilities = torch.sigmoid(
                        scores.float() / temperatures[layer_index - 1]
                    )
                    can_stop = (
                        (probabilities <= threshold)
                        & (risk.to(device=input_ids.device) <= high_risk_threshold)
                    )
                    next_active = active & ~can_stop
                else:
                    next_active = active

                newly_halted = active & ~next_active
                token_depths = torch.where(
                    newly_halted,
                    torch.full_like(token_depths, layer_index),
                    token_depths,
                )
                active = next_active
                if not bool(active.any()):
                    break
            else:
                token_depths = torch.where(
                    active,
                    torch.full_like(token_depths, self.config.layers),
                    token_depths,
                )

        # Pad diagnostics for layers skipped after every token halted.
        missing = max(self.config.layers - 1 - len(controller_scores), 0)
        for _ in range(missing):
            controller_scores.append(x.new_zeros((batch, length)))
            controller_masks.append(torch.zeros_like(active))

        router_z_loss = self._router_z_loss(routing_logits, x)
        logits = self.lm_head(self.final_norm(x))
        loss = None
        if labels is not None:
            if labels.shape != input_ids.shape:
                raise ValueError("labels must have the same shape as input_ids")
            loss = F.cross_entropy(
                logits[:, :-1, :].contiguous().view(-1, logits.size(-1)),
                labels[:, 1:].contiguous().view(-1),
                ignore_index=-100,
            ) if length > 1 else logits.sum() * 0.0

        return {
            "logits": logits,
            "loss": loss,
            "depth": None,
            "token_depths": token_depths,
            "routing_logits": routing_logits,
            "expert_counts": expert_counts,
            "router_aux_loss": torch.stack(balance_losses).mean(),
            "router_z_loss": router_z_loss,
            "halting_logits": torch.stack(controller_scores, dim=-1),
            "halting_evaluated_mask": torch.stack(controller_masks, dim=-1),
            "calibration_used": True,
            "adaptive_fallback": False,
        }

