from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from training.schemas.tool_trajectory import (
    ToolAction,
    ToolTrajectory,
    prepare_trajectories,
    validate_trajectory,
)


def action(tool: str, arguments: dict, *, approval: bool = False) -> dict:
    return {"tool": tool, "arguments": arguments, "approval_required": approval}


def observation(ok: bool = True) -> dict:
    return {"ok": ok, "summary": "completed", "exit_code": 0}


def valid_payload() -> dict:
    return {
        "schema_version": "kiln.tool-trajectory.v1",
        "id": "builder-001",
        "goal": "Fix the failing page and verify the build.",
        "source": "Kiln human-reviewed task set",
        "source_ref": "project://eval/builder-001",
        "license": "first-party",
        "license_reviewed": True,
        "provenance": "first_party_authored",
        "human_reviewed": True,
        "outcome": "success",
        "steps": [
            {
                "step_id": "inspect",
                "action": action("inspect_file", {"path": "src/App.tsx"}),
                "observation": observation(),
                "depends_on": [],
            },
            {
                "step_id": "edit",
                "action": action("write_file", {"path": "src/App.tsx", "content": "export default function App() {}", "overwrite": True}, approval=True),
                "observation": observation(),
                "depends_on": ["inspect"],
            },
            {
                "step_id": "verify",
                "action": action("verify", {"checks": ["typecheck", "unit-tests"]}),
                "observation": observation(),
                "depends_on": ["edit"],
            },
        ],
        "verification": {
            "suite_id": "builder-v1",
            "verifier": "CI",
            "passed": True,
            "checks_passed": 2,
            "checks_total": 2,
            "report_sha256": "a" * 64,
        },
    }


def test_accepts_human_reviewed_verified_tool_trajectory() -> None:
    record = validate_trajectory(valid_payload())
    assert record.outcome == "success"
    assert len(record.steps) == 3


def test_success_requires_final_verification() -> None:
    payload = valid_payload()
    payload["verification"] = None
    with pytest.raises(ValidationError, match="passing verification"):
        validate_trajectory(payload)


def test_success_requires_explicit_recovery_for_failed_intermediate_step() -> None:
    payload = valid_payload()
    payload["steps"][1]["observation"] = observation(False)
    with pytest.raises(ValidationError, match="explicitly recover"):
        validate_trajectory(payload)


def test_success_accepts_failed_step_followed_by_recorded_recovery() -> None:
    payload = valid_payload()
    payload["steps"][1]["observation"] = observation(False)
    payload["steps"].insert(2, {
        "step_id": "repair",
        "action": action("write_file", {
            "path": "src/App.tsx",
            "content": "export default function App() { return null; }",
            "overwrite": True,
        }, approval=True),
        "observation": observation(),
        "depends_on": ["edit"],
        "recovers": ["edit"],
    })
    payload["steps"][3]["depends_on"] = ["repair"]
    record = validate_trajectory(payload)
    assert record.steps[2].recovers == ["edit"]


def test_recovery_cannot_claim_to_recover_a_successful_or_future_step() -> None:
    payload = valid_payload()
    payload["steps"][1]["recovers"] = ["inspect"]
    with pytest.raises(ValidationError, match="only recover a failed"):
        validate_trajectory(payload)


@pytest.mark.parametrize("path", ["../secret", "/etc/passwd", "C:/secret"])
def test_file_tools_reject_unsafe_paths(path: str) -> None:
    with pytest.raises(ValidationError):
        ToolAction.model_validate(action("inspect_file", {"path": path}))


def test_mutations_require_explicit_approval_flag() -> None:
    with pytest.raises(ValidationError, match="approval_required"):
        ToolAction.model_validate(action("write_file", {"path": "src/a.py", "content": "x", "overwrite": False}))


def test_shell_commands_are_rejected() -> None:
    with pytest.raises(ValidationError, match="shell interpreters"):
        ToolAction.model_validate(action("run_command", {"argv": ["bash", "-c", "echo hi"], "shell": False}, approval=True))


def test_run_command_requires_argv_not_shell_string() -> None:
    with pytest.raises(ValidationError, match="argv array"):
        ToolAction.model_validate(action("run_command", {"argv": "npm test", "shell": True}, approval=True))


@pytest.mark.parametrize("executable", ["rm", "sudo", "mkfs", "shutdown", "dd"])
def test_run_command_rejects_destructive_executables(executable: str) -> None:
    with pytest.raises(ValidationError, match="prohibited"):
        ToolAction.model_validate(action("run_command", {"argv": [executable, "target"], "shell": False}, approval=True))


def test_run_command_requires_explicit_shell_false() -> None:
    with pytest.raises(ValidationError, match="explicitly declare shell=false"):
        ToolAction.model_validate(action("run_command", {"argv": ["npm", "test"]}, approval=True))


def test_dependency_must_reference_prior_step() -> None:
    payload = valid_payload()
    payload["steps"][0]["depends_on"] = ["edit"]
    with pytest.raises(ValidationError, match="unknown or future"):
        validate_trajectory(payload)


def test_duplicate_step_ids_are_rejected() -> None:
    payload = valid_payload()
    payload["steps"][1]["step_id"] = "inspect"
    with pytest.raises(ValidationError, match="duplicate step_id"):
        validate_trajectory(payload)


def test_failure_trajectory_does_not_need_success_verification() -> None:
    payload = valid_payload()
    payload["outcome"] = "failure"
    payload["verification"] = None
    record = validate_trajectory(payload)
    assert record.outcome == "failure"


def test_only_reviewed_licensed_data_is_accepted() -> None:
    payload = valid_payload()
    payload["human_reviewed"] = False
    with pytest.raises(ValidationError):
        validate_trajectory(payload)


def test_jsonl_preparation_audits_and_deduplicates(tmp_path: Path) -> None:
    source = tmp_path / "source.jsonl"
    output = tmp_path / "accepted.jsonl"
    row = json.dumps(valid_payload())
    source.write_text(row + "\n" + row + "\n" + "{bad json\n")
    report = prepare_trajectories(source, output)
    assert report["accepted"] == 1
    assert report["duplicates"] == 1
    assert report["rejected"] == 1
    assert len(output.read_text().splitlines()) == 1
