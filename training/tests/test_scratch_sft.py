from __future__ import annotations

import numpy as np
import pytest
import torch

from training.scratch.prepare_sft import (
    IGNORE_INDEX,
    conversation_rows,
    encode_conversation,
    required_token_ids,
    validate_conversation,
)
from training.scratch.train_sft import get_sft_batch, load_sft_split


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
            "<|tool_call|>": 8,
            "<|tool_result|>": 9,
            "<|tool_summary|>": 10,
        }

    def token_to_id(self, token: str) -> int | None:
        return self.special.get(token)

    def encode(self, text: str, add_special_tokens: bool = False) -> FakeEncoding:
        assert add_special_tokens is False
        return FakeEncoding([10 + ord(character) for character in text])


def valid_record() -> dict:
    return {
        "id": "chat-1",
        "messages": [
            {"role": "system", "content": "Be clear."},
            {"role": "user", "content": "Hi."},
            {"role": "assistant", "content": "Hello."},
        ],
        "source": "Kiln human-reviewed examples",
        "source_ref": "project://data/chat-001",
        "license": "first-party",
        "license_reviewed": True,
        "provenance": "first_party_authored",
        "language": "en",
    }


def test_sft_accepts_reviewed_human_conversation() -> None:
    record, reasons = validate_conversation(valid_record())
    assert reasons == []
    assert record is not None
    assert record["messages"][-1]["role"] == "assistant"


@pytest.mark.parametrize(
    ("field", "value", "reason"),
    [
        ("license_reviewed", False, "license_not_reviewed"),
        ("license", "unknown", "missing_or_unknown_license"),
        ("provenance", "teacher_generated", "provenance_not_allowed"),
    ],
)
def test_sft_rejects_unreviewed_or_generated_sources(
    field: str, value: object, reason: str
) -> None:
    payload = valid_record()
    payload[field] = value
    record, reasons = validate_conversation(payload)
    assert record is None
    assert reason in reasons


def test_sft_rejects_invalid_message_roles_and_empty_assistant() -> None:
    payload = valid_record()
    payload["messages"][-1] = {"role": "assistant", "content": " "}
    record, reasons = validate_conversation(payload)
    assert record is None
    assert "message_2_empty_content" in reasons
    assert "missing_assistant_message" in reasons


def test_encoding_supervises_only_assistant_content_and_turn_end() -> None:
    tokenizer = FakeTokenizer()
    token_ids = required_token_ids(tokenizer)  # type: ignore[arg-type]
    record, reasons = validate_conversation(valid_record())
    assert reasons == []
    assert record is not None

    ids, labels = encode_conversation(
        record, tokenizer, token_ids  # type: ignore[arg-type]
    )
    assert len(ids) == len(labels)

    user_start = ids.index(token_ids["<|user|>"])
    assistant_start = ids.index(token_ids["<|assistant|>"])
    assistant_content_start = assistant_start + 1
    assistant_end = ids.index(token_ids["<|im_end|>"], assistant_content_start)

    assert labels[user_start] == IGNORE_INDEX
    assert all(value == IGNORE_INDEX for value in labels[user_start + 1 : assistant_start + 1])
    assert labels[assistant_content_start : assistant_end] == ids[
        assistant_content_start : assistant_end
    ]
    assert labels[assistant_end] == token_ids["<|im_end|>"]
    assert labels[-1] == token_ids["<|eos|>"]
    assert all(
        labels[index] == IGNORE_INDEX
        for index in range(len(labels))
        if index not in range(assistant_content_start, len(labels))
    )


def test_long_conversations_are_chunked_with_overlap_and_masked_padding() -> None:
    token_ids = list(range(1, 13))
    labels = [IGNORE_INDEX] * 12
    labels[4:10] = [20, 21, 22, 23, 24, 25]

    rows = conversation_rows(
        token_ids, labels, block_size=6, pad_id=0
    )
    assert len(rows) == 2
    first_ids, first_labels = rows[0]
    second_ids, second_labels = rows[1]
    assert first_ids.shape == (6,)
    assert second_ids.shape == (6,)
    assert first_ids[-1] == second_ids[0]
    assert first_labels[4] != IGNORE_INDEX
    assert first_labels[5] != IGNORE_INDEX
    assert np.all(second_labels[1:5] != IGNORE_INDEX)
    assert second_labels[5] == IGNORE_INDEX


