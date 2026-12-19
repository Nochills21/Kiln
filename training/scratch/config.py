"""Configuration for Kiln Foundry's from-scratch decoder-only language model."""

from __future__ import annotations

from dataclasses import asdict, dataclass
import json
from pathlib import Path
from typing import Any


@dataclass(frozen=True, slots=True)
class ModelConfig:
    """Architecture configuration; every parameter is initialized from scratch."""

    vocab_size: int
    block_size: int
    n_layer: int
    n_head: int
    n_kv_head: int
    n_embd: int
    intermediate_size: int
    rope_theta: float = 10_000.0
    norm_eps: float = 1e-5
    dropout: float = 0.0
    init_std: float = 0.02
    tie_embeddings: bool = True

    def __post_init__(self) -> None:
        positive = {
            "vocab_size": self.vocab_size,
            "block_size": self.block_size,
            "n_layer": self.n_layer,
            "n_head": self.n_head,
            "n_kv_head": self.n_kv_head,
            "n_embd": self.n_embd,
            "intermediate_size": self.intermediate_size,
        }
        for name, value in positive.items():
            if not isinstance(value, int) or value <= 0:
                raise ValueError(f"{name} must be a positive integer")
        if self.n_embd % self.n_head:
            raise ValueError("n_embd must be divisible by n_head")
        if self.n_head % self.n_kv_head:
            raise ValueError("n_head must be divisible by n_kv_head")
        if (self.n_embd // self.n_head) % 2:
            raise ValueError("attention head dimension must be even for RoPE")
        if self.rope_theta <= 0:
            raise ValueError("rope_theta must be positive")
        if self.norm_eps <= 0:
            raise ValueError("norm_eps must be positive")
        if not 0.0 <= self.dropout < 1.0:
            raise ValueError("dropout must be in [0, 1)")
        if self.init_std <= 0:
            raise ValueError("init_std must be positive")

    @property
    def head_dim(self) -> int:
        return self.n_embd // self.n_head

    def estimated_parameters(self) -> int:
        """Analytic estimate including embeddings, norms and projection matrices."""
        embedding = self.vocab_size * self.n_embd
        if not self.tie_embeddings:
            embedding += self.vocab_size * self.n_embd
        kv_width = self.n_kv_head * self.head_dim
        attention = (2 * self.n_embd * self.n_embd) + (2 * self.n_embd * kv_width)
        mlp = 3 * self.n_embd * self.intermediate_size
        norms = 2 * self.n_embd
        return embedding + self.n_layer * (attention + mlp + norms) + self.n_embd

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, value: dict[str, Any]) -> "ModelConfig":
        return cls(**value)


PRESETS: dict[str, ModelConfig] = {
    # Tiny CPU smoke-test model. Not intended as a quality checkpoint.
    "smoke": ModelConfig(
        vocab_size=4096,
        block_size=512,
        n_layer=4,
        n_head=4,
        n_kv_head=2,
        n_embd=256,
        intermediate_size=768,
    ),
    # First trainable language-model research checkpoint.
    "nano": ModelConfig(
        vocab_size=16_384,
        block_size=2048,
        n_layer=12,
        n_head=12,
        n_kv_head=4,
        n_embd=768,
        intermediate_size=2048,
    ),
    # Performance-first desktop research target; requires a capable GPU.
    "desktop": ModelConfig(
        vocab_size=32_768,
        block_size=4096,
        n_layer=28,
        n_head=16,
        n_kv_head=4,
        n_embd=1024,
        intermediate_size=2816,
    ),
    # Desktop-scale research targets; these are architecture definitions,
    # not claims that a single consumer GPU can train or serve them.
    "1b": ModelConfig(
        vocab_size=32_768,
        block_size=4096,
        n_layer=24,
        n_head=16,
        n_kv_head=4,
        n_embd=2048,
        intermediate_size=5504,
    ),
    "3b": ModelConfig(
        vocab_size=32_768,
        block_size=4096,
        n_layer=28,
        n_head=24,
        n_kv_head=8,
        n_embd=3072,
        intermediate_size=8192,
    ),
    "6b": ModelConfig(
        vocab_size=32_768,
        block_size=4096,
        n_layer=33,
        n_head=32,
        n_kv_head=8,
        n_embd=4096,
        intermediate_size=11264,
    ),
}


def get_preset(name: str) -> ModelConfig:
    try:
        return PRESETS[name]
    except KeyError as error:
        raise ValueError(f"unknown Kiln Foundry preset: {name}") from error


def load_config(path: str | Path) -> ModelConfig:
    with Path(path).open("r", encoding="utf-8") as handle:
        payload = json.load(handle)
    if not isinstance(payload, dict):
        raise ValueError("model config must be a JSON object")
    return ModelConfig.from_dict(payload)


def save_config(config: ModelConfig, path: str | Path) -> None:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(target.suffix + ".tmp")
    temporary.write_text(
        json.dumps(config.to_dict(), indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    temporary.replace(target)
