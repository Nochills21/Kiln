"""Kiln's original decoder-only Transformer, initialized from random weights.

Architecture:
- RMSNorm pre-normalization
- Rotary positional embeddings
- Grouped-query causal attention using PyTorch SDPA
- SwiGLU feed-forward blocks
- Tied token/output embeddings by default

No Hugging Face model, checkpoint, adapter, or external model weights are loaded.
"""

from __future__ import annotations

import math
from typing import Optional

import torch
from torch import nn
from torch.nn import functional as F
from torch.utils.checkpoint import checkpoint

from .config import ModelConfig


class RMSNorm(nn.Module):
    def __init__(self, width: int, eps: float = 1e-5) -> None:
        super().__init__()
        self.weight = nn.Parameter(torch.ones(width))
        self.eps = eps

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        variance = x.float().pow(2).mean(dim=-1, keepdim=True)
        normalized = x * torch.rsqrt(variance + self.eps).to(dtype=x.dtype)
        return normalized * self.weight.to(dtype=x.dtype)


def apply_rotary(
    x: torch.Tensor,
    cos: torch.Tensor,
    sin: torch.Tensor,
) -> torch.Tensor:
    """Apply split-half RoPE to [batch, heads, sequence, head_dim]."""
    first, second = x.chunk(2, dim=-1)
    rotated = torch.cat(
        (
            first * cos - second * sin,
            second * cos + first * sin,
        ),
        dim=-1,
    )
    return rotated