def test_sft_binary_loader_and_batch_sampler(tmp_path) -> None:
    block_size = 6
    ids_path = tmp_path / "ids.bin"
    labels_path = tmp_path / "labels.bin"
    ids = np.asarray(
        [[1, 2, 3, 4, 0, 0], [1, 5, 6, 7, 8, 0]],
        dtype=np.uint32,
    )
    labels = np.asarray(
        [[-100, -100, -100, -100, -100, -100], [-100, -100, 6, 7, 8, -100]],
        dtype=np.int32,
    )
    ids.tofile(ids_path)
    labels.tofile(labels_path)

    loaded_ids, loaded_labels, valid_rows = load_sft_split(
        ids_path, labels_path, block_size=block_size
    )
    assert valid_rows.tolist() == [1]

    input_ids, targets = get_sft_batch(
        loaded_ids,
        loaded_labels,
        valid_rows,
        batch_size=2,
        device=torch.device("cpu"),
    )
    assert input_ids.shape == (2, block_size)
    assert targets.shape == (2, block_size)
    assert input_ids.dtype == torch.long
    assert targets.dtype == torch.long
    assert torch.all(targets[:, 2:5] != IGNORE_INDEX)


def test_sft_loader_rejects_mismatched_streams(tmp_path) -> None:
    ids_path = tmp_path / "ids.bin"
    labels_path = tmp_path / "labels.bin"
    np.asarray([1, 2, 3, 4], dtype=np.uint32).tofile(ids_path)
    np.asarray([1, 2, 3], dtype=np.int32).tofile(labels_path)
    with pytest.raises(ValueError, match="matching fixed-width rows"):
        load_sft_split(ids_path, labels_path, block_size=2)


def test_sft_loader_rejects_rows_without_assistant_targets(tmp_path) -> None:
    ids_path = tmp_path / "ids.bin"
    labels_path = tmp_path / "labels.bin"
    np.asarray([[1, 2, 3, 4]], dtype=np.uint32).tofile(ids_path)
    np.full((1, 4), IGNORE_INDEX, dtype=np.int32).tofile(labels_path)
    with pytest.raises(ValueError, match="no supervised assistant targets"):
        load_sft_split(ids_path, labels_path, block_size=4)



def reviewed_qwen_conversation() -> dict:
    payload = valid_record()
    payload.update({
        "source": "Qwen generated candidate conversation",
        "source_ref": "qwen-generation://run-sft-001",
        "license": "output-rights-reviewed",
        "license_review_reference": "review://qwen-output-terms/2026-12",
        "provenance": "qwen_teacher_generated_reviewed",
        "teacher": {
            "provider": "local",
            "model": "Qwen3-8B",
            "model_revision": "Qwen3-8B-Q4_K_M",
            "generation_run_id": "run-sft-001",
            "generated_at": "2026-12-19T12:00:00Z",
            "prompt_template_sha256": "b" * 64,
        },
        "evidence_refs": ["dataset://verified-source-002"],
        "human_review": {
            "decision": "approved",
            "reviewer": "test-reviewer",
            "reviewed_at": "2026-12-19T13:00:00Z",
            "checks": {
                "factuality": True,
                "source_support": True,
                "quality": True,
                "privacy": True,
                "rights": True,
                "deduplication": True,
                "eval_contamination": True,
            },
        },
    })
    return payload


def test_sft_rejects_qwen_data_without_explicit_opt_in() -> None:
    record, reasons = validate_conversation(reviewed_qwen_conversation())
    assert record is None
    assert "qwen_teacher_data_requires_explicit_opt_in" in reasons


def test_sft_accepts_only_human_approved_qwen_conversations_with_opt_in() -> None:
    payload = reviewed_qwen_conversation()
    record, reasons = validate_conversation(payload, allow_reviewed_qwen=True)
    assert reasons == []
    assert record is not None
    assert record["provenance"] == "qwen_teacher_generated_reviewed"
    assert record["teacher"]["model"] == "Qwen3-8B"
    assert record["human_review"]["decision"] == "approved"


def test_sft_rejects_qwen_conversations_with_failed_rights_review() -> None:
    payload = reviewed_qwen_conversation()
    payload["human_review"]["checks"]["rights"] = False
    record, reasons = validate_conversation(payload, allow_reviewed_qwen=True)
    assert record is None
    assert "human_review_check_failed_rights" in reasons
