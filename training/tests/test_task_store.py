from __future__ import annotations

import json
import os
import sqlite3
import threading

import pytest

from training.scratch.task_store import (
    PersistentPlanStore,
    TaskConflictError,
    TaskLeaseError,
    TaskStoreError,
)


def make_plan():
    return {
        "schema_version": "kiln.agent-plan.v1",
        "plan_id": "recover-demo",
        "workspace_id": "workspace-a",
        "session_id": "session-a",
        "policy_id": "readonly-v1",
        "steps": [
            {"step_id": "inspect-a", "tool": "inspect_file",
             "arguments": {"path": "src/a.py"}, "depends_on": []},
            {"step_id": "inspect-b", "tool": "inspect_file",
             "arguments": {"path": "src/b.py"}, "depends_on": ["inspect-a"]},
        ],
    }


@pytest.fixture
def store(tmp_path):
    return PersistentPlanStore(tmp_path / "state" / "tasks.sqlite3")


def test_create_is_durable_and_idempotent_across_store_instances(tmp_path):
    path = tmp_path / "tasks.sqlite3"
    first = PersistentPlanStore(path)
    created = first.create_task(make_plan(), task_id="task-1", idempotency_key="request-1", now=10)
    reopened = PersistentPlanStore(path)
    same = reopened.create_task(make_plan(), task_id="different-id", idempotency_key="request-1", now=11)
    assert same["task_id"] == created["task_id"]
    assert same["status"] == "queued"
    assert [step["step_id"] for step in same["steps"]] == ["inspect-a", "inspect-b"]
    assert len(reopened.events("task-1")) == 1


def test_reusing_idempotency_key_with_different_plan_is_rejected(store):
    store.create_task(make_plan(), idempotency_key="request-1")
    changed = make_plan()
    changed["steps"][0]["arguments"]["path"] = "src/other.py"
    with pytest.raises(TaskConflictError, match="idempotency_key_payload_mismatch"):
        store.create_task(changed, idempotency_key="request-1")


def test_task_id_cannot_be_reused_for_different_payload(store):
    store.create_task(make_plan(), task_id="stable-task")
    changed = make_plan()
    changed["steps"][0]["arguments"]["path"] = "src/changed.py"
    with pytest.raises(TaskConflictError, match="task_id_payload_mismatch"):
        store.create_task(changed, task_id="stable-task")


def test_atomic_claim_excludes_another_live_worker(store):
    store.create_task(make_plan(), task_id="task-1", now=100)
    first = store.claim("task-1", "worker-a", lease_seconds=30, now=101)
    assert first["worker_id"] == "worker-a"
    assert first["status"] == "running"
    assert store.claim("task-1", "worker-a", now=102) is None
    assert store.claim("task-1", "worker-b", now=102) is None


def test_heartbeat_extends_only_the_owners_live_lease(store):
    store.create_task(make_plan(), task_id="task-1", now=100)
    store.claim("task-1", "worker-a", lease_seconds=10, now=101)
    assert store.heartbeat("task-1", "worker-a", lease_seconds=20, now=105) == 125
    with pytest.raises(TaskLeaseError):
        store.heartbeat("task-1", "worker-b", now=106)
    with pytest.raises(TaskLeaseError):
        store.heartbeat("task-1", "worker-a", now=126)


def test_recovery_preserves_completed_steps_and_marks_inflight_step_interrupted(store):
    store.create_task(make_plan(), task_id="task-1", now=100)
    store.claim("task-1", "worker-a", lease_seconds=10, now=101)
    store.start_step("task-1", "worker-a", "inspect-a", now=102)
    store.finish_step(
        "task-1", "worker-a", "inspect-a", "completed",
        result={"text": "sensitive file contents"}, execution_performed=True, now=103,
    )
    store.start_step("task-1", "worker-a", "inspect-b", now=104)

    recovered = store.recover_expired(now=112)
    assert recovered == ["task-1"]
    task = store.get_task("task-1")
    assert task["status"] == "queued"
    states = {step["step_id"]: step["state"] for step in task["steps"]}
    assert states == {"inspect-a": "completed", "inspect-b": "interrupted"}

    # The store retains only a digest of tool output, not the file contents.
    raw_db = (store.database).read_bytes()
    assert b"sensitive file contents" not in raw_db
    assert task["steps"][0]["result_sha256"]


