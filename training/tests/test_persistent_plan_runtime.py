from __future__ import annotations

import json
import time

import pytest

from training.scratch.persistent_plan_runtime import execute_persistent_plan
from training.scratch.runtime_governance import AuditJournal
from training.scratch.runtime_policy import RuntimePolicy
from training.scratch.task_store import PersistentPlanStore
from training.scratch.tool_registry import create_read_only_registry
from training.scratch.tool_runtime import ToolRuntime


def plan():
    return {
        "schema_version": "kiln.agent-plan.v1",
        "plan_id": "persistent-demo",
        "workspace_id": "workspace-1",
        "session_id": "session-1",
        "policy_id": "persistent-test-policy",
        "steps": [
            {"step_id": "first", "tool": "inspect_file",
             "arguments": {"path": "src/one.py"}, "depends_on": []},
            {"step_id": "second", "tool": "inspect_file",
             "arguments": {"path": "src/two.py"}, "depends_on": ["first"]},
        ],
    }


@pytest.fixture
def host(tmp_path):
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "one.py").write_text("one", encoding="utf-8")
    (tmp_path / "src" / "two.py").write_text("two", encoding="utf-8")
    registry, reader = create_read_only_registry(tmp_path, readable_roots=["src"])
    audit = AuditJournal(tmp_path / "state" / "audit.jsonl")
    policy = RuntimePolicy(
        policy_id="persistent-test-policy",
        allowed_tools=["inspect_file", "search_files"],
        readable_roots=["src"],
    )
    runtime = ToolRuntime(registry, policy, audit)
    store = PersistentPlanStore(tmp_path / "state" / "tasks.sqlite3")
    yield runtime, store, audit
    audit.close()
    reader.close()


def call_ids(audit):
    return [
        json.loads(line)["details"]["step_id"]
        for line in audit.path.read_text(encoding="utf-8").splitlines()
        if json.loads(line)["event_type"] == "tool.call_received"
    ]


def test_persistent_plan_executes_and_checkpoints_each_step(host):
    runtime, store, audit = host
    created = store.create_task(plan(), task_id="task-1")
    result = execute_persistent_plan(
        runtime, store, "task-1", "worker-a",
        workspace_id="workspace-1", session_id="session-1",
    )
    assert result["status"] == "completed"
    assert result["task_status"] == "completed"
    assert call_ids(audit) == ["first", "second"]
    persisted = store.get_task(created["task_id"])
    assert [step["state"] for step in persisted["steps"]] == ["completed", "completed"]
    assert all(step["result_sha256"] for step in persisted["steps"])


def test_resume_skips_completed_step_and_replays_only_interrupted_read(host):
    runtime, store, audit = host
    store.create_task(plan(), task_id="task-1")
    now = time.time()
    store.claim("task-1", "worker-old", lease_seconds=5, now=now - 20)
    store.start_step("task-1", "worker-old", "first", now=now - 19)
    store.finish_step("task-1", "worker-old", "first", "completed", now=now - 18)
    store.start_step("task-1", "worker-old", "second", now=now - 17)
    assert store.recover_expired(now=now) == ["task-1"]

    result = execute_persistent_plan(
        runtime, store, "task-1", "worker-new",
        workspace_id="workspace-1", session_id="session-1",
    )
    assert result["status"] == "completed"
    assert result["steps"][0]["resumed_from_checkpoint"] is True
    assert call_ids(audit) == ["second"]
    assert [step["attempts"] for step in store.get_task("task-1")["steps"]] == [1, 2]


def test_persistent_plan_fails_closed_on_identity_mismatch(host):
    runtime, store, audit = host
    store.create_task(plan(), task_id="task-1")
    result = execute_persistent_plan(
        runtime, store, "task-1", "worker-a",
        workspace_id="other-workspace", session_id="session-1",
    )
    assert result["error"] == "task_identity_mismatch"
    assert store.get_task("task-1")["status"] == "queued"
    assert call_ids(audit) == []


def test_persistent_plan_does_not_run_when_another_worker_holds_lease(host):
    runtime, store, audit = host
    store.create_task(plan(), task_id="task-1")
    store.claim("task-1", "worker-a", lease_seconds=100)
    result = execute_persistent_plan(
        runtime, store, "task-1", "worker-b",
        workspace_id="workspace-1", session_id="session-1",
    )
    assert result["error"] == "task_not_claimable"
    assert call_ids(audit) == []


def test_persistent_plan_failure_blocks_dependent_steps(host):
    runtime, store, audit = host
    broken = plan()
    broken["steps"][0]["arguments"]["path"] = "src/missing.py"
    store.create_task(broken, task_id="task-1")
    result = execute_persistent_plan(
        runtime, store, "task-1", "worker-a",
        workspace_id="workspace-1", session_id="session-1",
    )
    assert result["status"] == "failed"
    states = {step["step_id"]: step["state"] for step in store.get_task("task-1")["steps"]}
    assert states == {"first": "failed", "second": "blocked"}
    assert call_ids(audit) == ["first"]


def test_persistent_plan_host_cancellation_is_checkpointed(host):
    runtime, store, audit = host
    store.create_task(plan(), task_id="task-1")
    result = execute_persistent_plan(
        runtime, store, "task-1", "worker-a",
        workspace_id="workspace-1", session_id="session-1",
        cancel_check=lambda: True,
    )
    assert result["status"] == "cancelled"
    assert store.get_task("task-1")["status"] == "cancelled"
    assert all(step["state"] == "cancelled" for step in store.get_task("task-1")["steps"])
    assert call_ids(audit) == []


def test_persistent_plan_terminal_task_cannot_be_replayed(host):
    runtime, store, audit = host
    store.create_task(plan(), task_id="task-1")
    first = execute_persistent_plan(
        runtime, store, "task-1", "worker-a",
        workspace_id="workspace-1", session_id="session-1",
    )
    second = execute_persistent_plan(
        runtime, store, "task-1", "worker-b",
        workspace_id="workspace-1", session_id="session-1",
    )
    assert first["status"] == "completed"
    assert second["status"] == "completed"
    assert second["error"] == "task_not_claimable"
    assert call_ids(audit) == ["first", "second"]
