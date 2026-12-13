"""Fail-closed runtime authorization decisions for proposed Kiln tool calls.

This module makes policy decisions only. It never reads/writes workspace files,
launches commands, opens browsers, or executes model-produced content.
"""
from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit
import hashlib
import json

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from training.schemas.tool_trajectory import ALLOWED_TOOLS, MUTATING_TOOLS, ToolAction
from training.schemas.trajectory import validate_relative_path


class RuntimePolicy(BaseModel):
    """Trusted host-owned policy. Empty allowlists deny access by default."""

    model_config = ConfigDict(extra="forbid")

    policy_id: str = Field(min_length=1, max_length=120)
    allowed_tools: list[str] = Field(default_factory=list)
    readable_roots: list[str] = Field(default_factory=list)
    writable_roots: list[str] = Field(default_factory=list)
    allowed_argv: list[list[str]] = Field(default_factory=list)
    allowed_browser_hosts: list[str] = Field(default_factory=list)
    require_approval_for: list[str] = Field(default_factory=lambda: sorted(MUTATING_TOOLS | {"verify"}))
    max_actions: int = Field(default=16, ge=1, le=128)
    max_argument_chars: int = Field(default=200_000, ge=1, le=1_000_000)
    allow_http: bool = False

    @field_validator("allowed_tools")
    @classmethod
    def known_tools(cls, values: list[str]) -> list[str]:
        if len(values) != len(set(values)) or any(value not in ALLOWED_TOOLS for value in values):
            raise ValueError("allowed_tools must contain unique known Kiln tool names")
        return values

    @field_validator("require_approval_for")
    @classmethod
    def known_approval_tools(cls, values: list[str]) -> list[str]:
        if len(values) != len(set(values)) or any(value not in ALLOWED_TOOLS for value in values):
            raise ValueError("require_approval_for must contain unique known tool names")
        return values

    @field_validator("readable_roots", "writable_roots")
    @classmethod
    def safe_roots(cls, values: list[str]) -> list[str]:
        normalized = [validate_relative_path(value).rstrip("/") for value in values]
        if len(normalized) != len(set(normalized)):
            raise ValueError("policy roots must be unique")
        return normalized

    @field_validator("allowed_argv")
    @classmethod
    def valid_commands(cls, values: list[list[str]]) -> list[list[str]]:
        if any(not command or any(not isinstance(arg, str) or not arg for arg in command) for command in values):
            raise ValueError("allowed_argv entries must be non-empty exact argv arrays")
        if len({tuple(command) for command in values}) != len(values):
            raise ValueError("allowed_argv entries must be unique")
        return values

    @field_validator("allowed_browser_hosts")
    @classmethod
    def normalized_hosts(cls, values: list[str]) -> list[str]:
        result = [value.strip().lower().rstrip(".") for value in values]
        if any(not value or "/" in value or ":" in value or "@" in value for value in result):
            raise ValueError("browser host entries must be bare hostnames")
        if len(result) != len(set(result)):
            raise ValueError("browser host entries must be unique")
        return result


def _within(path: str, roots: list[str]) -> bool:
    normalized = validate_relative_path(path).rstrip("/")
    return any(root == "." or normalized == root or normalized.startswith(root + "/") for root in roots)


def _serialized_size(value: Any) -> int:
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")))