class RotaryEmbedding(nn.Module):
    def __init__(self, head_dim: int, theta: float) -> None:
        super().__init__()
        self.head_dim = head_dim
        self.theta = theta
        self.register_buffer(
            "inverse_frequency",
            torch.empty(head_dim // 2, dtype=torch.float32),
            persistent=False,
        )
        self.reset_parameters()

    def reset_parameters(self) -> None:
        """Recreate RoPE frequencies after normal or meta-device allocation."""
        device = self.inverse_frequency.device
        frequencies = torch.arange(
            0, self.head_dim, 2, dtype=torch.float32, device=device
        )
        self.inverse_frequency.copy_(
            1.0 / (self.theta ** (frequencies / self.head_dim))
        )

    def forward(
        self,
        sequence_length: int,
        *,
        device: torch.device,
        dtype: torch.dtype,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        positions = torch.arange(sequence_length, device=device, dtype=torch.float32)
        frequencies = torch.outer(positions, self.inverse_frequency.to(device=device))
        cos = frequencies.cos().to(dtype=dtype)[None, None, :, :]
        sin = frequencies.sin().to(dtype=dtype)[None, None, :, :]
        return cos, sin


class GroupedQueryAttention(nn.Module):
    def __init__(self, config: ModelConfig) -> None:
        super().__init__()
        self.n_head = config.n_head
        self.n_kv_head = config.n_kv_head
        self.head_dim = config.head_dim
        self.dropout = config.dropout

        query_width = config.n_head * config.head_dim
        kv_width = config.n_kv_head * config.head_dim

        self.q_proj = nn.Linear(config.n_embd, query_width, bias=False)
        self.k_proj = nn.Linear(config.n_embd, kv_width, bias=False)
        self.v_proj = nn.Linear(config.n_embd, kv_width, bias=False)
        self.o_proj = nn.Linear(query_width, config.n_embd, bias=False)
        self.resid_dropout = nn.Dropout(config.dropout)
        self.rope = RotaryEmbedding(config.head_dim, config.rope_theta)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        batch, sequence, _ = x.shape

        q = self.q_proj(x).view(
            batch, sequence, self.n_head, self.head_dim
        ).transpose(1, 2)
        k = self.k_proj(x).view(
            batch, sequence, self.n_kv_head, self.head_dim
        ).transpose(1, 2)
        v = self.v_proj(x).view(
            batch, sequence, self.n_kv_head, self.head_dim
        ).transpose(1, 2)

        cos, sin = self.rope(sequence, device=x.device, dtype=q.dtype)
        q = apply_rotary(q, cos, sin)
        k = apply_rotary(k, cos, sin)

        # PyTorch SDPA dispatches to an available fused kernel (FlashAttention,
        # memory-efficient attention, or its math fallback). GQA avoids
        # materializing repeated KV heads on supported backends.
        dropout_p = self.dropout if self.training else 0.0
        try:
            attended = F.scaled_dot_product_attention(
                q,
                k,
                v,
                is_causal=True,
                dropout_p=dropout_p,
                enable_gqa=self.n_head != self.n_kv_head,
            )
        except TypeError:
            # Compatibility with older PyTorch builds lacking enable_gqa.
            repeat = self.n_head // self.n_kv_head
            attended = F.scaled_dot_product_attention(
                q,
                k.repeat_interleave(repeat, dim=1),
                v.repeat_interleave(repeat, dim=1),
                is_causal=True,
                dropout_p=dropout_p,
            )

        attended = attended.transpose(1, 2).contiguous().view(
            batch, sequence, self.n_head * self.head_dim
        )
        return self.resid_dropout(self.o_proj(attended))


class SwiGLU(nn.Module):
    def __init__(self, config: ModelConfig) -> None:
        super().__init__()
        self.gate_proj = nn.Linear(config.n_embd, config.intermediate_size, bias=False)
        self.up_proj = nn.Linear(config.n_embd, config.intermediate_size, bias=False)
        self.down_proj = nn.Linear(config.intermediate_size, config.n_embd, bias=False)
        self.dropout = nn.Dropout(config.dropout)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        gated = F.silu(self.gate_proj(x)) * self.up_proj(x)
        return self.dropout(self.down_proj(gated))


class DecoderBlock(nn.Module):
    def __init__(self, config: ModelConfig) -> None:
        super().__init__()
        self.attention_norm = RMSNorm(config.n_embd, config.norm_eps)
        self.attention = GroupedQueryAttention(config)
        self.mlp_norm = RMSNorm(config.n_embd, config.norm_eps)
        self.mlp = SwiGLU(config)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = x + self.attention(self.attention_norm(x))
        x = x + self.mlp(self.mlp_norm(x))
        return x


class KilnLanguageModel(nn.Module):
    """Autoregressive language model with no pretrained parameter source."""

    def __init__(self, config: ModelConfig) -> None:
        super().__init__()
        self.config = config
        self.token_embedding = nn.Embedding(config.vocab_size, config.n_embd)
        self.embedding_dropout = nn.Dropout(config.dropout)
        self.blocks = nn.ModuleList(
            [DecoderBlock(config) for _ in range(config.n_layer)]
        )
        self.final_norm = RMSNorm(config.n_embd, config.norm_eps)
        self.gradient_checkpointing = False

        if config.tie_embeddings:
            self.lm_head: Optional[nn.Linear] = None
        else:
            self.lm_head = nn.Linear(config.n_embd, config.vocab_size, bias=False)

        self.reset_parameters()

    def _initialize_weights(self, module: nn.Module) -> None:
        if isinstance(module, RMSNorm):
            nn.init.ones_(module.weight)
        elif isinstance(module, (nn.Linear, nn.Embedding)):
            nn.init.normal_(module.weight, mean=0.0, std=self.config.init_std)
            if isinstance(module, nn.Linear) and module.bias is not None:
                nn.init.zeros_(module.bias)

    def reset_parameters(self) -> None:
        """Initialize all weights after construction, including meta allocation.

        PyTorch FSDP2 can build the model on the meta device, shard it, and
        allocate only local parameter shards before calling this method.
        """
        self.apply(self._initialize_weights)
        for module in self.modules():
            if isinstance(module, RotaryEmbedding):
                module.reset_parameters()

        # Scale residual output projections to stabilize deep scratch training.
        residual_std = self.config.init_std / math.sqrt(2 * self.config.n_layer)
        for block in self.blocks:
            nn.init.normal_(
                block.attention.o_proj.weight,
                mean=0.0,
                std=residual_std,
            )
            nn.init.normal_(
                block.mlp.down_proj.weight,
                mean=0.0,
                std=residual_std,
            )

    def enable_gradient_checkpointing(self, enabled: bool = True) -> None:
        self.gradient_checkpointing = enabled

    def parameter_count(self, *, trainable_only: bool = True) -> int:
        return sum(
            parameter.numel()
            for parameter in self.parameters()
            if not trainable_only or parameter.requires_grad
        )

    def forward(
        self,
        input_ids: torch.Tensor,
        targets: torch.Tensor | None = None,
    ) -> tuple[torch.Tensor, torch.Tensor | None]:
        if input_ids.ndim != 2:
            raise ValueError("input_ids must have shape [batch, sequence]")
        if input_ids.size(1) > self.config.block_size:
            raise ValueError(
                f"sequence length {input_ids.size(1)} exceeds block_size {self.config.block_size}"
            )
        # Token-id bounds are validated during dataset encoding. Avoid per-step
        # device synchronization here: it would serialize GPU training.
        if targets is not None and targets.shape != input_ids.shape:
            raise ValueError("targets must have the same shape as input_ids")
        if targets is not None and input_ids.size(1) < 2:
            raise ValueError("at least two tokens are required to calculate next-token loss")

        x = self.embedding_dropout(self.token_embedding(input_ids))
        for block in self.blocks:
            if self.gradient_checkpointing and self.training:
                x = checkpoint(block, x, use_reentrant=False)
            else:
                x = block(x)

        x = self.final_norm(x)
        if self.config.tie_embeddings:
            logits = F.linear(x, self.token_embedding.weight)
        else:
            assert self.lm_head is not None
            logits = self.lm_head(x)

        loss = None
        if targets is not None:
            loss = F.cross_entropy(
                logits[:, :-1, :].contiguous().view(-1, self.config.vocab_size),
                targets[:, 1:].contiguous().view(-1),
            )
        return logits, loss
