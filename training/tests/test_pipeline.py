from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

TRAINING = Path(__file__).resolve().parents[1]
if str(TRAINING) not in sys.path:
    sys.path.insert(0, str(TRAINING))

from schemas.trajectory import (  # noqa: E402
    ActionParseError,
    ChatMessage,
    DPORecord,
    KilnBlueprint,
    SFTRecord,
    ToolCall,
    apply_actions_to_files,
    dedupe_records,
    parse_blueprint,
    parse_kiln_actions,
    scrub_action,
    scrub_text,
)


def load_script(relative: str):
    path = TRAINING / relative
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def sample_record() -> SFTRecord:
    return SFTRecord(
        id="sample",
        source="test",
        task="builder",
        messages=[
            ChatMessage(role="system", content="You are the builder for Kiln."),
            ChatMessage(role="user", content="Create src/a.ts"),
            ChatMessage(
                role="assistant",
                content='<file_write path="src/a.ts">export const a = 1;</file_write>',
            ),
        ],
    )


def test_parse_actions_exact_grammar() -> None:
    text = """
<file_write path="src/a.ts">export const a = 1;</file_write>
<file_patch path="src/b.ts">
<<<<<<< SEARCH
old
=======
new
>>>>>>> REPLACE
</file_patch>
<install_packages>["zod", "@types/node"]</install_packages>
<verify/>
<think>check imports</think>
"""
    actions = parse_kiln_actions(text)
    assert [action.type for action in actions] == [
        "file_write",
        "file_patch",
        "install_packages",
        "verify",
        "think",
    ]
    assert actions[0].path == "src/a.ts"
    assert actions[0].body == "export const a = 1;"
    assert actions[1].hunks[0].search == "old"
    assert actions[1].hunks[0].replace == "new"
    assert actions[2].packages == ["zod", "@types/node"]
    assert actions[4].body == "check imports"


def test_parse_actions_rejects_absolute_and_parent_paths() -> None:
    with pytest.raises((ActionParseError, ValueError)):
        parse_kiln_actions('<file_write path="/etc/passwd">x</file_write>')
    with pytest.raises((ActionParseError, ValueError)):
        parse_kiln_actions('<file_write path="../outside.ts">x</file_write>')
    with pytest.raises((ActionParseError, ValueError)):
        parse_kiln_actions('<file_write path="C:\\secret.ts">x</file_write>')


def test_patch_application_exact_and_fuzzy() -> None:
    exact = ToolCall(
        type="file_patch",
        path="src/a.ts",
        hunks=[{"search": "const a = 1;", "replace": "const a = 2;"}],
    )
    result = apply_actions_to_files([exact], {"src/a.ts": "const a = 1;\n"})
    assert result["ok"]
    assert result["files"]["src/a.ts"] == "const a = 2;\n"

    fuzzy = ToolCall(
        type="file_patch",
        path="src/a.ts",
        hunks=[{"search": "const   a  =  1;", "replace": "const a = 3;"}],
    )
    result = apply_actions_to_files([fuzzy], {"src/a.ts": "const a = 1;\n"})
    assert result["ok"]
    assert "3" in result["files"]["src/a.ts"]


def test_patch_application_rejects_ambiguous_and_missing() -> None:
    ambiguous = ToolCall(
        type="file_patch",
        path="a.ts",
        hunks=[{"search": "x", "replace": "y"}],
    )
    result = apply_actions_to_files([ambiguous], {"a.ts": "x\nx\n"})
    assert not result["ok"]
    assert "2 places" in result["results"][0]["error"]

    missing = ToolCall(
        type="file_patch",
        path="a.ts",
        hunks=[{"search": "not there", "replace": "y"}],
    )
    result = apply_actions_to_files([missing], {"a.ts": "x\n"})
    assert not result["ok"]

    existing = ToolCall(type="file_write", path="a.ts", body="new")
    result = apply_actions_to_files([existing], {"a.ts": "old"})
    assert not result["ok"]
    assert "overwrite" in result["results"][0]["error"]


def test_blueprint_validation_and_parse() -> None:
    payload = {
        "goal": "Add a button",
        "acceptance": ["Button renders"],
        "files": [{"path": "src/Button.tsx", "action": "create", "why": "new UI"}],
        "contracts": [],
        "dependencies": {"add": [], "remove": []},
    }
    text = f"<kiln_blueprint>\n{json.dumps(payload)}\n</kiln_blueprint>"
    blueprint = parse_blueprint(text)
    assert isinstance(blueprint, KilnBlueprint)
    assert blueprint.files[0].path == "src/Button.tsx"

    with pytest.raises(Exception):
        parse_blueprint("<kiln_blueprint>{not json}</kiln_blueprint>")

    bad = dict(payload)
    bad["files"] = [{"path": "../escape.ts", "action": "create"}]
    with pytest.raises(Exception):
        parse_blueprint(f"<kiln_blueprint>{json.dumps(bad)}</kiln_blueprint>")

    placeholder = dict(payload)
    placeholder["contracts"] = [{"file": "src/x.ts", "code": "// TODO: implement"}]
    with pytest.raises(Exception):
        parse_blueprint(f"<kiln_blueprint>{json.dumps(placeholder)}</kiln_blueprint>")