def action_approval_digest(action: dict[str, Any]) -> str:
    """Hash the complete proposed action for one-time host-side consent binding."""
    canonical = json.dumps(action, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _browser_host_allowed(url: str, policy: RuntimePolicy) -> bool:
    try:
        parsed = urlsplit(url)
        if parsed.scheme not in ({"http", "https"} if policy.allow_http else {"https"}):
            return False
        if not parsed.hostname or parsed.username is not None or parsed.password is not None:
            return False
        if parsed.port not in (None, 443 if parsed.scheme == "https" else 80):
            return False
        return parsed.hostname.lower().rstrip(".") in policy.allowed_browser_hosts
    except ValueError:
        return False


def authorize_plan(
    plan: Any,
    policy: RuntimePolicy | dict[str, Any],
    *,
    approved_action_hashes: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Return a fail-closed decision for each action; execute nothing.

    approved_action_hashes must come from trusted host consent state. Never
    populate them from model output or a user-editable plan payload.
    """
    if not isinstance(policy, RuntimePolicy):
        policy = RuntimePolicy.model_validate(policy)
    grants = approved_action_hashes or {}
    if not isinstance(plan, dict) or not isinstance(plan.get("actions"), list):
        return {"policy_id": policy.policy_id, "allowed": False, "decisions": [], "errors": ["plan.actions must be an array"], "execution_performed": False}
    actions = plan["actions"]
    errors: list[str] = []
    decisions: list[dict[str, Any]] = []
    seen: set[str] = set()
    if not actions:
        errors.append("plan must contain at least one action")
    if len(actions) > policy.max_actions:
        errors.append(f"plan exceeds max_actions={policy.max_actions}")

    for index, raw in enumerate(actions):
        reasons: list[str] = []
        step_id = raw.get("step_id") if isinstance(raw, dict) else None
        if not isinstance(step_id, str) or not step_id.strip() or step_id in seen:
            reasons.append("step_id must be unique and non-empty")
            step_id = f"invalid-{index}"
        seen.add(step_id)
        try:
            if not isinstance(raw, dict):
                raise ValueError("action must be an object")
            action = ToolAction.model_validate({
                "tool": raw.get("tool"),
                "arguments": raw.get("arguments", {}),
                "approval_required": raw.get("approval_required", False),
            })
            if action.tool not in policy.allowed_tools:
                reasons.append(f"tool {action.tool} is not enabled by policy")
            if _serialized_size(action.arguments) > policy.max_argument_chars:
                reasons.append("action arguments exceed policy size limit")

            args = action.arguments
            if action.tool in {"inspect_file", "write_file", "patch_file"}:
                path = validate_relative_path(args["path"])
                roots = policy.readable_roots if action.tool == "inspect_file" else policy.writable_roots
                if not _within(path, roots):
                    reasons.append(f"path is outside configured {'readable' if action.tool == 'inspect_file' else 'writable'} roots")
            elif action.tool == "search_files":
                root = args.get("root")
                if not isinstance(root, str):
                    reasons.append("search_files requires an explicit root constrained by host policy")
                elif not _within(validate_relative_path(root), policy.readable_roots):
                    reasons.append("search root is outside configured readable roots")
            elif action.tool == "run_command":
                if args["argv"] not in policy.allowed_argv:
                    reasons.append("command argv does not exactly match a host-approved command")
            elif action.tool == "browser_navigate":
                if not _browser_host_allowed(args["url"], policy):
                    reasons.append("browser URL scheme/host/port is not allowed by policy")

            if action.tool in (set(policy.require_approval_for) | MUTATING_TOOLS | {"verify"}):
                if action.approval_required is not True:
                    reasons.append("action must declare approval_required=true")
                expected_hash = action_approval_digest(raw)
                if grants.get(raw.get("step_id")) != expected_hash:
                    reasons.append("no trusted host approval bound to this exact action payload")
        except (ValidationError, ValueError, KeyError, TypeError) as exc:
            reasons.append(f"invalid action: {str(exc)[:400]}")

        decisions.append({
            "step_id": step_id,
            "tool": raw.get("tool") if isinstance(raw, dict) else None,
            "allowed": not reasons and index < policy.max_actions,
            "reasons": reasons,
        })

    allowed = not errors and len(decisions) == len(actions) and all(row["allowed"] for row in decisions)
    return {
        "schema": "kiln.runtime-policy-decision.v1",
        "policy_id": policy.policy_id,
        "allowed": allowed,
        "action_count": len(actions),
        "decisions": decisions,
        "errors": errors,
        "execution_performed": False,
    }