def test_expired_worker_cannot_commit_and_new_worker_can_resume(store):
    store.create_task(make_plan(), task_id="task-1", now=100)
    store.claim("task-1", "worker-a", lease_seconds=5, now=101)
    store.start_step("task-1", "worker-a", "inspect-a", now=102)
    store.recover_expired(now=107)
    with pytest.raises(TaskLeaseError):
        store.finish_step("task-1", "worker-a", "inspect-a", "completed", now=108)

    store.claim("task-1", "worker-b", lease_seconds=30, now=109)
    started = store.start_step("task-1", "worker-b", "inspect-a", now=110)
    assert started["state"] == "running"
    store.finish_step("task-1", "worker-b", "inspect-a", "completed", now=111)
    store.start_step("task-1", "worker-b", "inspect-b", now=112)
    store.finish_step("task-1", "worker-b", "inspect-b", "completed", now=113)
    finished = store.finish_task("task-1", "worker-b", "completed", now=114)
    assert finished["status"] == "completed"
    assert [step["attempts"] for step in finished["steps"]] == [2, 1]


def test_completed_step_is_not_started_or_replayed(store):
    store.create_task(make_plan(), task_id="task-1", now=100)
    store.claim("task-1", "worker-a", now=101)
    store.start_step("task-1", "worker-a", "inspect-a", now=102)
    store.finish_step("task-1", "worker-a", "inspect-a", "completed", now=103)
    assert store.start_step("task-1", "worker-a", "inspect-a", now=104) == {
        "step_id": "inspect-a", "state": "completed", "already_completed": True,
    }


def test_task_cannot_be_completed_with_pending_steps(store):
    store.create_task(make_plan(), task_id="task-1", now=100)
    store.claim("task-1", "worker-a", now=101)
    with pytest.raises(TaskStoreError, match="cannot_complete_with_unfinished_steps"):
        store.finish_task("task-1", "worker-a", "completed", now=102)


def test_step_transitions_require_running_state_and_valid_lease(store):
    store.create_task(make_plan(), task_id="task-1", now=100)
    store.claim("task-1", "worker-a", now=101)
    with pytest.raises(TaskStoreError, match="step_not_running"):
        store.finish_step("task-1", "worker-a", "inspect-a", "completed", now=102)
    with pytest.raises(ValueError, match="invalid_terminal_step_state"):
        store.finish_step("task-1", "worker-a", "inspect-a", "running", now=102)


def test_events_are_ordered_and_metadata_only(store):
    store.create_task(make_plan(), task_id="task-1", now=100)
    store.claim("task-1", "worker-a", now=101)
    store.start_step("task-1", "worker-a", "inspect-a", now=102)
    store.finish_step(
        "task-1", "worker-a", "inspect-a", "failed",
        result={"body": "private body"}, error_code="read_failed", now=103,
    )
    events = store.events("task-1")
    assert [event["sequence"] for event in events] == [1, 2, 3, 4]
    assert events[-1]["details"]["result_sha256"]
    assert "private body" not in json.dumps(events)


def test_claims_are_serialized_between_threads(store):
    store.create_task(make_plan(), task_id="task-1", now=100)
    barrier = threading.Barrier(3)
    results = []

    def claim(worker):
        barrier.wait()
        results.append(store.claim("task-1", worker, now=101))

    threads = [
        threading.Thread(target=claim, args=("worker-a",)),
        threading.Thread(target=claim, args=("worker-b",)),
    ]
    for thread in threads:
        thread.start()
    barrier.wait()
    for thread in threads:
        thread.join()
    assert sum(result is not None for result in results) == 1


def test_database_symlink_is_rejected(tmp_path):
    target = tmp_path / "real.sqlite3"
    target.touch()
    link = tmp_path / "link.sqlite3"
    link.symlink_to(target)
    with pytest.raises(ValueError, match="cannot be a symlink"):
        PersistentPlanStore(link)


@pytest.mark.parametrize("value", ["", "../worker", "bad worker", "x" * 129])
def test_invalid_worker_ids_are_rejected(store, value):
    store.create_task(make_plan(), task_id="task-1")
    with pytest.raises(ValueError, match="invalid_worker_id"):
        store.claim("task-1", value)


def test_terminal_tasks_cannot_be_claimed_again(store):
    store.create_task(make_plan(), task_id="task-1", now=100)
    store.claim("task-1", "worker-a", now=101)
    for step_id in ["inspect-a", "inspect-b"]:
        store.start_step("task-1", "worker-a", step_id, now=102)
        store.finish_step("task-1", "worker-a", step_id, "completed", now=103)
    store.finish_task("task-1", "worker-a", "completed", now=104)
    assert store.claim("task-1", "worker-b", now=105) is None


def test_persisted_plan_hash_detects_database_tampering(store):
    store.create_task(make_plan(), task_id="task-1")
    with sqlite3.connect(store.database) as db:
        db.execute(
            "UPDATE tasks SET plan_json=? WHERE task_id=?",
            (json.dumps({**make_plan(), "plan_id": "tampered"}), "task-1"),
        )
    with pytest.raises(TaskStoreError, match="stored_plan_integrity_failure"):
        store.get_task("task-1")
