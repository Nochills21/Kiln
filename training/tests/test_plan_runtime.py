from __future__ import annotations

import json

import pytest

from training.scratch.plan_runtime import execute_plan
from training.scratch.runtime_governance import AuditJournal
from training.scratch.runtime_policy import RuntimePolicy
from training.scratch.tool_registry import create_read_only_registry
from training.scratch.tool_runtime import ToolRuntime


@pytest.fixture
def host(tmp_path):
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "one.py").write_text("alpha\n", encoding="utf-8")
    (tmp_path / "src" / "two.py").write_text("beta\n", encoding="utf-8")
    registry, reader = create_read_only_registry(tmp_path, readable_roots=["src"])
    audit = AuditJournal(tmp_path / "state" / "audit.jsonl")
    policy = RuntimePolicy(
        policy_id="plan-test-policy",
        allowed_tools=["inspect_file", "search_files"],
        readable_roots=["src"],
    )
    runtime = ToolRuntime(registry, policy, audit)
    yield runtime, audit
    audit.close()
    reader.close()


def plan(steps, **overrides):
    value = {
        "schema_version": "kiln.agent-plan.v1",
        "plan_id": "plan-001",
        "workspace_id": "workspace-1",
        "session_id": "session-1",
        "policy_id": "plan-test-policy",
        "steps": steps,
    }
    value.update(overrides)
    return value


def read_step(step_id, path, depends_on=None):
    return {
        "step_id": step_id,
        "tool": "inspect_file",
        "arguments": {"path": path},
        "depends_on": depends_on or [],
    }


def tool_call_ids(audit):
    return [
        json.loads(line)["details"]["step_id"]
        for line in audit.path.read_text(encoding="utf-8").splitlines()
        if json.loads(line)["event_type"] == "tool.call_received"
    ]


def test_plan_runs_in_stable_dependency_order_and_records_plan_events(host):
    runtime, audit = host
    result = execute_plan(
        runtime,
        plan([
            read_step("second", "src/two.py", ["first"]),
            read_step("first", "src/one.py"),
        ]),
        workspace_id="workspace-1",
        session_id="session-1",
    )
    assert result["status"] == "completed"
    assert result["ok"] is True
    assert [item["step_id"] for item in result["steps"]] == ["first", "second"]
    assert tool_call_ids(audit) == ["first", "second"]
    events = [json.loads(line)["event_type"] for line in audit.path.read_text().splitlines()]
    assert events[0] == "agent_plan.started"
    assert events[-1] == "agent_plan.finished"
    assert audit.verify()["ok"] is True


def test_default_failure_stops_plan_and_blocks_remaining_steps(host):
    runtime, audit = host
    result = execute_plan(
        runtime,
        plan([
            read_step("bad", "src/missing.py"),
            read_step("later", "src/one.py"),
        ]),
        workspace_id="workspace-1",
        session_id="session-1",
    )
    assert result["status"] == "failed"
    assert result["steps"][0]["status"] == "failed"
    assert result["steps"][1]["status"] == "blocked"
    assert tool_call_ids(audit) == ["bad"]


def test_continue_on_error_runs_independent_branch_but_blocks_dependents(host):
    runtime, audit = host
    result = execute_plan(
        runtime,
        plan([
            read_step("bad", "src/missing.py"),
            read_step("dependent", "src/one.py", ["bad"]),
            read_step("independent", "src/two.py"),
        ], continue_on_error=True),
        workspace_id="workspace-1",
        session_id="session-1",
    )
    assert result["status"] == "partial"
    states = {item["step_id"]: item["status"] for item in result["steps"]}
    assert states == {"bad": "failed", "dependent": "blocked", "independent": "completed"}
    assert tool_call_ids(audit) == ["bad", "independent"]


