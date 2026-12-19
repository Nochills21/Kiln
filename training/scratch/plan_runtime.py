"""Deterministic multi-step orchestration over Kiln's audited read-only runtime.

Plans are proposals, never permissions. Every tool call still passes through
ToolRuntime.execute; this module adds ordering and task-state reporting only.
"""
from __future__ import annotations

import hashlib
import json
from typing import Any, Callable

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from training.scratch.tool_runtime import ToolRuntime

MAX_PLAN_BYTES = 256 * 1024
MAX_PLAN_STEPS = 12
MAX_PLAN_ID_CHARS = 128
READ_ONLY_TOOLS = frozenset({"inspect_file", "search_files"})


class StrictPlanModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class PlanStep(StrictPlanModel):
    step_id: str = Field(min_length=1, max_length=128)
    tool: str = Field(min_length=1, max_length=80)
    arguments: dict[str, Any] = Field(default_factory=dict)
    depends_on: list[str] = Field(default_factory=list, max_length=MAX_PLAN_STEPS)


class AgentPlan(StrictPlanModel):
    schema_version: str = Field(pattern=r"^kiln.agent-plan.v1$")
    plan_id: str = Field(min_length=1, max_length=MAX_PLAN_ID_CHARS)
    workspace_id: str = Field(min_length=1, max_length=128)
    session_id: str = Field(min_length=1, max_length=128)
    policy_id: str = Field(min_length=1, max_length=128)
    continue_on_error: bool = False
    steps: list[PlanStep] = Field(min_length=1, max_length=MAX_PLAN_STEPS)


def _canonical_json(value: Any) -> bytes:
    try:
        return json.dumps(
            value, sort_keys=True, ensure_ascii=False,
            separators=(",", ":"), allow_nan=False,
        ).encode("utf-8")
    except (TypeError, ValueError, RecursionError):
        raise ValueError("plan_must_be_finite_json") from None


def _parse_plan(raw: Any) -> tuple[AgentPlan, str]:
    if not isinstance(raw, dict):
        raise ValueError("plan_must_be_object")
    payload = _canonical_json(raw)
    if len(payload) > MAX_PLAN_BYTES:
        raise ValueError("plan_exceeds_size_limit")
    try:
        plan = AgentPlan.model_validate(raw)
    except ValidationError as exc:
        # Do not return input values or Pydantic's potentially sensitive
        # rejected-input fragments to the model or caller.
        codes = sorted({str(item.get("type", "invalid")) for item in exc.errors()})
        raise ValueError("invalid_plan:" + ",".join(codes[:12])) from None

    ids = [step.step_id for step in plan.steps]
    if len(ids) != len(set(ids)):
        raise ValueError("duplicate_step_id")
    known = set(ids)
    for step in plan.steps:
        if step.tool not in READ_ONLY_TOOLS:
            raise ValueError("tool_not_enabled_for_plans")
        if step.step_id in step.depends_on:
            raise ValueError("self_dependency")
        if len(step.depends_on) != len(set(step.depends_on)):
            raise ValueError("duplicate_dependency")
        if any(dependency not in known for dependency in step.depends_on):
            raise ValueError("unknown_dependency")
    return plan, hashlib.sha256(payload).hexdigest()


def _topological_order(plan: AgentPlan) -> list[str]:
    """Stable Kahn ordering: original plan order breaks all ties."""
    by_id = {step.step_id: step for step in plan.steps}
    remaining = {step.step_id: set(step.depends_on) for step in plan.steps}
    order: list[str] = []
    while remaining:
        ready = [step.step_id for step in plan.steps
                 if step.step_id in remaining and not remaining[step.step_id]]
        if not ready:
            raise ValueError("dependency_cycle")
        for step_id in ready:
            order.append(step_id)
            del remaining[step_id]
            for dependencies in remaining.values():
                dependencies.discard(step_id)
    return order


