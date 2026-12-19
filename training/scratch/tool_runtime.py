"""Audited host dispatcher for Kiln's currently enabled read-only tools.

This layer connects the typed registry, host policy and durable audit journal.
It deliberately exposes no mutating executor, command runner or browser.
"""
from __future__ import annotations

import hashlib
import json
from typing import Any

from training.scratch.runtime_policy import RuntimePolicy
from training.scratch.tool_registry import ToolRegistry
from training.scratch.runtime_governance import AuditJournal

MAX_CALL_BYTES = 256 * 1024
MAX_STEP_ID_CHARS = 128
MAX_TOOL_NAME_CHARS = 80


class ToolRuntime:
    """Run registry-approved read-only calls with fail-closed audit admission.

    Calls are size-checked before hashing or schema validation. Audit records
    contain bounded identifiers, status and hashes only, never raw arguments
    or file contents.
    """

    def __init__(
        self,
        registry: ToolRegistry,
        policy: RuntimePolicy,
        audit: AuditJournal,
        *,
        max_call_bytes: int = MAX_CALL_BYTES,
    ):
        if not 1024 <= max_call_bytes <= MAX_CALL_BYTES:
            raise ValueError(f"max_call_bytes must be between 1024 and {MAX_CALL_BYTES}")
        if not set(registry.names).issubset({"inspect_file", "search_files"}):
            raise ValueError("this runtime version only permits built-in read-only tools")
        source_policy = policy if isinstance(policy, RuntimePolicy) else RuntimePolicy.model_validate(policy)
        self.policy = source_policy.model_copy(deep=True)
        self.registry = registry
        self.registry.freeze()
        self.audit = audit
        self.max_call_bytes = max_call_bytes

    def _validate_envelope(self, call: Any) -> tuple[dict[str, Any], str]:
        if not isinstance(call, dict):
            raise ValueError("call_must_be_object")
        if set(call) - {"step_id", "tool", "arguments", "approval_required"}:
            raise ValueError("unknown_envelope_fields")
        step_id = call.get("step_id")
        tool = call.get("tool")
        arguments = call.get("arguments", {})
        approval = call.get("approval_required", False)
        if not isinstance(step_id, str) or not step_id.strip() or len(step_id) > MAX_STEP_ID_CHARS:
            raise ValueError("invalid_step_id")
        if not isinstance(tool, str) or not tool.strip() or len(tool) > MAX_TOOL_NAME_CHARS:
            raise ValueError("invalid_tool_name")
        if not isinstance(arguments, dict):
            raise ValueError("arguments_must_be_object")
        if type(approval) is not bool:
            raise ValueError("approval_required_must_be_boolean")
        try:
            payload = json.dumps(
                call,
                sort_keys=True,
                ensure_ascii=False,
                separators=(",", ":"),
                allow_nan=False,
            ).encode("utf-8")
        except (TypeError, ValueError, RecursionError):
            raise ValueError("call_must_be_finite_json") from None
        if len(payload) > self.max_call_bytes:
            raise ValueError("call_exceeds_size_limit")
        canonical = json.dumps(
            call,
            sort_keys=True,
            ensure_ascii=False,
            separators=(",", ":"),
            allow_nan=False,
        )
        return call, hashlib.sha256(canonical.encode("utf-8")).hexdigest()

    @staticmethod
    def _safe_identity(call: Any) -> tuple[str, str | None]:
        if not isinstance(call, dict):
            return "", None
        step_id = call.get("step_id")
        tool = call.get("tool")
        safe_step = step_id[:MAX_STEP_ID_CHARS] if isinstance(step_id, str) else ""
        safe_tool = tool[:MAX_TOOL_NAME_CHARS] if isinstance(tool, str) else None
        return safe_step, safe_tool

    def _append_completion(
        self,
        *,
        step_id: str,
        tool: str | None,
        action_hash: str | None,
        event: str,
        result: dict[str, Any],
    ) -> None:
        details = {
            "step_id": step_id,
            "tool": tool,
            "action_sha256": action_hash,
            "status": str(result.get("status", "unknown"))[:80],
            "ok": result.get("ok") is True,
            "execution_performed": result.get("execution_performed") is True,
            "result_sha256": result.get("result_sha256"),
            "duration_ms": result.get("duration_ms"),
        }
        self.audit.append(event, details)

    def execute(self, call: Any) -> dict[str, Any]:
        """Audit, validate, authorize and dispatch one read-only call."""
        step_id, tool = self._safe_identity(call)
        action_hash: str | None = None
        rejection: str | None = None
        try:
            normalized, action_hash = self._validate_envelope(call)
        except ValueError as exc:
            normalized = None
            rejection = str(exc)

        admission = {
            "step_id": step_id,
            "tool": tool,
            "action_sha256": action_hash,
            "rejection": rejection,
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
                "audit_status": "admission_write_failed",
            }

        if rejection is not None:
            result = {
                "schema": "kiln.tool-result.v1",
                "step_id": step_id,
                "tool": tool,
                "ok": False,
                "status": "invalid_call",
                "output": {"error": rejection},
                "execution_performed": False,
            }
            try:
                self._append_completion(
                    step_id=step_id,
                    tool=tool,
                    action_hash=None,
                    event="tool.rejected",
                    result=result,
                )
                result["audit_status"] = "recorded"
            except Exception:
                result["audit_status"] = "completion_write_failed"
            return result

        try:
            result = self.registry.execute(normalized, policy=self.policy)
        except Exception:
            result = {
                "schema": "kiln.tool-result.v1",
                "step_id": step_id,
                "tool": tool,
                "ok": False,
                "status": "runtime_error",
                "output": {"error": "tool runtime failed"},
                "execution_performed": False,
            }

        status = result.get("status", "unknown")
        if status == "policy_denied":
            event = "tool.policy_denied"
        elif status in {"invalid_call", "invalid_arguments"}:
            event = "tool.rejected"
        elif result.get("ok") is True:
            event = "tool.completed"
        else:
            event = "tool.failed"
        try:
            self._append_completion(
                step_id=step_id,
                tool=tool,
                action_hash=action_hash,
                event=event,
                result=result,
            )
            result["audit_status"] = "recorded"
        except Exception:
            result["audit_status"] = "completion_write_failed"
            result["audit_warning"] = "tool result exists, but its completion event could not be persisted"
        return result
