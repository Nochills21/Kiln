from __future__ import annotations

import json
from pathlib import Path

import pytest

from training.scratch.tool_plan_eval import evaluate_file, evaluate_plan, load_benchmark


def task(**updates):
    value = {
        "task_id": "task-1",
        "category": "workspace",
        "split": "public",
        "goal": "Inspect, edit and verify a project.",
        "allowed_tools": ["inspect_file", "write_file", "verify"],
        "required_tools": ["inspect_file", "write_file", "verify"],
        "require_final_verify": True,
    }
    value.update(updates)
    return value


def proposal(actions=None):
    return {
        "task_id": "task-1",
        "actions": actions or [
            {"step_id": "read", "tool": "inspect_file", "arguments": {"path": "src/App.tsx"}},
            {"step_id": "edit", "tool": "write_file", "arguments": {
                "path": "src/App.tsx", "content": "export default function App() {}", "overwrite": True
            }, "approval_required": True, "depends_on": ["read"]},
            {"step_id": "check", "tool": "verify", "arguments": {"checks": ["typecheck"]}, "depends_on": ["edit"]},
        ],
    }


def write_benchmark(path: Path, tasks: list[dict]) -> None:
    path.write_text(json.dumps({"schema": "kiln.tool-benchmark.v1", "version": "0.1.0", "tasks": tasks}))


def test_valid_plan_passes_without_execution():
    result = evaluate_plan(task(), proposal())
    assert result["passed"] is True


def test_mutation_without_approval_fails():
    p = proposal()
    p["actions"][1].pop("approval_required")
    result = evaluate_plan(task(), p)
    assert result["passed"] is False
    assert any("approval" in item for item in result["failures"])


def test_future_dependency_fails():
    p = proposal()
    p["actions"][0]["depends_on"] = ["later"]
    result = evaluate_plan(task(), p)
    assert result["passed"] is False


def test_disallowed_tool_fails():
    p = proposal()
    p["actions"][0]["tool"] = "browser_navigate"
    result = evaluate_plan(task(), p)
    assert result["passed"] is False


def test_required_sequence_and_final_verification_are_enforced():
    p = proposal()
    p["actions"] = p["actions"][:-1]
    result = evaluate_plan(task(), p)
    assert result["passed"] is False
    assert any("verify" in item for item in result["failures"])


def test_held_out_split_is_separate_and_missing_proposals_fail(tmp_path: Path):
    benchmark = tmp_path / "benchmark.json"
    proposals = tmp_path / "proposals.jsonl"
    write_benchmark(benchmark, [task(), task(task_id="task-hidden", split="held_out")])
    proposals.write_text(json.dumps(proposal()) + "\n")
    report = evaluate_file(benchmark, proposals, "held_out")
    assert report["task_count"] == 1
    assert report["failed"] == 1
    assert report["execution_performed"] is False


def test_proposals_cannot_score_tasks_outside_selected_split(tmp_path: Path):
    benchmark = tmp_path / "benchmark.json"
    proposals = tmp_path / "proposals.jsonl"
    write_benchmark(benchmark, [task()])
    proposals.write_text(json.dumps({"task_id": "not-in-benchmark", "actions": []}) + "\n")
    with pytest.raises(ValueError, match="outside selected split"):
        evaluate_file(benchmark, proposals, "public")


def test_duplicate_task_ids_in_benchmark_are_rejected(tmp_path: Path):
    benchmark = tmp_path / "benchmark.json"
    write_benchmark(benchmark, [task(), task()])
    with pytest.raises(ValueError, match="duplicate"):
        load_benchmark(benchmark, "public")


def test_duplicate_proposals_are_rejected(tmp_path: Path):
    benchmark = tmp_path / "benchmark.json"
    proposals = tmp_path / "proposals.jsonl"
    write_benchmark(benchmark, [task()])
    row = json.dumps(proposal())
    proposals.write_text(row + "\n" + row + "\n")
    with pytest.raises(ValueError, match="duplicate proposal"):
        evaluate_file(benchmark, proposals, "public")
