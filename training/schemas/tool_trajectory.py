"""Validated, provenance-gated tool-use trajectories for Kiln Foundry.

This module defines training data contracts only. It does not execute tools,
commands, browser actions, or model-generated plans.
"""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .trajectory import validate_relative_path

TOOL_SCHEMA = "kiln.tool-trajectory.v1"
ACCEPTED_PROVENANCE = {
    "first_party_authored",
    "human_authored",
    "public_domain",
    "open_licensed",
}
ALLOWED_TOOLS = {
    "inspect_file",
    "search_files",
    "write_file",
    "patch_file",
    "run_command",
    "browser_navigate",
    "browser_click",
    "browser_type",
    "browser_screenshot",
    "verify",
}
MUTATING_TOOLS = {"write_file", "patch_file", "run_command", "browser_click", "browser_type"}
MAX_STEPS = 128
MAX_TEXT = 200_000


class ToolAction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool: Literal[
        "inspect_file", "search_files", "write_file", "patch_file", "run_command",
        "browser_navigate", "browser_click", "browser_type", "browser_screenshot", "verify",
    ]
    arguments: dict[str, Any] = Field(default_factory=dict)
    approval_required: bool = False

    @model_validator(mode="after")
    def validate_arguments(self) -> "ToolAction":
        args = self.arguments
        if self.tool in {"inspect_file", "write_file", "patch_file"}:
            path = args.get("path")
            if not isinstance(path, str):
                raise ValueError(f"{self.tool} requires a relative path")
            validate_relative_path(path)
        if self.tool == "write_file":
            if not isinstance(args.get("content"), str):
                raise ValueError("write_file requires string content")
            if len(args["content"]) > MAX_TEXT:
                raise ValueError("write_file content exceeds the size limit")
            if args.get("overwrite") is not True and args.get("overwrite") is not False:
                raise ValueError("write_file overwrite must be an explicit boolean")
        if self.tool == "patch_file":
            hunks = args.get("hunks")
            if not isinstance(hunks, list) or not hunks:
                raise ValueError("patch_file requires non-empty hunks")
            for hunk in hunks:
                if not isinstance(hunk, dict) or not isinstance(hunk.get("search"), str) or not hunk["search"]:
                    raise ValueError("each patch hunk requires non-empty search text")
                if not isinstance(hunk.get("replace"), str):
                    raise ValueError("each patch hunk requires string replacement text")
        if self.tool == "run_command":
            argv = args.get("argv")
            if not isinstance(argv, list) or not argv or any(
                not isinstance(item, str) or not item for item in argv
            ):
                raise ValueError("run_command requires a non-empty argv array; shell strings are forbidden")
            executable = Path(argv[0]).name.lower()
            if executable in {"sh", "bash", "zsh", "cmd", "powershell", "pwsh"}:
                raise ValueError("shell interpreters are not allowed in recorded run_command actions")
            if executable in {"sudo", "rm", "rmdir", "mkfs", "mkfs.ext4", "shutdown", "reboot", "poweroff", "dd"}:
                raise ValueError("command contains a prohibited privileged/destructive executable")
            if "shell" not in args or args["shell"] is not False:
                raise ValueError("run_command must explicitly declare shell=false")
        if self.tool == "search_files":
            query = args.get("query")
            if not isinstance(query, str) or not query.strip():
                raise ValueError("search_files requires a non-empty query")
        if self.tool == "browser_navigate":
            url = args.get("url")
            if not isinstance(url, str) or not url.startswith(("https://", "http://")):
                raise ValueError("browser_navigate requires an explicit HTTP(S) URL")
        if self.tool in {"browser_click", "browser_type"}:
            selector = args.get("selector")
            if not isinstance(selector, str) or not selector.strip():
                raise ValueError(f"{self.tool} requires a selector")
        if self.tool == "browser_type" and not isinstance(args.get("text"), str):
            raise ValueError("browser_type requires string text")
        if self.tool == "verify":
            checks = args.get("checks")
            if not isinstance(checks, list) or not checks:
                raise ValueError("verify requires at least one named check")
        if self.tool in MUTATING_TOOLS and self.approval_required is not True:
            raise ValueError(f"{self.tool} must be marked approval_required")
        return self


class ToolObservation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ok: bool
    summary: str = Field(min_length=1, max_length=MAX_TEXT)
    exit_code: int | None = None
    artifacts: list[str] = Field(default_factory=list)
    duration_ms: int | None = Field(default=None, ge=0)

    @field_validator("artifacts")
    @classmethod
    def safe_artifacts(cls, values: list[str]) -> list[str]:
        return [validate_relative_path(value) for value in values]


class ToolStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    step_id: str = Field(min_length=1, max_length=80)
    action: ToolAction
    observation: ToolObservation
    depends_on: list[str] = Field(default_factory=list)
    recovers: list[str] = Field(default_factory=list)


class VerificationEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    suite_id: str = Field(min_length=1, max_length=120)
    verifier: str = Field(min_length=1, max_length=120)
    passed: bool
    checks_passed: int = Field(ge=0)
    checks_total: int = Field(ge=1)
    report_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")

    @model_validator(mode="after")
    def consistent_counts(self) -> "VerificationEvidence":
        if self.checks_passed > self.checks_total:
            raise ValueError("checks_passed cannot exceed checks_total")
        if self.passed and self.checks_passed != self.checks_total:
            raise ValueError("passed verification must have all checks passing")
        if self.passed is False and self.checks_passed == self.checks_total:
            raise ValueError("failed verification must contain a failed check")
        return self


class ToolTrajectory(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["kiln.tool-trajectory.v1"] = TOOL_SCHEMA
    id: str = Field(min_length=1, max_length=120)
    goal: str = Field(min_length=1, max_length=MAX_TEXT)
    source: str = Field(min_length=1, max_length=300)
    source_ref: str = Field(min_length=1, max_length=1000)
    license: str = Field(min_length=1, max_length=120)
    license_reviewed: Literal[True]
    provenance: Literal[
        "first_party_authored", "human_authored", "public_domain", "open_licensed"
    ]
    human_reviewed: Literal[True]
    outcome: Literal["success", "failure", "partial"]
    steps: list[ToolStep] = Field(min_length=1, max_length=MAX_STEPS)
    verification: VerificationEvidence | None = None
    language: str = "und"

    @field_validator("license")
    @classmethod
    def known_license(cls, value: str) -> str:
        if value.lower() in {"unknown", "unlicensed", "unspecified"}:
            raise ValueError("tool trajectory license must be reviewed and known")
        return value

    @model_validator(mode="after")
    def validate_sequence_and_outcome(self) -> "ToolTrajectory":
        seen: set[str] = set()
        prior_steps: dict[str, ToolStep] = {}
        recovered_failures: set[str] = set()
        for step in self.steps:
            if step.step_id in seen:
                raise ValueError(f"duplicate step_id: {step.step_id}")
            missing = set(step.depends_on) - seen
            if missing:
                raise ValueError(f"step {step.step_id} depends on unknown or future steps: {sorted(missing)}")
            for failed_id in step.recovers:
                if failed_id not in prior_steps:
                    raise ValueError(f"step {step.step_id} recovers unknown or future step {failed_id}")
                if prior_steps[failed_id].observation.ok:
                    raise ValueError(f"step {step.step_id} can only recover a failed prior step: {failed_id}")
                recovered_failures.add(failed_id)
            seen.add(step.step_id)
            prior_steps[step.step_id] = step

        if self.outcome == "success":
            if self.verification is None or not self.verification.passed:
                raise ValueError("successful trajectories require passing verification evidence")
            failed_steps = {step.step_id for step in self.steps if not step.observation.ok}
            unrecovered = failed_steps - recovered_failures
            if unrecovered:
                raise ValueError(f"successful trajectories must explicitly recover failed steps: {sorted(unrecovered)}")
            if not self.steps[-1].observation.ok:
                raise ValueError("successful trajectories must end with a successful tool observation")
        elif self.verification is not None and self.verification.passed:
            raise ValueError("failure/partial trajectories cannot carry passing final verification")
        return self


def validate_trajectory(payload: Any) -> ToolTrajectory:
    return ToolTrajectory.model_validate(payload)


def trajectory_digest(trajectory: ToolTrajectory) -> str:
    canonical = json.dumps(
        trajectory.model_dump(mode="json"), sort_keys=True, ensure_ascii=False, separators=(",", ":")
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def prepare_trajectories(input_path: Path, output_path: Path) -> dict[str, Any]:
    """Validate reviewed JSONL trajectories and emit accepted records plus audit manifest."""
    if not input_path.is_file():
        raise FileNotFoundError(input_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    accepted: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    seen: set[str] = set()
    duplicates = 0

    with input_path.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, 1):
            if not line.strip():
                continue
            try:
                payload = json.loads(line)
                trajectory = validate_trajectory(payload)
                digest = trajectory_digest(trajectory)
                if digest in seen:
                    duplicates += 1
                    continue
                seen.add(digest)
                accepted.append({
                    **trajectory.model_dump(mode="json"),
                    "trajectory_sha256": digest,
                })
            except Exception as exc:
                rejected.append({"line": line_number, "reason": str(exc)[:1000]})

    if not accepted:
        raise ValueError("no valid, human-reviewed tool trajectories were found")

    with output_path.open("w", encoding="utf-8") as handle:
        for record in accepted:
            handle.write(json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n")

    return {
        "schema": "kiln.tool-trajectory-manifest.v1",
        "input_sha256": hashlib.sha256(input_path.read_bytes()).hexdigest(),
        "accepted": len(accepted),
        "rejected": len(rejected),
        "duplicates": duplicates,
        "accepted_output": str(output_path),
        "accepted_ids": [item["id"] for item in accepted],
        "rejections": rejected,
    }
