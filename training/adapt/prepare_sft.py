"""Prepare Kiln SFT data: apply gates, validate conversations and mark assistant-only loss."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from training.adapt.gates import gate_records, load_eval_prompts, load_jsonl

ROLES = {"system", "user", "assistant"}


def validate_conversation(record: dict[str, Any]) -> list[str]:
    problems: list[str] = []
    messages = record.get("messages")
    if not isinstance(messages, list) or len(messages) < 2:
        return ["messages_missing"]
    roles = []
    for message in messages:
        if not isinstance(message, dict):
            problems.append("message_not_object")
            continue
        if message.get("role") not in ROLES:
            problems.append(f"bad_role:{message.get('role')}")
        if not isinstance(message.get("content"), str) or not message["content"].strip():
            problems.append("empty_message")
        roles.append(message.get("role"))
    if "user" not in roles or "assistant" not in roles:
        problems.append("needs_user_and_assistant")
    if roles and roles[-1] != "assistant":
        problems.append("last_turn_must_be_assistant")
    return problems


def prepare_sft(records: list[dict[str, Any]], *, eval_prompts: list[str] | None = None) -> dict[str, Any]:
    manifest = gate_records(records, eval_prompts=eval_prompts)
    prepared: list[dict[str, Any]] = []
    for record in manifest["records"]:
        problems = validate_conversation(record)
        if problems:
            manifest["rejected_records"].append({"id": record.get("id"), "reasons": problems})
            manifest["rejected"] += 1
            continue
        prepared.append(
            {
                "id": record.get("id"),
                "messages": record["messages"],
                "train_on": ["assistant"],
                "metadata": {
                    "domain": record.get("domain"),
                    "source_id": record.get("source_id"),
                    "licence": record.get("licence"),
                    "provenance": record.get("provenance"),
                    "split": record.get("split"),
                    "language": record.get("language"),
                },
            }
        )
    manifest["records"] = prepared
    manifest["accepted"] = len(prepared)
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser(description="Prepare Kiln SFT datasets")
    parser.add_argument("--in", dest="input", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--suite", default="eval/baseline-suite.json")
    args = parser.parse_args()

    records = load_jsonl(Path(args.input))
    result = prepare_sft(records, eval_prompts=load_eval_prompts(Path(args.suite)))
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out).write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in result.pop("records")) + "\n",
        encoding="utf-8",
    )
    Path(args.manifest).write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"prepare_sft: {result['accepted']}/{result['total']} conversations accepted")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