def execute_plan(
    runtime: ToolRuntime,
    raw_plan: Any,
    *,
    workspace_id: str,
    session_id: str,
    cancel_check: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    """Validate and execute a bounded plan through ToolRuntime only.

    Cancellation is host-supplied. It is checked between tool calls; it cannot
    interrupt a currently running filesystem read. Failed dependencies block
    descendants. continue_on_error permits independent branches to proceed.
    """
    try:
        plan, plan_hash = _parse_plan(raw_plan)
        order = _topological_order(plan)
    except ValueError as exc:
        return {
            "schema": "kiln.agent-plan-result.v1",
            "ok": False,
            "status": "invalid",
            "error": str(exc),
            "execution_performed": False,
            "steps": [],
        }

    if plan.workspace_id != workspace_id or plan.session_id != session_id:
        return {
            "schema": "kiln.agent-plan-result.v1",
            "plan_id": plan.plan_id,
            "ok": False,
            "status": "blocked",
            "error": "plan_identity_mismatch",
            "execution_performed": False,
            "steps": [],
        }
    if plan.policy_id != runtime.policy.policy_id:
        return {
            "schema": "kiln.agent-plan-result.v1",
            "plan_id": plan.plan_id,
            "ok": False,
            "status": "blocked",
            "error": "policy_identity_mismatch",
            "execution_performed": False,
            "steps": [],
        }

    by_id = {step.step_id: step for step in plan.steps}
    results: dict[str, dict[str, Any]] = {}
    trace: list[dict[str, Any]] = []
    halted = False
    cancelled = False
    any_executed = False
    audit_started = False
    try:
        runtime.audit.append("agent_plan.started", {
            "plan_id": plan.plan_id,
            "plan_sha256": plan_hash,
            "step_count": len(plan.steps),
            "workspace_id": plan.workspace_id,
            "session_id": plan.session_id,
            "policy_id": plan.policy_id,
        })
        audit_started = True
    except Exception:
        return {
            "schema": "kiln.agent-plan-result.v1",
            "plan_id": plan.plan_id,
            "ok": False,
            "status": "blocked",
            "error": "plan_audit_admission_failed",
            "execution_performed": False,
            "steps": [],
        }

    for step_id in order:
        step = by_id[step_id]
        if any(results.get(dep, {}).get("status") not in {"completed"} for dep in step.depends_on):
            results[step_id] = {"step_id": step_id, "status": "blocked",
                                "reason": "dependency_not_completed", "execution_performed": False}
            trace.append(results[step_id])
            continue
        if halted:
            results[step_id] = {"step_id": step_id, "status": "blocked",
                                "reason": "stopped_after_failure", "execution_performed": False}
            trace.append(results[step_id])
            continue
        try:
            should_cancel = cancel_check is not None and cancel_check() is True
        except Exception:
            should_cancel = True
        if should_cancel:
            cancelled = True
            results[step_id] = {"step_id": step_id, "status": "cancelled",
                                "reason": "host_cancellation", "execution_performed": False}
            trace.append(results[step_id])
            continue

        call = {
            "step_id": step.step_id,
            "tool": step.tool,
            "arguments": step.arguments,
            "approval_required": False,
        }
        tool_result = runtime.execute(call)
        any_executed = any_executed or tool_result.get("execution_performed") is True
        step_status = "completed" if tool_result.get("ok") is True else "failed"
        # Keep the tool result intact for the host/UI; the audit journal stores
        # only the hashes and bounded metadata generated by ToolRuntime.
        entry = {
            "step_id": step_id,
            "status": step_status,
            "tool_result": tool_result,
            "execution_performed": tool_result.get("execution_performed") is True,
        }
        results[step_id] = entry
        trace.append(entry)
        if step_status == "failed" and not plan.continue_on_error:
            halted = True

    if cancelled:
        final_status = "cancelled"
    elif all(item["status"] == "completed" for item in trace):
        final_status = "completed"
    elif any(item["status"] == "completed" for item in trace):
        final_status = "partial"
    elif any(item["status"] == "failed" for item in trace):
        final_status = "failed"
    else:
        final_status = "blocked"

    summary = {
        "plan_id": plan.plan_id,
        "plan_sha256": plan_hash,
        "status": final_status,
        "completed_steps": sum(item["status"] == "completed" for item in trace),
        "failed_steps": sum(item["status"] == "failed" for item in trace),
        "blocked_steps": sum(item["status"] == "blocked" for item in trace),
        "cancelled_steps": sum(item["status"] == "cancelled" for item in trace),
        "execution_performed": any_executed,
    }
    audit_status = "recorded"
    try:
        runtime.audit.append("agent_plan.finished", summary)
    except Exception:
        audit_status = "completion_write_failed"
    return {
        "schema": "kiln.agent-plan-result.v1",
        "plan_id": plan.plan_id,
        "ok": final_status == "completed",
        "status": final_status,
        "execution_performed": any_executed,
        "audit_status": audit_status,
        "steps": trace,
    }
