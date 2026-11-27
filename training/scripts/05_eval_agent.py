#!/usr/bin/env python3
"""Offline Kiln agent evaluation.

Reports:
  * blueprint validity (planner)
  * tool-call/action validity (builder/debugger)
  * patch apply rate against a supplied base workspace
  * build pass rate when --build-command is supplied

Skipped checks are reported as skipped, never as passes. Set threshold flags in
CI to make a regression fail the command.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

TRAINING = Path(__file__).resolve().parents[1]
if str(TRAINING) not in sys.path:
    sys.path.insert(0, str(TRAINING))

from schemas.trajectory import (  # noqa: E402
    ActionParseError,
    SFTRecord,
    apply_actions_to_files,
    parse_blueprint,
    parse_kiln_actions,
)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def iter_jsonl(path: Path) -> Iterable[dict[str, Any]]:
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if line:
                value = json.loads(line)
                if isinstance(value, dict):
                    yield value


def rate(numerator: int, denominator: int) -> float | None:
    return round(numerator / denominator, 4) if denominator else None


def run_build(command: str, workspace: Path, timeout: float) -> tuple[bool, str, int | None]:
    try:
        completed = subprocess.run(
            command,
            shell=True,
            cwd=workspace,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return False, f"timeout after {timeout}s", None
    output = (completed.stdout + "\n" + completed.stderr).strip()
    return completed.returncode == 0, output[-4_000:], completed.returncode


def evaluate(
    records: list[SFTRecord],
    *,
    workspace_root: Path | None,
    build_command: str | None,
    build_timeout: float,
    build_limit: int | None,
) -> dict[str, Any]:
    totals = Counter()
    build_skipped = 0
    by_task: dict[str, Counter] = defaultdict(Counter)
    action_types = Counter()
    failures: dict[str, list[dict[str, Any]]] = {
        "blueprint": [],
        "actions": [],
        "patch_apply": [],
        "build": [],
    }
    build_attempts = 0

    for record in records:
        task = record.task
        totals["records"] += 1
        by_task[task]["records"] += 1
        assistant = record.messages[-1].content
        base_files = record.metadata.get("base_files")
        if not isinstance(base_files, dict):
            base_files = None

        if task == "planner" or "<kiln_blueprint>" in assistant:
            totals["blueprint_attempted"] += 1
            by_task[task]["blueprint_attempted"] += 1
            try:
                blueprint = parse_blueprint(assistant)
            except Exception as error:
                failures["blueprint"].append({"id": record.id, "error": str(error)})
            else:
                totals["blueprint_valid"] += 1
                by_task[task]["blueprint_valid"] += 1
                if not blueprint.files:
                    failures["blueprint"].append({"id": record.id, "error": "no files"})

        if task in {"builder", "debugger"} or any(
            tag in assistant for tag in ("<file_write", "<file_patch", "<install_packages", "<verify")
        ):
            totals["actions_attempted"] += 1
            by_task[task]["actions_attempted"] += 1
            try:
                actions = parse_kiln_actions(assistant)
            except (ActionParseError, ValueError) as error:
                failures["actions"].append({"id": record.id, "error": str(error)})
                continue
            if not actions:
                failures["actions"].append({"id": record.id, "error": "no action tags"})
                continue
            totals["actions_valid"] += 1
            by_task[task]["actions_valid"] += 1
            for action in actions:
                action_types[action.type] += 1

            needs_base = any(action.type == "file_patch" for action in actions)
            if base_files is None and workspace_root is None and needs_base:
                totals["patch_skipped"] += 1
                by_task[task]["patch_skipped"] += 1
                continue
            files = dict(base_files or {})
            if workspace_root and not files:
                # A workspace root is a template only when the record does not
                # carry its own base files. Keep it shallow to avoid copying
                # node_modules or .git.
                for path in workspace_root.rglob("*"):
                    if path.is_file() and not any(
                        part in {".git", "node_modules", ".next", "dist", "build"} for part in path.parts
                    ):
                        files[str(path.relative_to(workspace_root)).replace("\\", "/")] = path.read_text(
                            encoding="utf-8", errors="replace"
                        )
            totals["patch_attempted"] += 1
            by_task[task]["patch_attempted"] += 1
            try:
                applied = apply_actions_to_files(actions, files)
            except Exception as error:
                failures["patch_apply"].append({"id": record.id, "error": f"{type(error).__name__}: {error}"})
                continue
            if not applied["ok"]:
                failures["patch_apply"].append(
                    {"id": record.id, "results": [result for result in applied["results"] if not result["ok"]]}
                )
                continue
            totals["patch_applied"] += 1
            by_task[task]["patch_applied"] += 1

            if not build_command or (build_limit is not None and build_attempts >= build_limit):
                totals["build_skipped"] += 1
                by_task[task]["build_skipped"] += 1
                build_skipped += 1
            else:
                build_attempts += 1
                totals["build_attempted"] += 1
                by_task[task]["build_attempted"] += 1
                with tempfile.TemporaryDirectory(prefix="kiln-eval-") as temporary:
                    workspace = Path(temporary)
                    for path, content in applied["files"].items():
                        target = workspace / path
                        target.parent.mkdir(parents=True, exist_ok=True)
                        target.write_text(content, encoding="utf-8")
                    ok, output, code = run_build(build_command, workspace, build_timeout)
                if ok:
                    totals["build_passed"] += 1
                    by_task[task]["build_passed"] += 1
                else:
                    failures["build"].append({"id": record.id, "exit_code": code, "output": output})

    success_keys = {
        "blueprint": "blueprint_valid",
        "actions": "actions_valid",
        "patch": "patch_applied",
        "build": "build_passed",
    }

    def summary(prefix: str) -> dict[str, Any]:
        attempted = totals[f"{prefix}_attempted"]
        succeeded = totals[success_keys[prefix]]
        return {
            "attempted": attempted,
            "passed": succeeded,
            "failed": attempted - succeeded,
            "rate": rate(succeeded, attempted),
            "skipped": totals.get(f"{prefix}_skipped", 0),
        }

    return {
        "created_at": utc_now(),
        "records": totals["records"],
        "by_task": {task: dict(counter) for task, counter in sorted(by_task.items())},
        "blueprint": summary("blueprint"),
        "actions": summary("actions"),
        "patch_apply": summary("patch"),
        "build": summary("build"),
        "action_types": dict(action_types),
        "failures": {name: items[:20] for name, items in failures.items()},
        "build_command": build_command,
        "build_skipped_records": build_skipped,
        "build_skipped": totals["build_attempted"] == 0,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=TRAINING / "data/processed/val.jsonl")
    parser.add_argument("--report", type=Path, default=TRAINING / "eval/report.json")
    parser.add_argument("--workspace-root", type=Path, default=None)
    parser.add_argument("--build-command", default=None, help="e.g. 'npm run build'")
    parser.add_argument("--build-timeout", type=float, default=180.0)
    parser.add_argument("--build-limit", type=int, default=None)
    parser.add_argument("--kind", choices=["planner", "builder", "debugger", "unknown"], default=None)
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--min-blueprint-validity", type=float, default=None)
    parser.add_argument("--min-action-validity", type=float, default=None)
    parser.add_argument("--min-patch-apply", type=float, default=None)
    parser.add_argument("--min-build-pass", type=float, default=None)
    args = parser.parse_args()

    if not args.dataset.is_file():
        raise SystemExit(f"dataset not found: {args.dataset}")
    records: list[SFTRecord] = []
    for payload in iter_jsonl(args.dataset):
        try:
            record = SFTRecord.model_validate(payload)
        except Exception:
            continue
        if args.kind and record.task != args.kind:
            continue
        records.append(record)
        if args.limit and len(records) >= args.limit:
            break
    if not records:
        raise SystemExit("no evaluable SFT records")

    report = evaluate(
        records,
        workspace_root=args.workspace_root,
        build_command=args.build_command,
        build_timeout=args.build_timeout,
        build_limit=args.build_limit,
    )
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps({key: report[key] for key in ("records", "blueprint", "actions", "patch_apply", "build")}, indent=2))

    checks = [
        ("blueprint", args.min_blueprint_validity),
        ("actions", args.min_action_validity),
        ("patch_apply", args.min_patch_apply),
        ("build", args.min_build_pass),
    ]
    failed = False
    for name, minimum in checks:
        if minimum is None:
            continue
        value = report[name]["rate"]
        if value is None:
            print(f"FAIL {name}: no attempts (skipped is not a pass)", file=sys.stderr)
            failed = True
        elif value < minimum:
            print(f"FAIL {name}: {value:.4f} < {minimum:.4f}", file=sys.stderr)
            failed = True
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
