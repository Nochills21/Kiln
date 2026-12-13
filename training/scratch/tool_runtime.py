"""Audited host dispatcher for Kiln's currently enabled read-only tools.

This layer connects the typed registry, host policy and durable audit journal.
It deliberately exposes no mutating executor, command runner or browser.
"""
from __future__ import annotations

from typing import Any

from training.scratch.runtime_policy import RuntimePolicy, action_approval_digest
from training.scratch.tool_registry import ToolRegistry
from training.scratch.runtime_governance import AuditJournal


class ToolRuntime:
    """Run registry-approved read-only calls with fail-closed audit admission.

    A durable call-received event must be written before dispatch. Completion
    events contain hashes and metadata only; file contents and arguments are
    never copied into the audit journal.
    """

    def __init__(self, registry: ToolRegistry, policy: RuntimePolicy, audit: AuditJournal):
        self.registry = registry
        self.policy = policy if isinstance(policy, RuntimePolicy) else RuntimePolicy.model_validate(policy)
        self.audit = audit
        if not set(registry.names).issubset({"inspect_file", "search_files"}):
            raise ValueError("this runtime version only permits built-in read-only tools")

    @staticmethod
    def _identity(call: Any) -> tuple[str, str | None, str | None]:
        if not isinstance(call, dict):
            return "", None, None
        step_id = call.get("step_id")
        tool = call.get("tool")
        step = step_id if isinstance(step_id, str) else ""
        name = tool if isinstance(tool, str) else None
        try:
            digest = action_approval_digest(call)
        except (TypeError, ValueError):
            digest = None
        return step, name, digest

    def execute(self, call: Any) -> dict[str, Any]:
        """Audit, authorize and dispatch one read-only call.

        If the journal cannot record admission, the handler is never invoked.
        If completion logging fails after a read, the result explicitly reports
        that execution happened but audit completion could not be persisted.
        """
        step_id, tool, action_hash = self._identity(call)
        admission = {
            "step_id": step_id[:128],
            "tool": tool[:80] if tool else None,
            "action_sha256": action_hash,
        }
        try:
            self.audit.append("tool.call_received", admission)
        except Exception:
            return {
                "schema": "kiln.tool-result.v1",
                "step_id": step_id,
                "tool": tool,
                "ok": False,
                "status": "audit_unavailable",
                "output": {"error": "durable audit admission failed; tool was not executed"},
                "execution_performed": False,
            }

        try:
            result = self.registry.execute(call, policy=self.policy)
        except Exception as exc:
            result = {
                "schema": "kiln.tool-result.v1",
                "step_id": step_id,
                "tool": tool,
                "ok": False,
                "status": "runtime_error",
                "output": {"error": f"{type(exc).__name__}: {str(exc)[:300]}"},
            }

        status = result.get("status", "unknown")
        if status == "policy_denied":
            event = "tool.policy_denied"
        elif result.get("ok") is True:
            event = "tool.completed"
        else:
            event = "tool.failed"
        details = {
            "step_id": step_id[:128],
            "tool": tool[:80] if tool else None,
            "action_sha256": action_hash,
            "status": str(status)[:80],
            "ok": result.get("ok") is True,
            "result_sha256": result.get("result_sha256"),
            "duration_ms": result.get("duration_ms"),
        }
        try:
            self.audit.append(event, details)
            result["audit_status"] = "recorded"
        except Exception:
            result["audit_status"] = "completion_write_failed"
            result["execution_performed"] = result.get("execution_performed") is True
            result["audit_warning"] = "tool ran, but its completion event could not be persisted"
        else:
            result["execution_performed"] = result.get("execution_performed") is True
        return result
