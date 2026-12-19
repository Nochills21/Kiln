"""Resume persistent plans through Kiln's audited read-only tool runtime."""
from __future__ import annotations

from typing import Any, Callable

from training.scratch.plan_runtime import _parse_plan, _topological_order
from training.scratch.task_store import (
    PersistentPlanStore,
    TaskLeaseError,
    TaskStoreError,
)
from training.scratch.tool_runtime import ToolRuntime


def execute_persistent_plan(
    runtime: ToolRuntime,
    store: PersistentPlanStore,
    task_id: str,
    worker_id: str,
    *,
    workspace_id: str,
    session_id: str,
    lease_seconds: int = 120,
    cancel_check: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    """Claim, execute and checkpoint one durable task attempt.

    Only read-only plan tools are currently supported. Completed steps are
    skipped on resume. A crash after a read executes but before its checkpoint
    commits can cause that one read to run again (at-least-once for in-flight
    reads); no mutating operation is eligible for this runtime.
    """
    task = store.get_task(task_id)
    if task is None:
        return {"ok": False, "status": "not_found", "task_id": task_id,
                "execution_performed": False, "steps": []}
    if task["workspace_id"] != workspace_id or task["session_id"] != session_id:
        return {"ok": False, "status": "blocked", "task_id": task_id,
                "error": "task_identity_mismatch", "execution_performed": False, "steps": []}
    if task["policy_id"] != runtime.policy.policy_id:
        return {"ok": False, "status": "blocked", "task_id": task_id,
                "error": "policy_identity_mismatch", "execution_performed": False, "steps": []}

    try:
        claimed = store.claim(task_id, worker_id, lease_seconds=lease_seconds)
    except (TaskLeaseError, TaskStoreError):
        return {"ok": False, "status": "blocked", "task_id": task_id,
                "error": "task_claim_failed", "execution_performed": False, "steps": []}
    if claimed is None:
        current = store.get_task(task_id)
        status = current["status"] if current else "not_found"
        return {"ok": False, "status": status, "task_id": task_id,
                "error": "task_not_claimable", "execution_performed": False, "steps": []}

    plan, _ = _parse_plan(claimed["plan"])
    order = _topological_order(plan)
    definitions = {step.step_id: step for step in plan.steps}
    states = {step["step_id"]: step["state"] for step in claimed["steps"]}
    trace: list[dict[str, Any]] = []
    executed = False
    cancelled = False
    halted = False

    for step_id in order:
        step = definitions[step_id]
        state = states.get(step_id, "pending")
        if state == "completed":
            trace.append({
                "step_id": step_id, "status": "completed",
                "resumed_from_checkpoint": True, "execution_performed": False,
            })
            continue
        if cancelled and state in {"pending", "interrupted"}:
            try:
                store.heartbeat(task_id, worker_id, lease_seconds=lease_seconds)
                store.start_step(task_id, worker_id, step_id)
                store.finish_step(task_id, worker_id, step_id, "cancelled",
                                  error_code="host_cancellation")
            except (TaskLeaseError, TaskStoreError):
                return {"ok": False, "status": "lease_lost", "task_id": task_id,
                        "execution_performed": executed, "steps": trace}
            states[step_id] = "cancelled"
            trace.append({"step_id": step_id, "status": "cancelled",
                          "execution_performed": False})
            continue
        if state in {"failed", "blocked", "cancelled"}:
            trace.append({
                "step_id": step_id, "status": state,
                "resumed_from_checkpoint": True, "execution_performed": False,
            })
            if state == "failed" and not plan.continue_on_error:
                halted = True
            if state == "cancelled":
                cancelled = True
            continue

        dependencies_ok = all(states.get(dep) == "completed" for dep in step.depends_on)
        if halted or not dependencies_ok:
            try:
                store.heartbeat(task_id, worker_id, lease_seconds=lease_seconds)
                store.start_step(task_id, worker_id, step_id)
                store.finish_step(task_id, worker_id, step_id, "blocked",
                                  error_code="dependency_or_plan_blocked")
            except (TaskLeaseError, TaskStoreError):
                return {"ok": False, "status": "lease_lost", "task_id": task_id,
                        "execution_performed": executed, "steps": trace}
            states[step_id] = "blocked"
            trace.append({"step_id": step_id, "status": "blocked",
                          "execution_performed": False})
            continue

        try:
            should_cancel = cancel_check is not None and cancel_check() is True
        except Exception:
            should_cancel = True
        if should_cancel:
            cancelled = True
            try:
                store.heartbeat(task_id, worker_id, lease_seconds=lease_seconds)
                store.start_step(task_id, worker_id, step_id)
                store.finish_step(task_id, worker_id, step_id, "cancelled",
                                  error_code="host_cancellation")
            except (TaskLeaseError, TaskStoreError):
                return {"ok": False, "status": "lease_lost", "task_id": task_id,
                        "execution_performed": executed, "steps": trace}
            states[step_id] = "cancelled"
            trace.append({"step_id": step_id, "status": "cancelled",
                          "execution_performed": False})
            # Remaining unstarted work is marked cancelled on subsequent loop iterations.
            continue

        try:
            store.heartbeat(task_id, worker_id, lease_seconds=lease_seconds)
            started = store.start_step(task_id, worker_id, step_id)
            if started.get("already_completed"):
                states[step_id] = "completed"
                trace.append({"step_id": step_id, "status": "completed",
                              "resumed_from_checkpoint": True, "execution_performed": False})
                continue
        except (TaskLeaseError, TaskStoreError):
            return {"ok": False, "status": "lease_lost", "task_id": task_id,
                    "execution_performed": executed, "steps": trace}

        call = {
            "step_id": step.step_id,
            "tool": step.tool,
            "arguments": step.arguments,
            "approval_required": False,
        }
        try:
            result = runtime.execute(call)
        except Exception:
            result = {"ok": False, "error": "runtime_exception", "execution_performed": False}
        did_execute = result.get("execution_performed") is True
        executed = executed or did_execute
        step_state = "completed" if result.get("ok") is True else "failed"
        error_code = None if step_state == "completed" else str(result.get("error") or "tool_failed")
        try:
            store.finish_step(
                task_id, worker_id, step_id, step_state, result=result,
                error_code=error_code, execution_performed=did_execute,
            )
        except (TaskLeaseError, TaskStoreError):
            return {"ok": False, "status": "lease_lost", "task_id": task_id,
                    "execution_performed": executed, "steps": trace}
        states[step_id] = step_state
        trace.append({
            "step_id": step_id,
            "status": step_state,
            "tool_result": result,
            "execution_performed": did_execute,
        })
        if step_state == "failed" and not plan.continue_on_error:
            halted = True

    if cancelled:
        final_status = "cancelled"
    elif all(states.get(step_id) == "completed" for step_id in order):
        final_status = "completed"
    elif any(states.get(step_id) == "completed" for step_id in order):
        final_status = "partial"
    elif any(states.get(step_id) == "failed" for step_id in order):
        final_status = "failed"
    else:
        final_status = "blocked"

    try:
        final_task = store.finish_task(task_id, worker_id, final_status)
    except (TaskLeaseError, TaskStoreError):
        return {"ok": False, "status": "lease_lost", "task_id": task_id,
                "execution_performed": executed, "steps": trace}
    return {
        "ok": final_status == "completed",
        "status": final_status,
        "task_id": task_id,
        "task_status": final_task.get("status"),
        "execution_performed": executed,
        "steps": trace,
    }
