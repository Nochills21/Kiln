from __future__ import annotations

from types import SimpleNamespace

import pytest
import torch
from torch import nn

from training.scratch.config import ModelConfig, save_config
from training.scratch.generate import (
    build_prompt,
    generate_tokens,
    get_chat_token_ids,
    load_scratch_checkpoint,
    sample_next_token,
)
from training.scratch.model import KilnLanguageModel


class FakeEncoding:
    def __init__(self, ids: list[int]) -> None:
        self.ids = ids


class FakeTokenizer:
    def __init__(self) -> None:
        self.special = {
            "<|pad|>": 0,
            "<|bos|>": 1,
            "<|eos|>": 2,
            "<|system|>": 3,
            "<|user|>": 4,
            "<|assistant|>": 5,
            "<|tool|>": 6,
            "<|im_end|>": 7,
        }

    def token_to_id(self, token: str) -> int | None:
        return self.special.get(token)

    def encode(self, text: str, add_special_tokens: bool = False) -> FakeEncoding:
        assert add_special_tokens is False
        return FakeEncoding([10 + ord(char) for char in text])


class ScriptedModel(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.anchor = nn.Parameter(torch.zeros(1))
        self.config = SimpleNamespace(block_size=3)
        self.calls = 0
        self.seen_lengths: list[int] = []

    def forward(self, input_ids: torch.Tensor):
        self.seen_lengths.append(int(input_ids.shape[1]))
        logits = torch.full(
            (input_ids.shape[0], input_ids.shape[1], 16),
            -100.0,
            device=input_ids.device,
        )
        next_id = 10 if self.calls == 0 else 2
        logits[:, -1, next_id] = 100.0
        self.calls += 1
        return logits, None


def tiny_config() -> ModelConfig:
    return ModelConfig(
        vocab_size=32,
        block_size=8,
        n_layer=1,
        n_head=2,
        n_kv_head=1,
        n_embd=16,
        intermediate_size=32,
    )


def test_chat_prompt_uses_kiln_role_tokens() -> None:
    tokenizer = FakeTokenizer()
    token_ids = get_chat_token_ids(tokenizer)  # type: ignore[arg-type]
    prompt = build_prompt(
        tokenizer,  # type: ignore[arg-type]
        token_ids,
        system_prompt="Be helpful.",
        user_message="Hi",
    )

    assert prompt[0] == token_ids["bos"]
    assert prompt[1] == token_ids["system"]
    assert token_ids["user"] in prompt
    assert prompt[-1] == token_ids["assistant"]
    assert prompt.count(token_ids["im_end"]) == 2


def test_chat_prompt_rejects_empty_user_message() -> None:
    tokenizer = FakeTokenizer()
    with pytest.raises(ValueError, match="non-empty"):
        build_prompt(
            tokenizer,  # type: ignore[arg-type]
            get_chat_token_ids(tokenizer),  # type: ignore[arg-type]
            user_message=" ",
        )


def test_sampler_respects_greedy_bans_and_top_k() -> None:
    logits = torch.tensor([100.0, 8.0, 7.0, 6.0])
    greedy = sample_next_token(
        logits,
        banned_token_ids={0},
        temperature=0,
    )
    top_k = sample_next_token(
        logits,
        banned_token_ids={0},
        temperature=1,
        top_k=1,
        top_p=1,
    )
    assert greedy == 1
    assert top_k == 1


@pytest.mark.parametrize(
    ("kwargs", "message"),
    [
        ({"temperature": -1}, "temperature"),
        ({"top_k": -1}, "top_k"),
        ({"top_p": 0}, "top_p"),
        ({"repetition_penalty": 0}, "repetition_penalty"),
    ],
)
def test_sampler_rejects_invalid_parameters(kwargs: dict, message: str) -> None:
    with pytest.raises(ValueError, match=message):
        sample_next_token(torch.zeros(8), **kwargs)


def test_generation_stops_and_truncates_context_to_configured_window() -> None:
    model = ScriptedModel()
    generated, stop_id = generate_tokens(
        model,  # type: ignore[arg-type]
        [1, 2, 3, 4, 5],
        stop_token_ids={2},
        banned_token_ids={0, 1, 3, 4, 5, 6, 7},
        max_new_tokens=5,
        temperature=0,
    )

    assert generated == [10]
    assert stop_id == 2
    assert model.calls == 2
    assert model.seen_lengths == [3, 3]


def test_generation_returns_none_when_max_tokens_is_reached() -> None:
    model = ScriptedModel()
    model.calls = 0
    generated, stop_id = generate_tokens(
        model,  # type: ignore[arg-type]
        [1],
        stop_token_ids={2},
        banned_token_ids={0, 1, 2, 3, 4, 5, 6, 7},
        max_new_tokens=1,
        temperature=0,
    )
    assert generated == [10]
    assert stop_id is None


def test_scratch_checkpoint_loads_strictly_on_cpu(tmp_path) -> None:
    config = tiny_config()
    model = KilnLanguageModel(config)
    checkpoint_path = tmp_path / "scratch.pt"
    config_path = tmp_path / "config.json"
    save_config(config, config_path)
    torch.save(
        {
            "trained_from_scratch": True,
            "model_config": config.to_dict(),
            "model": model.state_dict(),
        },
        checkpoint_path,
    )

    loaded, loaded_config, device = load_scratch_checkpoint(
        checkpoint_path, config_path, device_name="cpu"
    )
    assert loaded_config == config
    assert device.type == "cpu"
    assert loaded.parameter_count() == model.parameter_count()


def test_inference_refuses_unmarked_or_pretrained_checkpoint(tmp_path) -> None:
    config = tiny_config()
    config_path = tmp_path / "config.json"
    save_config(config, config_path)
    checkpoint_path = tmp_path / "not_scratch.pt"
    torch.save(
        {
            "trained_from_scratch": False,
            "model_config": config.to_dict(),
            "model": {},
        },
        checkpoint_path,
    )
    with pytest.raises(ValueError, match="trained_from_scratch"):
        load_scratch_checkpoint(checkpoint_path, config_path, device_name="cpu")
