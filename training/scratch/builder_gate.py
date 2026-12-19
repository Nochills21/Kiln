"""Checkpoint promotion gate for frozen Kiln builder benchmark reports.

The gate is intentionally separate from training: it consumes evaluator JSON
reports and never executes candidate code. Promotion decisions must use the
same frozen task suite for baseline and candidate checkpoints.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any


def _rate(value: Any, field: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{field} must be numeric")
    result = float(value)
    if not 0.0 <= result <= 1.0:
        raise ValueError(f"{field} must be between 0 and 1")
    return result


def _load_report(path: Path) -> dict[str, Any]:
    try:
        report = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"cannot read evaluation report {path}: {exc}") from exc
    if not isinstance(report, dict) or report.get("schema") != "kiln.builder-eval.report.v1":
        raise ValueError(f"{path}: unsupported builder evaluation report schema")
    results = report.get("results")
    if not isinstance(results, list) or not results:
        raise ValueError(f"{path}: report must contain a non-empty results array")
    task_results: dict[str, bool] = {}
    for row in results:
        if not isinstance(row, dict):
            raise ValueError(f"{path}: invalid task result")
        task_id = row.get("task_id")
        passed = row.get("passed")
        if not isinstance(task_id, str) or not task_id:
            raise ValueError(f"{path}: task result has no valid task_id")
        if not isinstance(passed, bool):
            raise ValueError(f"{path}: task {task_id} has no boolean passed field")
        if task_id in task_results:
            raise ValueError(f"{path}: duplicate task result {task_id}")
        task_results[task_id] = passed
    if report.get("task_count") != len(task_results):
        raise ValueError(f"{path}: task_count does not match results")
    return {"tasks": task_results, "pass_rate": sum(task_results.values()) / len(task_results)}


def evaluate_gate(
    candidate_path: Path,
    policy_path: Path,
    baseline_path: Path | None = None,
) -> dict[str, Any]:
    candidate = _load_report(candidate_path)
    try:
        policy = json.loads(policy_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"cannot read promotion policy {policy_path}: {exc}") from exc
    if not isinstance(policy, dict) or policy.get("schema") != "kiln.builder-gate.policy.v1":
        raise ValueError("unsupported builder gate policy schema")

    failures: list[str] = []
    minimum_tasks = policy.get("minimum_tasks", 1)
    if isinstance(minimum_tasks, bool) or not isinstance(minimum_tasks, int) or minimum_tasks < 1:
        raise ValueError("minimum_tasks must be a positive integer")
    if len(candidate["tasks"]) < minimum_tasks:
        failures.append(f"only {len(candidate['tasks'])} tasks; require {minimum_tasks}")

    overall_minimum = _rate(policy.get("minimum_overall_pass_rate"), "minimum_overall_pass_rate")
    if candidate["pass_rate"] < overall_minimum:
        failures.append(
            f"overall pass rate {candidate['pass_rate']:.3f} is below {overall_minimum:.3f}"
        )

    categories = policy.get("categories", {})
    if not isinstance(categories, dict):
        raise ValueError("categories must be an object")
    category_results: dict[str, dict[str, Any]] = {}
    assigned: set[str] = set()
    for name, spec in categories.items():
        if not isinstance(name, str) or not name or not isinstance(spec, dict):
            raise ValueError("each category must have a name and policy object")
        ids = spec.get("task_ids")
        if not isinstance(ids, list) or not ids or any(not isinstance(item, str) or not item for item in ids):
            raise ValueError(f"{name}: task_ids must be a non-empty list of strings")
        if len(set(ids)) != len(ids):
            raise ValueError(f"{name}: task_ids contains duplicates")
        overlap = assigned.intersection(ids)
        if overlap:
            raise ValueError(f"task IDs assigned to multiple categories: {sorted(overlap)}")
        assigned.update(ids)
        missing = sorted(set(ids) - candidate["tasks"].keys())
        if missing:
            failures.append(f"{name}: missing benchmark tasks {missing}")
        present = [candidate["tasks"][item] for item in ids if item in candidate["tasks"]]
        minimum = _rate(spec.get("minimum_pass_rate"), f"{name}.minimum_pass_rate")
        rate = sum(present) / len(present) if present else 0.0
        category_results[name] = {
            "task_count": len(present),
            "passed": sum(present),
            "pass_rate": rate,
            "minimum_pass_rate": minimum,
        }
        if len(present) == len(ids) and rate < minimum:
            failures.append(f"{name}: pass rate {rate:.3f} is below {minimum:.3f}")

    baseline_result: dict[str, Any] | None = None
    if baseline_path is not None:
        baseline = _load_report(baseline_path)
        if baseline["tasks"].keys() != candidate["tasks"].keys():
            failures.append("baseline and candidate task IDs differ; benchmark suite is not identical")
        else:
            maximum_regression = _rate(
                policy.get("maximum_overall_regression", 0.0),
                "maximum_overall_regression",
            )
            regression = baseline["pass_rate"] - candidate["pass_rate"]
            baseline_result = {
                "pass_rate": baseline["pass_rate"],
                "candidate_pass_rate": candidate["pass_rate"],
                "regression": regression,
                "maximum_allowed_regression": maximum_regression,
            }
            if regression > maximum_regression:
                failures.append(
                    f"overall regression {regression:.3f} exceeds allowed {maximum_regression:.3f}"
                )

    return {
        "schema": "kiln.builder-gate.result.v1",
        "promote": not failures,
        "candidate_task_count": len(candidate["tasks"]),
        "candidate_pass_rate": candidate["pass_rate"],
        "categories": category_results,
        "baseline_comparison": baseline_result,
        "failures": failures,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidate", type=Path, required=True)
    parser.add_argument("--policy", type=Path, required=True)
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = evaluate_gate(args.candidate, args.policy, args.baseline)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print("PROMOTE" if result["promote"] else "DO NOT PROMOTE")
    for failure in result["failures"]:
        print(f"- {failure}")
    return 0 if result["promote"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
