"""Kiln's first-party decoder-only transformer.

Kiln-owned efficiency features:
- Adaptive depth: a learned per-layer exit gate halts a token's FFN work once
  confidence reaches the exit threshold; attention stays causal over all token
  states and skipped tokens keep their hidden state.
- Specialist routing: mixture-of-experts FFN with a shared expert and top-k
  routed specialists, plus a load-balancing auxiliary loss.
- Native KV-cache generation that skips deeper-layer compute for halted tokens.

The architecture is configuration driven: the same code runs a CPU-trainable
`tiny` model and documents a ~6B-parameter `kiln-6b` configuration.
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass, fields

import torch
import torch.nn as nn
import torch.nn.functional as F


@dataclass
class KilnConfig:
    vocab_size: int = 512
    dim: int = 96
    n_layers: int = 4
    n_heads: int = 4
    ffn_dim: int = 192
    max_seq_len: int = 128
    rope_theta: float = 10000.0
    n_experts: int = 4
    n_experts_active: int = 2
    moe_start_layer: int = 2
    adaptive: bool = True
    exit_threshold: float = 0.85
    min_layers: int = 2
    dropout: float = 0.0
    tie_embeddings: bool = True
    aux_weight: float = 0.01
    gate_weight: float = 0.05

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict) -> "KilnConfig":
        known = {f.name for f in fields(cls)}
        return cls(**{k: v for k, v in data.items() if k in known})


MAX_CONFIG = {
    "vocab_size": 1_000_000,
    "dim": 65_536,
    "n_layers": 512,
    "n_heads": 1024,
    "ffn_dim": 1_000_000,
    "max_seq_len": 1_000_000,
    "n_experts": 1024,
    "n_experts_active": 1024,
}


def validate_config(cfg: KilnConfig) -> None:
    """Reject configs that would allocate unreasonable memory."""
    for name, limit in MAX_CONFIG.items():
        value = getattr(cfg, name)
        if not isinstance(value, int) or isinstance(value, bool):
            raise ValueError(f"invalid config {name}={value!r}")
        if value < 1 or value > limit:
            raise ValueError(f"invalid config {name}={value!r}")
    if cfg.dim % cfg.n_heads != 0:
        raise ValueError("dim must be divisible by n_heads")
    if not (1 <= cfg.min_layers <= cfg.n_layers):
        raise ValueError("min_layers must be between 1 and n_layers")
    if cfg.exit_threshold < 0:
        raise ValueError("exit_threshold must be >= 0")


def preset(name: str) -> KilnConfig:
    """Named configurations. `tiny` runs on CPU; `kiln-6b` is the production target."""
    if name == "tiny":
        return KilnConfig(
            vocab_size=512, dim=96, n_layers=4, n_heads=4, ffn_dim=192,
            max_seq_len=128, n_experts=4, n_experts_active=2,
            moe_start_layer=2, adaptive=True, exit_threshold=0.85, min_layers=2,
        )
    if name == "small":
        return KilnConfig(
            vocab_size=32000, dim=512, n_layers=12, n_heads=8, ffn_dim=1376,
            max_seq_len=4096, n_experts=8, n_experts_active=2,
            moe_start_layer=2, adaptive=True, exit_threshold=0.85, min_layers=4,
        )
    if name == "kiln-6b":
        return KilnConfig(
            vocab_size=32768, dim=2304, n_layers=26, n_heads=18, ffn_dim=6144,
            max_seq_len=8192, n_experts=4, n_experts_active=2,
            moe_start_layer=1, adaptive=True, exit_threshold=0.85, min_layers=8,
            tie_embeddings=False,
        )
    raise ValueError(f"unknown Kiln preset: {name}")


def _layer_ffn_params(cfg: KilnConfig, layer_idx: int) -> int:
    if layer_idx >= cfg.moe_start_layer and cfg.n_experts > 1:
        return (
            3 * cfg.dim * cfg.ffn_dim * (1 + cfg.n_experts)
            + cfg.dim * cfg.n_experts  # router
        )
    return 3 * cfg.dim * cfg.ffn_dim


def estimate_parameters(cfg: KilnConfig) -> int:
    """Exact parameter count for the module layout below."""
    total = cfg.vocab_size * cfg.dim  # token embedding
    if not cfg.tie_embeddings:
        total += cfg.vocab_size * cfg.dim  # lm_head
    total += cfg.dim  # final RMSNorm
    for i in range(cfg.n_layers):
        total += 2 * cfg.dim  # two RMSNorm weights
        total += 4 * cfg.dim * cfg.dim  # qkv (3) + out projection (1)
        total += _layer_ffn_params(cfg, i)
        total += cfg.dim + 1  # exit gate
    return total


def estimate_active_parameters(cfg: KilnConfig) -> int:
    """Parameters touched per token when every layer runs (top-k MoE + shared)."""
    total = cfg.vocab_size * cfg.dim
    if not cfg.tie_embeddings:
        total += cfg.vocab_size * cfg.dim
    total += cfg.dim
    for i in range(cfg.n_layers):
        total += 2 * cfg.dim
        total += 4 * cfg.dim * cfg.dim
        total += cfg.dim + 1
        if i >= cfg.moe_start_layer and cfg.n_experts > 1:
            total += (
                3 * cfg.dim * cfg.ffn_dim * (1 + cfg.n_experts_active)
                + cfg.dim * cfg.n_experts
            )
        else:
            total += 3 * cfg.dim * cfg.ffn_dim
    return total


class RMSNorm(nn.Module):
    def __init__(self, dim: int, eps: float = 1e-6):
        super().__init__()
        self.weight = nn.Parameter(torch.ones(dim))
        self.eps = eps

    def forward(self, x):
        return x * torch.rsqrt(x.pow(2).mean(-1, keepdim=True) + self.eps) * self.weight


def _apply_rope(x, cos, sin):
    half = x.shape[-1] // 2
    x1, x2 = x[..., :half], x[..., half:]
    out1 = x1 * cos - x2 * sin
    out2 = x1 * sin + x2 * cos
    return torch.cat([out1, out2], dim=-1)


class SwiGLU(nn.Module):
    def __init__(self, dim: int, ffn_dim: int):
        super().__init__()
        self.w_gate = nn.Linear(dim, ffn_dim, bias=False)
        self.w_up = nn.Linear(dim, ffn_dim, bias=False)
        self.w_down = nn.Linear(ffn_dim, dim, bias=False)

    def forward(self, x):
        return self.w_down(F.silu(self.w_gate(x)) * self.w_up(x))


class MoEFFN(nn.Module):
    """Shared expert plus top-k routed specialists."""

    def __init__(self, cfg: KilnConfig):
        super().__init__()
        self.n_experts = cfg.n_experts
        self.top_k = max(1, min(cfg.n_experts_active, cfg.n_experts))
        self.router = nn.Linear(cfg.dim, cfg.n_experts, bias=False)
        self.shared = SwiGLU(cfg.dim, cfg.ffn_dim)
        self.experts = nn.ModuleList(
            [SwiGLU(cfg.dim, cfg.ffn_dim) for _ in range(cfg.n_experts)]
        )

    def forward(self, x):
        # x: (N, D)
        n = x.shape[0]
        shared_out = self.shared(x)
        router_logits = self.router(x)
        probs = F.softmax(router_logits, dim=-1)
        top_probs, top_idx = torch.topk(probs, self.top_k, dim=-1)
        top_probs = top_probs / top_probs.sum(dim=-1, keepdim=True).clamp_min(1e-9)

        routed = torch.zeros_like(x)
        for e in range(self.n_experts):
            mask = top_idx == e  # (N, top_k)
            if not bool(mask.any()):
                continue
            weight = (top_probs * mask).sum(dim=-1, keepdim=True)  # (N, 1)
            tok_idx = mask.any(dim=-1).nonzero(as_tuple=False).squeeze(-1)
            exp_out = self.experts[e](x[tok_idx])
            routed = routed.index_add(0, tok_idx, exp_out * weight[tok_idx])

        counts = torch.zeros(self.n_experts, device=x.device, dtype=x.dtype)
        counts += torch.bincount(
            top_idx.reshape(-1), minlength=self.n_experts
        ).to(x.dtype)
        frac = counts / float(max(1, n * self.top_k))
        mean_probs = probs.mean(dim=0)
        aux = self.n_experts * (frac * mean_probs).sum()
        return shared_out + routed, aux


class CausalSelfAttention(nn.Module):
    def __init__(self, cfg: KilnConfig):
        super().__init__()
        if cfg.dim % cfg.n_heads != 0:
            raise ValueError("dim must be divisible by n_heads")
        self.n_heads = cfg.n_heads
        self.head_dim = cfg.dim // cfg.n_heads
        self.qkv = nn.Linear(cfg.dim, 3 * cfg.dim, bias=False)
        self.proj = nn.Linear(cfg.dim, cfg.dim, bias=False)
        self.dropout = cfg.dropout

    def _qkv(self, x, cos, sin):
        B, T, D = x.shape
        qkv = self.qkv(x)
        q, k, v = qkv.split(D, dim=-1)
        q = q.view(B, T, self.n_heads, self.head_dim).transpose(1, 2)
        k = k.view(B, T, self.n_heads, self.head_dim).transpose(1, 2)
        v = v.view(B, T, self.n_heads, self.head_dim).transpose(1, 2)
        q = _apply_rope(q, cos, sin)
        k = _apply_rope(k, cos, sin)
        return q, k, v

    def forward(self, x, cos, sin, past_k=None, past_v=None):
        """Full-sequence causal attention with optional KV cache."""
        B, T, D = x.shape
        q, k, v = self._qkv(x, cos, sin)
        if past_k is not None:
            k = torch.cat([past_k, k], dim=2)
            v = torch.cat([past_v, v], dim=2)
        K = k.shape[2]
        scores = (q @ k.transpose(-2, -1)) / math.sqrt(self.head_dim)
        qpos = torch.arange(T, device=x.device) + (K - T)
        kpos = torch.arange(K, device=x.device)
        causal = kpos.unsqueeze(0) <= qpos.unsqueeze(1)
        scores = scores.masked_fill(~causal[None, None, :, :], float("-inf"))
        attn = F.softmax(scores, dim=-1)
        if self.dropout > 0 and self.training:
            attn = F.dropout(attn, p=self.dropout)
        out = (attn @ v).transpose(1, 2).contiguous().view(B, T, D)
        return self.proj(out), k, v

    def kv_only(self, x, cos, sin):
        """Project k and v without attention (used for halted tokens in a cache)."""
        _, k, v = self._qkv(x, cos, sin)
        return k, v


class KilnBlock(nn.Module):
    def __init__(self, cfg: KilnConfig, layer_idx: int):
        super().__init__()
        self.layer_idx = layer_idx
        self.norm1 = RMSNorm(cfg.dim)
        self.attn = CausalSelfAttention(cfg)
        self.norm2 = RMSNorm(cfg.dim)
        self.uses_moe = layer_idx >= cfg.moe_start_layer and cfg.n_experts > 1
        self.ffn = MoEFFN(cfg) if self.uses_moe else SwiGLU(cfg.dim, cfg.ffn_dim)
        self.exit_gate = nn.Linear(cfg.dim, 1, bias=True)
        nn.init.constant_(self.exit_gate.bias, -1.5)

    def ffn_forward(self, x):
        if self.uses_moe:
            return self.ffn(x)
        return self.ffn(x), x.new_zeros(())

    def forward(self, x, cos, sin, past_k=None, past_v=None):
        a, k, v = self.attn(self.norm1(x), cos, sin, past_k, past_v)
        h = x + a
        f, aux = self.ffn_forward(self.norm2(h))
        h = h + f
        gate = torch.sigmoid(self.exit_gate(h)).squeeze(-1)
        return h, gate, aux, k, v

    def step(self, h, cos, sin, past_k, past_v, active):
        """One decode step. `active` is a (B,) bool mask of tokens still computing."""
        B = h.shape[0]
        if not bool(active.any()):
            k, v = self.attn.kv_only(self.norm1(h), cos, sin)
            k = k if past_k is None else torch.cat([past_k, k], dim=2)
            v = v if past_v is None else torch.cat([past_v, v], dim=2)
            return h, None, h.new_zeros(()), k, v

        # k/v for every row is needed in the cache so later tokens can attend.
        k_all, v_all = self.attn.kv_only(self.norm1(h), cos, sin)
        k_cat = k_all if past_k is None else torch.cat([past_k, k_all], dim=2)
        v_cat = v_all if past_v is None else torch.cat([past_v, v_all], dim=2)

        if bool(active.all()):
            idx = torch.arange(B, device=h.device)
        else:
            idx = active.nonzero(as_tuple=False).squeeze(-1)
        x_act = h[idx]
        q, _, _ = self.attn._qkv(self.norm1(x_act), cos, sin)
        k_ctx = k_cat[idx]
        v_ctx = v_cat[idx]
        scores = (q @ k_ctx.transpose(-2, -1)) / math.sqrt(self.attn.head_dim)
        attn = F.softmax(scores, dim=-1)
        a = (attn @ v_ctx).transpose(1, 2).contiguous().view(idx.numel(), 1, -1)
        a = self.attn.proj(a)
        h2 = x_act + a
        f, aux = self.ffn_forward(self.norm2(h2).reshape(-1, h2.shape[-1]))
        h2 = h2 + f.reshape_as(h2)
        gate_act = torch.sigmoid(self.exit_gate(h2)).reshape(-1)
        h_out = h.index_put((idx,), h2)
        gate_full = torch.zeros(B, device=h.device, dtype=h.dtype)
        gate_full = gate_full.index_put((idx,), gate_act)
        return h_out, gate_full, aux, k_cat, v_cat


class KilnModel(nn.Module):
    def __init__(self, cfg: KilnConfig):
        super().__init__()
        validate_config(cfg)
        self.cfg = cfg
        self.tok_emb = nn.Embedding(cfg.vocab_size, cfg.dim)
        self.blocks = nn.ModuleList(
            [KilnBlock(cfg, i) for i in range(cfg.n_layers)]
        )
        self.norm_f = RMSNorm(cfg.dim)
        self.lm_head = nn.Linear(cfg.dim, cfg.vocab_size, bias=False)
        if cfg.tie_embeddings:
            self.lm_head.weight = self.tok_emb.weight

        head_dim = cfg.dim // cfg.n_heads
        inv = 1.0 / (
            cfg.rope_theta ** (torch.arange(0, head_dim, 2).float() / head_dim)
        )
        freqs = torch.outer(torch.arange(cfg.max_seq_len).float(), inv)
        self.register_buffer("rope_cos", torch.cos(freqs), persistent=False)
        self.register_buffer("rope_sin", torch.sin(freqs), persistent=False)
        self.apply(self._init_weights)

    @staticmethod
    def _init_weights(module):
        if isinstance(module, nn.Linear):
            nn.init.normal_(module.weight, mean=0.0, std=0.02)
            if module.bias is not None:
                nn.init.zeros_(module.bias)
        elif isinstance(module, nn.Embedding):
            nn.init.normal_(module.weight, mean=0.0, std=0.02)

    # ------------------------------------------------------------------ counts
    def num_parameters(self) -> int:
        return sum(p.numel() for p in self.parameters())

    def summary(self) -> dict:
        return {
            "config": self.cfg.to_dict(),
            "parameters": self.num_parameters(),
            "estimated_parameters": estimate_parameters(self.cfg),
            "active_parameters_per_token": estimate_active_parameters(self.cfg),
        }

    # ----------------------------------------------------------------- forward
    def forward(self, input_ids, targets=None, use_adaptive=None,
                return_stats=False):
        """Return (logits, loss_or_None, stats)."""
        cfg = self.cfg
        B, T = input_ids.shape
        if T > cfg.max_seq_len:
            raise ValueError(
                f"sequence length {T} exceeds max_seq_len {cfg.max_seq_len}"
            )
        adaptive = cfg.adaptive if use_adaptive is None else use_adaptive
        device = input_ids.device
        h = self.tok_emb(input_ids)
        cos = self.rope_cos[:T]
        sin = self.rope_sin[:T]

        active = torch.ones(B, T, dtype=torch.bool, device=device)
        cum = torch.zeros(B, T, device=device)
        layers_used = torch.zeros(B, T, device=device)
        aux_total = h.new_zeros(())
        gate_bce = h.new_zeros(())
        gate_terms = 0

        for i, block in enumerate(self.blocks):
            # Attention over every position keeps the causal context intact.
            a, _, _ = block.attn(block.norm1(h), cos, sin)
            h = h + a
            flat = h.reshape(B * T, -1)
            active_flat = active.reshape(-1)
            act_idx = active_flat.nonzero(as_tuple=False).squeeze(-1)
            if act_idx.numel() == 0:
                break
            f, aux = block.ffn_forward(block.norm2(flat[act_idx]))
            x_after = flat[act_idx] + f
            flat = flat.index_put((act_idx,), x_after)
            h = flat.view(B, T, -1)
            aux_total = aux_total + aux
            layers_used_flat = layers_used.reshape(-1)
            layers_used_flat[act_idx] += 1

            if i >= cfg.min_layers - 1:
                gate = torch.sigmoid(block.exit_gate(x_after)).squeeze(-1)
                if targets is not None and cfg.gate_weight > 0 and i < cfg.n_layers - 1:
                    with torch.no_grad():
                        probe = self.lm_head(self.norm_f(x_after))
                        tgt = targets.reshape(-1)[act_idx]
                        correct = (probe.argmax(dim=-1) == tgt).float()
                    gate_bce = gate_bce + F.binary_cross_entropy(
                        gate.clamp(1e-4, 1 - 1e-4), correct
                    )
                    gate_terms += 1
                if adaptive and i < cfg.n_layers - 1:
                    cum_flat = cum.reshape(-1)
                    new_cum = cum_flat[act_idx] + gate.detach()
                    cum_flat[act_idx] = new_cum
                    active_flat[act_idx] = new_cum < cfg.exit_threshold

        h = self.norm_f(h)
        logits = self.lm_head(h)

        loss = None
        if targets is not None:
            loss = F.cross_entropy(
                logits.reshape(-1, cfg.vocab_size), targets.reshape(-1)
            )
            loss = loss + cfg.aux_weight * (aux_total / max(1, cfg.n_layers))
            if gate_terms:
                loss = loss + cfg.gate_weight * (gate_bce / gate_terms)

        stats = {
            "mean_layers_used": float(layers_used.mean().item()),
            "max_layers": cfg.n_layers,
            "depth_fraction": float(layers_used.mean().item() / cfg.n_layers),
            "active_fraction_last_layer": float(active.float().mean().item()),
            "moe_aux": float(aux_total.item()),
        }
        if return_stats or True:
            return logits, loss, stats

    # ---------------------------------------------------------------- generate
    @torch.no_grad()
    def generate(self, input_ids, max_new_tokens=32, temperature=0.8,
                 top_k=None, use_adaptive=None, generator=None,
                 return_stats=False):
        """KV-cached autoregressive generation with adaptive depth."""
        cfg = self.cfg
        if max_new_tokens < 0:
            raise ValueError("max_new_tokens must be >= 0")
        if temperature <= 0:
            raise ValueError("temperature must be > 0")
        adaptive = cfg.adaptive if use_adaptive is None else use_adaptive
        device = input_ids.device
        was_training = self.training
        self.eval()
        try:
            B, T0 = input_ids.shape
            if T0 + max_new_tokens > cfg.max_seq_len:
                raise ValueError("generation would exceed max_seq_len")
            cache = [None] * cfg.n_layers
            h = self.tok_emb(input_ids)
            cos = self.rope_cos[:T0]
            sin = self.rope_sin[:T0]
            for i, block in enumerate(self.blocks):
                a, k, v = block.attn(block.norm1(h), cos, sin)
                h = h + a
                f, _ = block.ffn_forward(block.norm2(h).reshape(-1, h.shape[-1]))
                h = h + f.reshape(B, T0, -1)
                cache[i] = (k, v)
            logits = self.lm_head(self.norm_f(h[:, -1:, :]))
            out = input_ids
            total_layers = 0.0
            total_tokens = 0
            steps = 0
            for _ in range(max_new_tokens):
                step_logits = logits[:, -1, :] / max(temperature, 1e-5)
                if top_k is not None and top_k > 0:
                    kth = torch.topk(
                        step_logits, min(top_k, step_logits.shape[-1])
                    ).values[:, -1:]
                    step_logits = step_logits.masked_fill(
                        step_logits < kth, float("-inf")
                    )
                probs = F.softmax(step_logits, dim=-1)
                nxt = torch.multinomial(
                    probs, num_samples=1, generator=generator
                )
                out = torch.cat([out, nxt], dim=1)
                pos = out.shape[1] - 1
                h = self.tok_emb(nxt)
                cos = self.rope_cos[pos:pos + 1]
                sin = self.rope_sin[pos:pos + 1]
                active = torch.ones(B, dtype=torch.bool, device=device)
                cum = torch.zeros(B, device=device)
                layers_used = torch.zeros(B, device=device)
                for i, block in enumerate(self.blocks):
                    past_k, past_v = cache[i]
                    h_new, gate, _, k, v = block.step(
                        h, cos, sin, past_k, past_v, active
                    )
                    cache[i] = (k, v)
                    h = h_new
                    layers_used = layers_used + active.float()
                    if (
                        adaptive
                        and gate is not None
                        and i >= cfg.min_layers - 1
                        and i < cfg.n_layers - 1
                    ):
                        cum = cum + torch.where(
                            active, gate, torch.zeros_like(gate)
                        )
                        active = active & (cum < cfg.exit_threshold)
                logits = self.lm_head(self.norm_f(h))
                total_layers += float(layers_used.sum().item())
                total_tokens += B
                steps += 1
            stats = {
                "steps": steps,
                "tokens": total_tokens,
                "mean_layers_used": total_layers / max(1, total_tokens),
                "depth_fraction": total_layers
                / max(1, total_tokens * cfg.n_layers),
            }
            if return_stats:
                return out, stats
            return out
        finally:
            self.train(was_training)
