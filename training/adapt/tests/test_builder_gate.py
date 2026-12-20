from __future__ import annotations

import json
from pathlib import Path

import pytest

from training.adapt.guards.builder_gate import evaluate_gate


def write_report(path: Path, outcomes: dict[str, bool]) -> None:
    rows = [{"task_id": task_id, "passed": passed} for task_id, passed in outcomes.items()]
    path.write_text(json.dumps({
        "schema": "kiln.builder-eval.report.v1",
        "task_count": len(rows),
        "passed": sum(outcomes.values()),
        "failed": len(rows) - sum(outcomes.values()),
        "pass_rate": sum(outcomes.values()) / len(rows),
        "results": rows,
    }))


def write_policy(path: Path, *, overall: float = 0.5) -> None:
    path.write_text(json.dumps({
        "schema": "kiln.builder-gate.policy.v1",
        "minimum_tasks": 2,
        "minimum_overall_pass_rate": overall,
        "maximum_overall_regression": 0.0,
        "categories": {
            "frontend": {"task_ids": ["ui-1", "ui-2"], "minimum_pass_rate": 0.5},
            "backend": {"task_ids": ["api-1"], "minimum_pass_rate": 1.0},
        },
    }))


def test_gate_promotes_candidate_that_meets_all_thresholds(tmp_path: Path) -> None:
    report, policy = tmp_path / "candidate.json", tmp_path / "policy.json"
    write_report(report, {"ui-1": True, "ui-2": False, "api-1": True})
    write_policy(policy)
    result = evaluate_gate(report, policy)
    assert result["promote"] is True
    assert result["categories"]["backend"]["pass_rate"] == 1.0


def test_gate_rejects_category_regression_even_if_overall_passes(tmp_path: Path) -> None:
    report, policy = tmp_path / "candidate.json", tmp_path / "policy.json"
    write_report(report, {"ui-1": False, "ui-2": False, "api-1": True})
    write_policy(policy, overall=0.3)
    result = evaluate_gate(report, policy)
    assert result["promote"] is False
    assert any("frontend" in failure for failure in result["failures"])


def test_gate_requires_exact_same_suite_for_baseline(tmp_path: Path) -> None:
    candidate, baseline, policy = (tmp_path / name for name in ("candidate.json", "baseline.json", "policy.json"))
    write_report(candidate, {"ui-1": True, "ui-2": True, "api-1": True})
    write_report(baseline, {"ui-1": True, "ui-2": False})
    write_policy(policy)
    result = evaluate_gate(candidate, policy, baseline)
    assert result["promote"] is False
    assert any("task IDs differ" in failure for failure in result["failures"])


def test_gate_rejects_duplicate_task_results(tmp_path: Path) -> None:
    report, policy = tmp_path / "candidate.json", tmp_path / "policy.json"
    report.write_text(json.dumps({
        "schema": "kiln.builder-eval.report.v1",
        "task_count": 2,
        "results": [
            {"task_id": "ui-1", "passed": True},
            {"task_id": "ui-1", "passed": False},
        ],
    }))
    write_policy(policy)
    with pytest.raises(ValueError, match="duplicate task result"):
        evaluate_gate(report, policy)


def test_gate_rejects_task_ids_in_multiple_categories(tmp_path: Path) -> None:
    report, policy = tmp_path / "candidate.json", tmp_path / "policy.json"
    write_report(report, {"ui-1": True, "ui-2": True, "api-1": True})
    write_policy(policy)
    data = json.loads(policy.read_text())
    data["categories"]["backend"]["task_ids"] = ["api-1", "ui-1"]
    policy.write_text(json.dumps(data))
    with pytest.raises(ValueError, match="multiple categories"):
        evaluate_gate(report, policy)
