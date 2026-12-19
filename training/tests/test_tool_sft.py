from __future__ import annotations

import json
from pathlib import Path

from training.scratch.prepare_tool_sft import convert_jsonl, trajectory_to_sft_record
from training.scratch.prepare_sft import IGNORE_INDEX, encode_conversation, required_token_ids, validate_conversation
from training.schemas.tool_trajectory import validate_trajectory


class TinyEncoding:
    def __init__(self, ids: list[int]) -> None:
        self.ids = ids


class TinyTokenizer:
    def __init__(self) -> None:
        names = [
            "<|pad|>", "<|bos|>", "<|eos|>", "<|system|>", "<|user|>",
            "<|assistant|>", "<|tool|>", "<|im_end|>", "<|tool_call|>",
            "<|tool_result|>", "<|tool_summary|>",
        ]
        self.ids = {name: index for index, name in enumerate(names)}

    def token_to_id(self, token: str) -> int | None:
        return self.ids.get(token)

    def encode(self, text: str, add_special_tokens: bool = False) -> TinyEncoding:
        assert not add_special_tokens
        return TinyEncoding([100 + ord(char) for char in text])


def sample() -> dict:
    return {
        "schema_version": "kiln.tool-trajectory.v1",
        "id": "tool-sft-01",
        "goal": "Fix the page and verify it.",
        "source": "Reviewed first-party fixture",
        "source_ref": "project://tool-sft-01",
        "license": "first-party",
        "license_reviewed": True,
        "provenance": "first_party_authored",
        "human_reviewed": True,
        "outcome": "success",
        "steps": [
            {
                "step_id": "read",
                "action": {"tool": "inspect_file", "arguments": {"path": "src/App.tsx"}, "approval_required": False},
                "observation": {"ok": True, "summary": "Read the page component."},
                "depends_on": [],
            },
            {
                "step_id": "edit",
                "action": {"tool": "write_file", "arguments": {"path": "src/App.tsx", "content": "export default function App() {}", "overwrite": True}, "approval_required": True},
                "observation": {"ok": True, "summary": "Updated the page."},
                "depends_on": ["read"],
            },
        ],
        "verification": {
            "suite_id": "fixture-v1",
            "verifier": "test-runner",
            "passed": True,
            "checks_passed": 1,
            "checks_total": 1,
            "report_sha256": "b" * 64,
        },
    }


def test_trajectory_maps_to_tool_call_and_tool_observation_turns() -> None:
    record = trajectory_to_sft_record(sample())
    assert record["messages"][0]["role"] == "system"
    assert record["messages"][1] == {"role": "user", "content": "Fix the page and verify it."}
    assert record["messages"][2]["role"] == "assistant"
    assert record["messages"][2]["content"].startswith("<|tool_call|>")
    assert record["messages"][3]["role"] == "tool"
    assert record["messages"][3]["content"].startswith("<|tool_result|>")
    assert record["messages"][-1]["content"].startswith("<|tool_summary|>")


def test_tool_observations_are_context_not_sft_targets() -> None:
    tokenizer = TinyTokenizer()
    token_ids = required_token_ids(tokenizer)  # type: ignore[arg-type]
    record, reasons = validate_conversation(trajectory_to_sft_record(sample()))
    assert not reasons and record is not None
    ids, labels = encode_conversation(record, tokenizer, token_ids)  # type: ignore[arg-type]
    tool_start = ids.index(token_ids["<|tool|>"])
    tool_end = ids.index(token_ids["<|im_end|>"], tool_start + 1)
    assert all(value == IGNORE_INDEX for value in labels[tool_start:tool_end + 1])
    assistant_starts = [i for i, value in enumerate(ids) if value == token_ids["<|assistant|>"]]
    assert len(assistant_starts) == 3
    assert any(labels[i + 1] != IGNORE_INDEX for i in assistant_starts)


def test_conversion_cli_function_writes_report_and_sft_jsonl(tmp_path: Path) -> None:
    source = tmp_path / "accepted.jsonl"
    output = tmp_path / "tool-sft.jsonl"
    source.write_text(json.dumps(sample()) + "\n")
    report = convert_jsonl(source, output)
    assert report["accepted"] == 1
    assert report["rejected"] == 0
    converted = json.loads(output.read_text().splitlines()[0])
    assert converted["messages"][-1]["content"].startswith("<|tool_summary|>")


def test_invalid_trajectory_is_not_converted() -> None:
    payload = sample()
    payload["human_reviewed"] = False
    try:
        trajectory_to_sft_record(payload)
    except Exception:
        pass
    else:
        raise AssertionError("unreviewed data must not convert")
