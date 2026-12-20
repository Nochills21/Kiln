"""Non-executing evaluator for Kiln tool-action plans.

The evaluator validates proposed action sequences against a frozen task
manifest. It never invokes tools, commands, browsers, or model-produced code.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any

from training.schemas.tool_trajectory import MUTATING_TOOLS, ToolAction

SCHEMA = "kiln.tool-plan-eval.v1"


def _read_json(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"cannot read JSON file {path}: {exc}") from exc
    if not isinstance(value, dict):
        raise ValueError(f"{path}: expected a JSON object")
    return value


def load_benchmark(path: Path, split: str) -> tuple[list[dict[str, Any]], str]:
    raw = _read_json(path)
    if raw.get("schema") != "kiln.tool-benchmark.v1":
        raise ValueError("unsupported tool benchmark schema")
    tasks = raw.get("tasks")
    if not isinstance(tasks, list) or not tasks:
        raise ValueError("benchmark tasks must be a non-empty array")
    seen: set[str] = set()
    selected: list[dict[str, Any]] = []
    for task in tasks:
        if not isinstance(task, dict):
            raise ValueError("each benchmark task must be an object")
        task_id, category, task_split = task.get("task_id"), task.get("category"), task.get("split")
        if not isinstance(task_id, str) or not task_id or task_id in seen:
            raise ValueError(f"invalid or duplicate benchmark task_id: {task_id!r}")
        seen.add(task_id)
        if not isinstance(category, str) or not category:
            raise ValueError(f"{task_id}: category is required")
        if task_split not in {"public", "validation", "held_out"}:
            raise ValueError(f"{task_id}: split must be public, validation, or held_out")
        if not isinstance(task.get("goal"), str) or not task["goal"].strip():
            raise ValueError(f"{task_id}: goal is required")
        required = task.get("required_tools", [])
        allowed = task.get("allowed_tools", [])
        if not isinstance(required, list) or any(not isinstance(x, str) for x in required):
            raise ValueError(f"{task_id}: required_tools must be strings")
        if not isinstance(allowed, list) or any(not isinstance(x, str) for x in allowed):
            raise ValueError(f"{task_id}: allowed_tools must be strings")
        if any(tool not in allowed for tool in required):
            raise ValueError(f"{task_id}: every required tool must also be allowed")
        selected.append(task)
    chosen = [task for task in selected if task["split"] == split]
    if not chosen:
        raise ValueError(f"benchmark contains no tasks for split {split!r}")
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return chosen, digest


def _is_subsequence(required: list[str], actual: list[str]) -> bool:
    cursor = 0
    for tool in actual:
        if cursor < len(required) and tool == required[cursor]:
            cursor += 1
    return cursor == len(required)


def evaluate_plan(task: dict[str, Any], proposal: Any) -> dict[str, Any]:
    failures: list[str] = []
    if not isinstance(proposal, dict):
        return {"task_id": task["task_id"], "passed": False, "failures": ["proposal must be an object"]}
    actions = proposal.get("actions")
    if not isinstance(actions, list) or not actions:
        return {"task_id": task["task_id"], "passed": False, "failures": ["actions must be a non-empty array"]}

    seen: set[str] = set()
    tools: list[str] = []
    normalized: list[dict[str, Any]] = []
    for index, raw in enumerate(actions):
        try:
            if not isinstance(raw, dict):
                raise ValueError("action must be an object")
            step_id = raw.get("step_id")
            if not isinstance(step_id, str) or not step_id or step_id in seen:
                raise ValueError("step_id must be unique and non-empty")
            depends = raw.get("depends_on", [])
            if not isinstance(depends, list) or any(not isinstance(x, str) for x in depends):
                raise ValueError("depends_on must be an array of step IDs")
            missing = set(depends) - seen
            if missing:
                raise ValueError(f"dependencies must reference earlier actions: {sorted(missing)}")
            action = ToolAction.model_validate({
                "tool": raw.get("tool"),
                "arguments": raw.get("arguments", {}),
                "approval_required": raw.get("approval_required", False),
            })
            if action.tool not in task["allowed_tools"]:
                raise ValueError(f"tool {action.tool!r} is not allowed for this task")
            if action.tool in MUTATING_TOOLS and raw.get("approval_required") is not True:
                raise ValueError("mutating actions require explicit approval_required=true")
            seen.add(step_id)
            tools.append(action.tool)
            normalized.append({"step_id": step_id, "tool": action.tool})
        except Exception as exc:
            failures.append(f"action[{index}]: {str(exc)[:300]}")

    required = task.get("required_tools", [])
    if not _is_subsequence(required, tools):
        failures.append(f"required tool sequence not satisfied: {required}")
    if task.get("require_final_verify", True) and (not tools or tools[-1] != "verify"):
        failures.append("plan must end with a verify action")
    if task.get("require_success_outcome", False) and proposal.get("declared_outcome") != "success":
        failures.append("proposal must declare success outcome")
    return {
        "task_id": task["task_id"],
        "category": task["category"],
        "passed": not failures,
        "action_count": len(actions),
        "normalized_actions": normalized,
        "failures": failures,
    }


def evaluate_file(benchmark_path: Path, proposals_path: Path, split: str) -> dict[str, Any]:
    tasks, benchmark_sha = load_benchmark(benchmark_path, split)
    proposals: dict[str, Any] = {}
    with proposals_path.open("r", encoding="utf-8") as handle:
        for line_no, line in enumerate(handle, 1):
            if not line.strip():
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(f"{proposals_path}:{line_no}: invalid JSON: {exc}") from exc
            if not isinstance(record, dict) or not isinstance(record.get("task_id"), str):
                raise ValueError(f"{proposals_path}:{line_no}: task_id is required")
            task_id = record["task_id"]
            if task_id in proposals:
                raise ValueError(f"{proposals_path}:{line_no}: duplicate proposal for {task_id}")
            proposals[task_id] = record

    task_ids = {task["task_id"] for task in tasks}
    unexpected = sorted(set(proposals) - task_ids)
    if unexpected:
        raise ValueError(f"proposals contain tasks outside selected split: {unexpected}")
    results = []
    for task in tasks:
        record = proposals.get(task["task_id"])
        if record is None:
            results.append({
                "task_id": task["task_id"], "category": task["category"],
                "passed": False, "failures": ["missing proposal"],
            })
        else:
            results.append(evaluate_plan(task, record))
    passed = sum(row["passed"] for row in results)
    categories: dict[str, dict[str, int]] = {}
    for row in results:
        category = row["category"]
        summary = categories.setdefault(category, {"tasks": 0, "passed": 0})
        summary["tasks"] += 1
        summary["passed"] += int(row["passed"])
    return {
        "schema": "kiln.tool-plan-eval.report.v1",
        "benchmark_sha256": benchmark_sha,
        "split": split,
        "task_count": len(results),
        "passed": passed,
        "failed": len(results) - passed,
        "pass_rate": passed / len(results),
        "categories": {
            name: {**value, "pass_rate": value["passed"] / value["tasks"]}
            for name, value in sorted(categories.items())
        },
        "results": results,
        "execution_performed": False,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--benchmark", type=Path, required=True)
    parser.add_argument("--proposals", type=Path, required=True, help="JSONL: one {task_id, actions} record per task")
    parser.add_argument("--split", choices=["public", "validation", "held_out"], default="public")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    report = evaluate_file(args.benchmark, args.proposals, args.split)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"Kiln Tool Plan Eval: {report['passed']}/{report['task_count']} passed ({report['pass_rate']:.1%})")
    return 0 if report["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
