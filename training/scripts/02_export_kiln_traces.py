#!/usr/bin/env python3
"""Export live Kiln traces into SFT trajectories and DPO pairs.

Input is the JSONL written by training/hooks/trace_logger.mjs (preferred) or
existing pipeline telemetry that already stores messages. The exporter keeps
the exact system/user/assistant text and attaches parsed actions/blueprints.

DPO pairs are only created when two calls share the exact same system + user
prompt and have a known verifier/apply outcome. We never pair different tasks
or use a syntactically valid completion as proof of success.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from schemas.trajectory import (  # noqa: E402
    ChatMessage,
    DPORecord,
    KilnBlueprint,
    SFTRecord,
    ToolCall,
    parse_blueprint,
    parse_kiln_actions_safe,
    scrub_action,
    scrub_blueprint,
    scrub_text,
    utc_now,
)


def iter_jsonl(path: Path) -> Iterable[dict[str, Any]]:
    with path.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            line = line.strip()
            if not line:
                continue
            try:
                value = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(value, dict):
                yield value


def collect_files(inputs: list[Path]) -> list[Path]:
    files: list[Path] = []
    for item in inputs:
        if item.is_dir():
            files.extend(sorted(item.glob("*.jsonl")))
        elif item.is_file():
            files.append(item)
        else:
            print(f"warning: missing input {item}", file=sys.stderr)
    return files


def text(value: Any) -> str:
    return value if isinstance(value, str) else "" if value is None else str(value)


def infer_task(record: dict[str, Any], system: str, assistant: str) -> str:
    explicit = text(record.get("task") or record.get("phase") or record.get("role")).lower()
    if explicit in {"planner", "builder", "debugger", "qa"}:
        return explicit
    if "<kiln_blueprint>" in assistant or "planner for Kiln" in system:
        return "planner"
    if "debugger for Kiln" in system:
        return "debugger"
    if any(tag in assistant for tag in ("<file_write", "<file_patch", "<install_packages", "<verify")):
        return "builder"
    if "builder for Kiln" in system:
        return "builder"
    return "unknown"


def extract_messages(record: dict[str, Any]) -> tuple[str, str, str]:
    messages = record.get("messages")
    system = text(record.get("system"))
    user = text(record.get("user"))
    assistant = text(record.get("assistant") or record.get("completion") or record.get("response"))
    if isinstance(messages, list):
        for message in messages:
            if not isinstance(message, dict):
                continue
            role = text(message.get("role")).lower()
            content = text(message.get("content") or message.get("value"))
            if role == "system" and content:
                system = content
            elif role == "user" and content:
                user = content
            elif role == "assistant" and content:
                assistant = content
    return system, user, assistant


def event_body(record: dict[str, Any]) -> dict[str, Any]:
    event = record.get("event")
    return event if isinstance(event, dict) else record


def bool_flag(value: Any) -> bool | None:
    return value if isinstance(value, bool) else None


def apply_event(record: dict[str, Any], pending: list[dict[str, Any]]) -> None:
    event = event_body(record)
    kind = text(event.get("type")).lower()
    data = event.get("data") if isinstance(event.get("data"), dict) else event
    if kind == "apply":
        ok = bool_flag(data.get("ok"))
        source = text(data.get("source") or event.get("source"))
        for call in reversed(pending):
            if call["task"] not in {"builder", "debugger"}:
                continue
            if call.get("apply_ok") is not None:
                continue
            if source and call["task"] not in source:
                continue
            call["apply_ok"] = ok
            call["apply_source"] = source or call["task"]
            break
    elif kind in {"verify", "verification", "static-verification"}:
        ok = bool_flag(data.get("passed") if "passed" in data else data.get("ok"))
        for call in reversed(pending):
            if call["task"] not in {"builder", "debugger"}:
                continue
            if call.get("verify_ok") is not None:
                continue
            call["verify_ok"] = ok
            break
    elif kind in {"blueprint", "plan", "plan-validated", "plan-accepted"}:
        ok = bool_flag(data.get("ok") if "ok" in data else data.get("accepted"))
        for call in reversed(pending):
            if call["task"] == "planner" and call.get("plan_ok") is None:
                call["plan_ok"] = ok
                break


def outcome(call: dict[str, Any]) -> tuple[bool | None, str]:
    for key, label in (("verify_ok", "verifier"), ("apply_ok", "apply"), ("plan_ok", "blueprint")):
        if call.get(key) is not None:
            return call[key], label
    if call.get("explicit_success") is not None:
        return call["explicit_success"], "record"
    return None, "unknown"


def load_run_traces(run_dir: Path | None) -> dict[str, dict[str, Any]]:
    """Read sanitized .kiln/brain/runs/*.jsonl for a final verify outcome."""
    results: dict[str, dict[str, Any]] = {}
    if not run_dir or not run_dir.is_dir():
        return results
    for file in sorted(run_dir.glob("*.jsonl")):
        passed: bool | None = None
        for event in iter_jsonl(file):
            kind = text(event.get("type")).lower()
            data = event.get("data") if isinstance(event.get("data"), dict) else event
            if kind in {"verify", "verification"}:
                value = data.get("passed") if "passed" in data else data.get("ok")
                if isinstance(value, bool):
                    passed = value
        if passed is not None:
            results[file.stem] = {"verify_ok": passed}
    return results


def build_call(
    record: dict[str, Any],
    *,
    source_file: Path,
    run_fallback: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    if text(record.get("type")).lower() in {"event", "model_error"}:
        return None
    system, user, assistant = extract_messages(record)
    if not system.strip() or not user.strip() or not assistant.strip():
        return None
    task = infer_task(record, system, assistant)
    actions: list[ToolCall] = []
    action_errors: list[str] = []
    blueprint: KilnBlueprint | None = None
    blueprint_error: str | None = None
    if task == "planner" or "<kiln_blueprint>" in assistant:
        try:
            blueprint = parse_blueprint(assistant)
        except Exception as error:
            blueprint_error = str(error)
    if task in {"builder", "debugger"} or any(
        tag in assistant for tag in ("<file_write", "<file_patch", "<install_packages", "<verify")
    ):
        actions, action_errors = parse_kiln_actions_safe(assistant)

    if blueprint is None and not actions and not action_errors and "<kiln_blueprint>" not in assistant:
        if task in {"builder", "debugger"}:
            action_errors = ["no Kiln action tags found"]

    metadata: dict[str, Any] = {
        "run_id": record.get("run_id") or record.get("runId") or record.get("session_id"),
        "call": record.get("call"),
        "model": record.get("model"),
        "tier": record.get("tier") or record.get("modelTier"),
        "provider_model": record.get("provider_model") or record.get("providerModel"),
        "status": record.get("status"),
        "duration_ms": record.get("duration_ms"),
        "usage": record.get("usage"),
        "source_file": source_file.name,
        "prompt_kind": record.get("prompt_kind"),
        "action_errors": action_errors,
        "blueprint_error": blueprint_error,
    }
    if run_fallback:
        metadata.update(run_fallback)
    explicit = record.get("success")
    if explicit is None and isinstance(record.get("metadata"), dict):
        explicit = record["metadata"].get("success")
    call = {
        "system": system,
        "user": user,
        "assistant": assistant,
        "task": task,
        "actions": actions,
        "blueprint": blueprint,
        "action_errors": action_errors,
        "blueprint_error": blueprint_error,
        "metadata": metadata,
        "explicit_success": explicit if isinstance(explicit, bool) else None,
        "apply_ok": None,
        "verify_ok": None,
        "plan_ok": None,
        "apply_source": None,
    }
    return call


def valid_for_sft(call: dict[str, Any]) -> tuple[bool, str]:
    if call["task"] == "planner":
        return (call["blueprint"] is not None, call["blueprint_error"] or "blueprint parsed")
    if call["task"] in {"builder", "debugger"}:
        return (bool(call["actions"]) and not call["action_errors"], "; ".join(call["action_errors"]) or "actions parsed")
    return (bool(call["actions"]) or call["blueprint"] is not None, "no recognizable Kiln output")


def to_sft(call: dict[str, Any], index: int, *, source: str) -> SFTRecord:
    success, basis = outcome(call)
    metadata = dict(call["metadata"])
    metadata.update(
        {
            "outcome": success,
            "outcome_basis": basis,
            "apply_ok": call["apply_ok"],
            "verify_ok": call["verify_ok"],
            "plan_ok": call["plan_ok"],
            "apply_source": call["apply_source"],
        }
    )
    return SFTRecord(
        id=f"{source}:{index}:{hashlib.sha256((call['system'] + call['user'] + call['assistant']).encode()).hexdigest()[:12]}",
        source=source,
        task=call["task"],
        messages=[
            ChatMessage(role="system", content=call["system"]),
            ChatMessage(role="user", content=call["user"]),
            ChatMessage(role="assistant", content=call["assistant"], actions=call["actions"]),
        ],
        actions=call["actions"],
        blueprint=call["blueprint"],
        metadata=metadata,
    )


def build_dpo(calls: list[dict[str, Any]], *, source: str, start: int = 0) -> tuple[list[DPORecord], int]:
    groups: dict[str, list[tuple[dict[str, Any], bool, str]]] = {}
    for call in calls:
        success, basis = outcome(call)
        if success is None:
            continue
        key = hashlib.sha256((call["system"] + "\x00" + call["user"]).encode()).hexdigest()
        groups.setdefault(key, []).append((call, success, basis))

    pairs: list[DPORecord] = []
    for entries in groups.values():
        chosen = next((entry for entry in entries if entry[1] is True), None)
        rejected = next((entry for entry in entries if entry[1] is False), None)
        if not chosen or not rejected:
            continue
        chosen_call, _, chosen_basis = chosen
        rejected_call, _, rejected_basis = rejected
        pairs.append(
            DPORecord(
                id=f"{source}:dpo:{start + len(pairs)}:{hashlib.sha256((chosen_call['system'] + chosen_call['user']).encode()).hexdigest()[:12]}",
                source=source,
                prompt=[
                    ChatMessage(role="system", content=chosen_call["system"]),
                    ChatMessage(role="user", content=chosen_call["user"]),
                ],
                chosen=ChatMessage(role="assistant", content=chosen_call["assistant"]),
                rejected=ChatMessage(role="assistant", content=rejected_call["assistant"]),
                reason=f"{chosen_basis}:pass_vs_{rejected_basis}:fail",
                metadata={
                    "run_id": chosen_call["metadata"].get("run_id"),
                    "chosen_verify": chosen_call["verify_ok"],
                    "rejected_verify": rejected_call["verify_ok"],
                    "chosen_apply": chosen_call["apply_ok"],
                    "rejected_apply": rejected_call["apply_ok"],
                },
            )
        )
    return pairs, len(pairs)


def explicit_pairs(path: Path, *, source: str, start: int) -> tuple[list[DPORecord], list[dict[str, Any]]]:
    pairs: list[DPORecord] = []
    rejected: list[dict[str, Any]] = []
    for index, record in enumerate(iter_jsonl(path)):
        try:
            prompt_value = record.get("prompt")
            if isinstance(prompt_value, list):
                prompt = [ChatMessage.model_validate(item) for item in prompt_value]
            else:
                prompt = [ChatMessage(role="user", content=str(prompt_value or ""))]
            if not any(message.role == "system" for message in prompt):
                system = text(record.get("system"))
                if system:
                    prompt = [ChatMessage(role="system", content=system), *prompt]
            pairs.append(
                DPORecord(
                    id=f"{source}:explicit:{start + len(pairs)}",
                    source=source,
                    prompt=prompt,
                    chosen=ChatMessage(role="assistant", content=str(record.get("chosen", ""))),
                    rejected=ChatMessage(role="assistant", content=str(record.get("rejected", ""))),
                    reason=str(record.get("reason", "explicit")),
                    metadata={"input": path.name, "row": index},
                )
            )
        except Exception as error:
            rejected.append({"index": index, "error": str(error)})
    return pairs, rejected


def write_jsonl(path: Path, records: Iterable[Any]) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        for record in records:
            value = record.model_dump(mode="json") if hasattr(record, "model_dump") else record
            handle.write(json.dumps(value, ensure_ascii=False, sort_keys=True) + "\n")
            count += 1
    return count


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", action="append", type=Path, required=True, help="trace JSONL files or dirs")
    parser.add_argument("--sft-out", type=Path, default=Path("data/kiln/sft.jsonl"))
    parser.add_argument("--dpo-out", type=Path, default=Path("data/kiln/dpo.jsonl"))
    parser.add_argument("--rejects-out", type=Path, default=Path("data/kiln/rejects.jsonl"))
    parser.add_argument("--manifest", type=Path, default=Path("data/kiln/manifest.json"))
    parser.add_argument("--explicit-pairs", action="append", type=Path, default=[])
    parser.add_argument("--run-dir", type=Path, default=None, help="optional .kiln/brain/runs directory")
    parser.add_argument("--keep-invalid", action="store_true", help="include malformed planner/builder outputs")
    parser.add_argument("--scrub", action="store_true", help="apply secret scrubbing before export")
    args = parser.parse_args()

    files = collect_files(args.input)
    run_traces = load_run_traces(args.run_dir)
    calls: list[dict[str, Any]] = []
    rejects: list[dict[str, Any]] = []
    event_count = 0

    for file in files:
        pending: list[dict[str, Any]] = []
        for record in iter_jsonl(file):
            kind = text(record.get("type")).lower()
            if kind == "event":
                event_count += 1
                apply_event(record, pending)
                continue
            call = build_call(record, source_file=file, run_fallback=run_traces.get(file.stem))
            if call is None:
                continue
            if args.scrub:
                call["system"] = scrub_text(call["system"])
                call["user"] = scrub_text(call["user"])
                call["assistant"] = scrub_text(call["assistant"])
                call["actions"] = [scrub_action(action) for action in call["actions"]]
                if call["blueprint"] is not None:
                    call["blueprint"] = scrub_blueprint(call["blueprint"])
            valid, reason = valid_for_sft(call)
            if not valid and not args.keep_invalid:
                rejects.append(
                    {
                        "source_file": file.name,
                        "task": call["task"],
                        "reason": reason,
                        "assistant": call["assistant"][:2_000],
                        "metadata": call["metadata"],
                    }
                )
                continue
            pending.append(call)
            calls.append(call)

    sft = [to_sft(call, index, source="kiln") for index, call in enumerate(calls)]
    dpo, _ = build_dpo(calls, source="kiln")
    for path in args.explicit_pairs:
        extra, bad = explicit_pairs(path, source="explicit", start=len(dpo))
        dpo.extend(extra)
        rejects.extend({"source_file": path.name, **item} for item in bad)

    sft_count = write_jsonl(args.sft_out, sft)
    dpo_count = write_jsonl(args.dpo_out, dpo)
    reject_count = write_jsonl(args.rejects_out, rejects)
    manifest = {
        "created_at": utc_now(),
        "inputs": [str(file) for file in files],
        "events_seen": event_count,
        "counts": {"calls": len(calls), "sft": sft_count, "dpo": dpo_count, "rejects": reject_count},
        "tasks": {
            task: sum(1 for call in calls if call["task"] == task)
            for task in ("planner", "builder", "debugger", "unknown")
        },
        "dpo_rule": "same exact system+user prompt, known verifier/apply outcome; no cross-task pairs",
    }
    args.manifest.parent.mkdir(parents=True, exist_ok=True)
    args.manifest.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps(manifest["counts"], indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