@pytest.mark.parametrize(("steps", "error"), [
    ([read_step("same", "src/one.py"), read_step("same", "src/two.py")], "duplicate_step_id"),
    ([read_step("a", "src/one.py", ["missing"])], "unknown_dependency"),
    ([read_step("a", "src/one.py", ["b"]), read_step("b", "src/two.py", ["a"])], "dependency_cycle"),
    ([{"step_id": "x", "tool": "run_command", "arguments": {"argv": ["echo"]}}], "tool_not_enabled_for_plans"),
])
def test_invalid_plans_never_start_or_execute(host, steps, error):
    runtime, audit = host
    result = execute_plan(runtime, plan(steps), workspace_id="workspace-1", session_id="session-1")
    assert result["status"] == "invalid"
    assert result["error"] == error
    assert result["execution_performed"] is False
    assert audit.verify()["records"] == 0


def test_workspace_session_and_policy_are_bound_before_execution(host):
    runtime, audit = host
    value = plan([read_step("one", "src/one.py")])
    result = execute_plan(runtime, value, workspace_id="other", session_id="session-1")
    assert result["status"] == "blocked"
    assert result["error"] == "plan_identity_mismatch"
    assert audit.verify()["records"] == 0

    value["workspace_id"] = "workspace-1"
    value["policy_id"] = "different-policy"
    result = execute_plan(runtime, value, workspace_id="workspace-1", session_id="session-1")
    assert result["error"] == "policy_identity_mismatch"
    assert audit.verify()["records"] == 0


def test_host_cancellation_prevents_dispatch_and_marks_remaining_steps(host):
    runtime, audit = host
    result = execute_plan(
        runtime,
        plan([read_step("one", "src/one.py"), read_step("two", "src/two.py")]),
        workspace_id="workspace-1",
        session_id="session-1",
        cancel_check=lambda: True,
    )
    assert result["status"] == "cancelled"
    assert all(item["status"] == "cancelled" for item in result["steps"])
    assert result["execution_performed"] is False
    assert tool_call_ids(audit) == []


def test_cancel_callback_exception_fails_closed(host):
    runtime, audit = host

    def broken_cancel_check():
        raise RuntimeError("host cancellation source unavailable")

    result = execute_plan(
        runtime,
        plan([read_step("one", "src/one.py")]),
        workspace_id="workspace-1",
        session_id="session-1",
        cancel_check=broken_cancel_check,
    )
    assert result["status"] == "cancelled"
    assert result["steps"][0]["execution_performed"] is False
    assert tool_call_ids(audit) == []


def test_plan_audit_admission_failure_prevents_every_tool_call(tmp_path):
    class BrokenAudit:
        def append(self, *_args, **_kwargs):
            raise OSError("disk unavailable")

    (tmp_path / "src").mkdir()
    registry, reader = create_read_only_registry(tmp_path, readable_roots=["src"])
    policy = RuntimePolicy(
        policy_id="plan-test-policy",
        allowed_tools=["inspect_file"],
        readable_roots=["src"],
    )
    runtime = ToolRuntime(registry, policy, BrokenAudit())
    try:
        result = execute_plan(
            runtime,
            plan([read_step("one", "src/one.py")]),
            workspace_id="workspace-1",
            session_id="session-1",
        )
        assert result["status"] == "blocked"
        assert result["error"] == "plan_audit_admission_failed"
        assert result["execution_performed"] is False
    finally:
        reader.close()


def test_plan_size_and_step_count_are_bounded(host):
    runtime, audit = host
    too_many = [read_step(f"s{i}", "src/one.py") for i in range(13)]
    result = execute_plan(runtime, plan(too_many), workspace_id="workspace-1", session_id="session-1")
    assert result["status"] == "invalid"
    assert result["execution_performed"] is False
    assert audit.verify()["records"] == 0

    oversized = plan([read_step("one", "src/" + "x" * 300_000)])
    result = execute_plan(runtime, oversized, workspace_id="workspace-1", session_id="session-1")
    assert result["status"] == "invalid"
    assert result["error"] == "plan_exceeds_size_limit"
    assert audit.verify()["records"] == 0