def test_sft_sharegpt_and_dpo_shape() -> None:
    record = sample_record()
    sharegpt = record.to_sharegpt()
    assert [item["from"] for item in sharegpt["conversations"]] == ["system", "human", "gpt"]

    pair = DPORecord(
        id="pair",
        prompt=record.messages[:2],
        chosen=ChatMessage(role="assistant", content="good"),
        rejected=ChatMessage(role="assistant", content="bad"),
    )
    converted = pair.to_sharegpt()
    assert converted["chosen"]["value"] == "good"
    assert converted["rejected"]["value"] == "bad"

    with pytest.raises(Exception):
        DPORecord(
            id="bad",
            prompt=record.messages[:2],
            chosen=ChatMessage(role="assistant", content="same"),
            rejected=ChatMessage(role="assistant", content="same"),
        )


def test_scrubber_removes_secrets_and_identity() -> None:
    text = (
        "Authorization: Bearer abcdefghijklmnop\n"
        "key sk-live-abcdefghijklmnop\n"
        "mail dev@example.com\n"
        "path C:\\Users\\zaid\\project\n"
        "DATABASE_URL=postgres://user:pass@example.com/db"
    )
    scrubbed = scrub_text(text)
    assert "sk-live" not in scrubbed
    assert "dev@example.com" not in scrubbed
    assert "zaid" not in scrubbed
    assert "user:pass" not in scrubbed

    action = ToolCall(type="file_write", path="a.ts", body="const key = 'sk-live-abcdefghijklmnop';")
    assert "sk-live" not in scrub_action(action).body


def test_dedupe_exact_and_near() -> None:
    records = [
        {"id": "a", "text": "Build a responsive dashboard with a table and a chart"},
        {"id": "b", "text": "Build a responsive dashboard with a table and a chart!"},
        {"id": "c", "text": "Write a command line parser for flags"},
    ]
    kept, dropped = dedupe_records(records, text_fn=lambda row: row["text"], threshold=0.9)
    assert [row["id"] for row in kept] == ["a", "c"]
    assert len(dropped) == 1


class FakeTokenizer:
    pad_token_id = 0

    def apply_chat_template(self, messages, tokenize=False, add_generation_prompt=False):
        text = ""
        for message in messages:
            text += f"<|im_start|>{message['role']}\n{message['content']}<|im_end|>\n"
        if add_generation_prompt:
            text += "<|im_start|>assistant\n"
        return text

    def __call__(
        self,
        text,
        truncation=True,
        max_length=8192,
        add_special_tokens=False,
        return_offsets_mapping=False,
    ):
        ids = list(range(len(text)))[:max_length]
        return {
            "input_ids": ids,
            "offset_mapping": [(index, index + 1) for index in range(len(ids))],
        }


def test_assistant_only_masking() -> None:
    from train.train_sft_unsloth import build_assistant_labels

    tokenizer = FakeTokenizer()
    messages = [
        {"role": "system", "content": "SYSTEM"},
        {"role": "user", "content": "USER"},
        {"role": "assistant", "content": "ANSWER"},
    ]
    encoded = build_assistant_labels(tokenizer, messages, max_seq_len=8192)
    text = tokenizer.apply_chat_template(messages)
    answer = text.index("ANSWER")
    system = text.index("SYSTEM")
    assert encoded["labels"][answer] != -100
    assert encoded["labels"][system] == -100
    assert len(encoded["labels"]) == len(encoded["input_ids"])
    assert any(label != -100 for label in encoded["labels"])


def test_export_builder_call_and_dpo_pair() -> None:
    module = load_script("scripts/02_export_kiln_traces.py")
    base = {
        "type": "model_call",
        "run_id": "run-1",
        "call": 1,
        "model": "teacher",
        "system": "You are the builder for Kiln.",
        "user": "Create src/a.ts",
        "assistant": '<file_write path="src/a.ts">export const a = 1;</file_write>',
        "messages": [
            {"role": "system", "content": "You are the builder for Kiln."},
            {"role": "user", "content": "Create src/a.ts"},
            {
                "role": "assistant",
                "content": '<file_write path="src/a.ts">export const a = 1;</file_write>',
            },
        ],
    }
    call = module.build_call(base, source_file=Path("trace.jsonl"))
    assert call is not None
    valid, _ = module.valid_for_sft(call)
    assert valid
    sft = module.to_sft(call, 0, source="kiln")
    assert sft.actions[0].type == "file_write"

    bad = dict(base)
    bad["assistant"] = '<file_write path="src/a.ts">export const a = 2;</file_write>'
    bad["messages"] = [
        base["messages"][0],
        base["messages"][1],
        {"role": "assistant", "content": bad["assistant"]},
    ]
    good_call = module.build_call(base, source_file=Path("trace.jsonl"))
    bad_call = module.build_call(bad, source_file=Path("trace.jsonl"))
    good_call["verify_ok"] = True
    bad_call["verify_ok"] = False
    pairs, count = module.build_dpo([good_call, bad_call], source="kiln")
    assert count == 1
    assert pairs[0].chosen.content.endswith("1;</file_write>")
    assert pairs[0].rejected.content.endswith("2;</file_write>")


def test_eval_patch_apply_rate() -> None:
    module = load_script("scripts/05_eval_agent.py")
    record = SFTRecord(
        id="eval",
        source="test",
        task="builder",
        messages=[
            ChatMessage(role="system", content="You are the builder for Kiln."),
            ChatMessage(role="user", content="Fix a.ts"),
            ChatMessage(
                role="assistant",
                content='<file_patch path="a.ts">\n<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE\n</file_patch>',
            ),
        ],
        metadata={"base_files": {"a.ts": "old\n"}},
    )
    report = module.evaluate([record], workspace_root=None, build_command=None, build_timeout=5, build_limit=None)
    assert report["actions"]["rate"] == 1.0
    assert report["patch_apply"]["rate"] == 1.0
    assert report["build"]["skipped"] == 1
    assert report["build_skipped_records"] == 1
    assert report["build_skipped"] is True
