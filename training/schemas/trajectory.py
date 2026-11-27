"""Canonical Kiln training contracts.

The live agent sends an OpenAI-compatible ``[system, user]`` chat request and
receives one text completion. Planners return a ``<kiln_blueprint>`` JSON block;
builders and debuggers return Kiln action tags. This module mirrors those
formats exactly and provides the shared parsers used by every training script.

Nothing here invents native OpenAI ``tool_calls``: Kiln does not send them.
"""

from __future__ import annotations

import hashlib
import json
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Iterable, Literal, Sequence

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

SCHEMA_VERSION = "kiln.sft.v1"
DPO_SCHEMA_VERSION = "kiln.dpo.v1"

Role = Literal["system", "user", "assistant", "tool"]
ActionType = Literal["think", "file_write", "file_patch", "install_packages", "verify"]
TaskKind = Literal["planner", "builder", "debugger", "qa", "unknown"]


class ActionParseError(ValueError):
    """The completion is not a valid Kiln action stream."""


class BlueprintParseError(ValueError):
    """The completion is not a valid Kiln blueprint."""


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def validate_relative_path(value: str) -> str:
    """Mirror agent/blueprint.mjs and agent/patch.mjs path safety."""
    if not isinstance(value, str) or not value.strip():
        raise ValueError("path must be a non-empty relative path")
    normalized = value.strip().replace("\\", "/")
    if normalized.startswith("/") or re.match(r"^[A-Za-z]:/", normalized):
        raise ValueError(f"absolute paths are not allowed: {value}")
    parts = PurePosixPath(normalized).parts
    if ".." in parts:
        raise ValueError(f"path escapes the project: {value}")
    return normalized


class PatchHunk(BaseModel):
    model_config = ConfigDict(extra="forbid")
    search: str = Field(min_length=1)
    replace: str


class ToolCall(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: ActionType
    path: str | None = None
    body: str | None = None
    overwrite: bool = False
    packages: list[str] = Field(default_factory=list)
    hunks: list[PatchHunk] = Field(default_factory=list)
    raw: str | None = None

    @field_validator("path")
    @classmethod
    def _safe_path(cls, value: str | None) -> str | None:
        return validate_relative_path(value) if value is not None else None

    @model_validator(mode="after")
    def _required_fields(self) -> "ToolCall":
        if self.type in {"file_write", "file_patch"} and not self.path:
            raise ValueError(f"{self.type} requires a path")
        if self.type == "file_write" and self.body is None:
            raise ValueError("file_write requires a body")
        if self.type == "file_patch" and not self.hunks:
            raise ValueError("file_patch requires at least one SEARCH/REPLACE hunk")
        if self.type == "install_packages" and any(not p.strip() for p in self.packages):
            raise ValueError("install_packages entries must be non-empty")
        return self


class ChatMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Role
    content: str
    name: str | None = None
    tool_call_id: str | None = None
    actions: list[ToolCall] = Field(default_factory=list)


class Diagnostic(BaseModel):
    model_config = ConfigDict(extra="ignore")

    stage: str = "verify"
    file: str = ""
    line: int = 1
    column: int = 1
    code: str = "ERROR"
    message: str = ""
    severity: str | None = None

    @field_validator("line", "column", mode="before")
    @classmethod
    def _positive(cls, value: Any) -> int:
        try:
            number = int(value)
        except (TypeError, ValueError):
            return 1
        return max(1, number)


class BlueprintFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: str
    action: Literal["create", "modify", "delete"]
    why: str = ""

    @field_validator("path")
    @classmethod
    def _safe(cls, value: str) -> str:
        return validate_relative_path(value)


class BlueprintContract(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file: str
    code: str

    @field_validator("file")
    @classmethod
    def _safe(cls, value: str) -> str:
        return validate_relative_path(value)

    @field_validator("code")
    @classmethod
    def _complete(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("contract code must be complete")
        if re.search(r"(//\s*TODO|\.\.\.\s*(?:rest|remaining)|implement\s+later|your code here)", value, re.I):
            raise ValueError("contract code contains a placeholder")
        return value


class BlueprintDependencies(BaseModel):
    model_config = ConfigDict(extra="forbid")
    add: list[str] = Field(default_factory=list)
    remove: list[str] = Field(default_factory=list)


class KilnBlueprint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    goal: str
    acceptance: list[str]
    files: list[BlueprintFile]
    contracts: list[BlueprintContract] = Field(default_factory=list)
    dependencies: BlueprintDependencies = Field(default_factory=BlueprintDependencies)

    @field_validator("goal")
    @classmethod
    def _goal(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("goal must be non-empty")
        return value.strip()

    @field_validator("acceptance")
    @classmethod
    def _acceptance(cls, value: list[str]) -> list[str]:
        cleaned = [item.strip() for item in value if isinstance(item, str) and item.strip()]
        if not cleaned:
            raise ValueError("acceptance must list at least one criterion")
        return cleaned

    @field_validator("files")
    @classmethod
    def _files(cls, value: list[BlueprintFile]) -> list[BlueprintFile]:
        if not value:
            raise ValueError("files must be non-empty")
        paths = [item.path for item in value]
        if len(paths) != len(set(paths)):
            raise ValueError("duplicate file entry")
        return value


class VerificationStage(BaseModel):
    model_config = ConfigDict(extra="ignore")

    name: str
    kind: str | None = None
    ok: bool = False
    skipped: bool = False
    exitCode: int | None = None
    ms: int | None = None
    output: str = ""
    reason: str | None = None
    diagnostics: list[Diagnostic] = Field(default_factory=list)


class VerificationResult(BaseModel):
    model_config = ConfigDict(extra="ignore")

    ok: bool = False
    configured: int = 0
    stages: list[VerificationStage] = Field(default_factory=list)
    skipped: list[str] = Field(default_factory=list)
    static: bool = False
    staticFeedback: str = ""


class UIDefect(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str | None = None
    source: str = "layout-auditor"
    severity: Literal["BLOCKER", "MAJOR", "MINOR"] = "MAJOR"
    category: str = "UI_DEFECT"
    viewport: str = "all"
    route: str = "/"
    selector: str = ""
    evidence: str = ""
    expected: str = ""
    suggested_fix: str = ""
    file: str | None = None
    line: int = 1

    @field_validator("severity", mode="before")
    @classmethod
    def _severity(cls, value: Any) -> str:
        normalized = str(value or "MAJOR").upper()
        return normalized if normalized in {"BLOCKER", "MAJOR", "MINOR"} else "MAJOR"


class SFTRecord(BaseModel):
    """One model call, exactly as the runtime made it."""

    model_config = ConfigDict(extra="ignore")

    schema_version: Literal["kiln.sft.v1"] = SCHEMA_VERSION
    id: str
    source: str = "kiln"
    task: TaskKind = "unknown"
    messages: list[ChatMessage]
    actions: list[ToolCall] = Field(default_factory=list)
    blueprint: KilnBlueprint | None = None
    diagnostics: list[Diagnostic] = Field(default_factory=list)
    verification: VerificationResult | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: str = Field(default_factory=utc_now)

    @model_validator(mode="after")
    def _valid_conversation(self) -> "SFTRecord":
        if len(self.messages) < 2:
            raise ValueError("a trajectory needs at least a system and user message")
        if self.messages[-1].role != "assistant":
            raise ValueError("the last message must be the assistant completion")
        if not any(message.role == "system" for message in self.messages):
            raise ValueError("a trajectory needs a system prompt")
        if not any(message.role == "user" for message in self.messages):
            raise ValueError("a trajectory needs a user prompt")
        if self.task == "planner" and self.blueprint is None:
            # A planner record is still useful for parser/eval data, but the
            # exporter should populate the parsed blueprint when it can.
            pass
        return self

    def to_sharegpt(self, *, include_metadata: bool = True) -> dict[str, Any]:
        role_map = {"system": "system", "user": "human", "assistant": "gpt", "tool": "observation"}
        payload = {
            "conversations": [
                {"from": role_map[message.role], "value": message.content} for message in self.messages
            ]
        }
        if include_metadata:
            payload["metadata"] = {
                "id": self.id,
                "source": self.source,
                "task": self.task,
                **self.metadata,
            }
        return payload


class DPORecord(BaseModel):
    """A shared prompt with a preferred and rejected assistant completion."""

    model_config = ConfigDict(extra="ignore")

    schema_version: Literal["kiln.dpo.v1"] = DPO_SCHEMA_VERSION
    id: str
    source: str = "kiln"
    prompt: list[ChatMessage]
    chosen: ChatMessage
    rejected: ChatMessage
    reason: str = "verifier_outcome"
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: str = Field(default_factory=utc_now)

    @model_validator(mode="after")
    def _shape(self) -> "DPORecord":
        if not self.prompt or self.prompt[-1].role != "user":
            raise ValueError("a DPO prompt must end with a user message")
        if not any(message.role == "system" for message in self.prompt):
            raise ValueError("a DPO prompt must include the system message")
        if self.chosen.role != "assistant" or self.rejected.role != "assistant":
            raise ValueError("chosen and rejected must be assistant messages")
        if self.chosen.content == self.rejected.content:
            raise ValueError("chosen and rejected completions are identical")
        return self

    def to_sharegpt(self) -> dict[str, Any]:
        role_map = {"system": "system", "user": "human", "assistant": "gpt", "tool": "observation"}
        return {
            "conversations": [
                {"from": role_map[message.role], "value": message.content} for message in self.prompt
            ],
            "chosen": {"from": "gpt", "value": self.chosen.content},
            "rejected": {"from": "gpt", "value": self.rejected.content},
        }


# ---------------------------------------------------------------------------
# Kiln blueprint parsing (agent/blueprint.mjs)
# ---------------------------------------------------------------------------

BLUEPRINT_OPEN = "<kiln_blueprint>"
BLUEPRINT_CLOSE = "</kiln_blueprint>"


def parse_blueprint(text: str) -> KilnBlueprint:
    if not isinstance(text, str):
        raise BlueprintParseError("planner returned no text")
    start = text.find(BLUEPRINT_OPEN)
    if start == -1:
        raise BlueprintParseError(f"missing {BLUEPRINT_OPEN}")
    end = text.find(BLUEPRINT_CLOSE, start)
    if end == -1:
        raise BlueprintParseError(f"missing {BLUEPRINT_CLOSE}")
    body = text[start + len(BLUEPRINT_OPEN) : end].strip()
    try:
        payload = json.loads(body)
    except json.JSONDecodeError as error:
        raise BlueprintParseError(f"blueprint is not valid JSON: {error}") from error
    try:
        return KilnBlueprint.model_validate(payload)
    except Exception as error:  # pydantic ValidationError
        raise BlueprintParseError(str(error)) from error


# ---------------------------------------------------------------------------
# Kiln action parsing (agent/patch.mjs)
# ---------------------------------------------------------------------------

ACTION_RE = re.compile(
    r"<(file_write|file_patch|install_packages|verify)\b([^>]*?)(?:/>|>(.*?)</\1>)",
    re.DOTALL,
)
THINK_RE = re.compile(r"<(think|thinking)>(.*?)</\1>", re.DOTALL)
PATH_RE = re.compile(r'path="([^"]+)"')
OVERWRITE_RE = re.compile(r'\boverwrite="true"')
HUNK_SEARCH_RE = re.compile(r"^<{7}\s*SEARCH")
HUNK_SEPARATOR_RE = re.compile(r"^={7}")
HUNK_REPLACE_RE = re.compile(r"^>{7}\s*REPLACE")


def parse_hunks(body: str) -> list[PatchHunk]:
    lines = str(body).split("\n")
    hunks: list[PatchHunk] = []
    index = 0
    while index < len(lines):
        if not HUNK_SEARCH_RE.match(lines[index]):
            index += 1
            continue
        index += 1
        search: list[str] = []
        while index < len(lines) and not HUNK_SEPARATOR_RE.match(lines[index]):
            search.append(lines[index])
            index += 1
        if index >= len(lines):
            raise ActionParseError("SEARCH block has no ======= separator")
        index += 1
        replace: list[str] = []
        while index < len(lines) and not HUNK_REPLACE_RE.match(lines[index]):
            replace.append(lines[index])
            index += 1
        if index >= len(lines):
            raise ActionParseError("REPLACE block has no closing >>>>>>> REPLACE")
        index += 1
        hunks.append(PatchHunk(search="\n".join(search), replace="\n".join(replace)))
    return hunks


def _packages(body: str) -> list[str]:
    trimmed = body.strip()
    try:
        parsed = json.loads(trimmed)
    except json.JSONDecodeError:
        return [item for item in re.split(r"[\s,]+", trimmed) if item]
    if isinstance(parsed, list):
        return [str(item) for item in parsed]
    return []


def parse_kiln_actions(text: str) -> list[ToolCall]:
    """Parse the exact action stream the builder/debugger is allowed to emit."""
    source = str(text or "")
    matches: list[tuple[int, str, re.Match[str]]] = []
    for match in THINK_RE.finditer(source):
        matches.append((match.start(), "think", match))
    for match in ACTION_RE.finditer(source):
        matches.append((match.start(), match.group(1), match))
    matches.sort(key=lambda item: item[0])

    actions: list[ToolCall] = []
    for _, kind, match in matches:
        if kind == "think":
            actions.append(ToolCall(type="think", body=match.group(2).strip(), raw=match.group(0)))
            continue
        attributes = match.group(2) or ""
        body = match.group(3)
        path = PATH_RE.search(attributes)
        if kind in {"file_write", "file_patch"}:
            if not path:
                raise ActionParseError(f"{kind} is missing a path attribute")
            if kind == "file_patch":
                actions.append(
                    ToolCall(
                        type="file_patch",
                        path=path.group(1),
                        body=body or "",
                        hunks=parse_hunks(body or ""),
                        raw=match.group(0),
                    )
                )
            else:
                actions.append(
                    ToolCall(
                        type="file_write",
                        path=path.group(1),
                        body=body or "",
                        overwrite=bool(OVERWRITE_RE.search(attributes)),
                        raw=match.group(0),
                    )
                )
        elif kind == "install_packages":
            actions.append(
                ToolCall(type="install_packages", packages=_packages(body or ""), raw=match.group(0))
            )
        elif kind == "verify":
            actions.append(ToolCall(type="verify", raw=match.group(0)))
    return actions


def parse_kiln_actions_safe(text: str) -> tuple[list[ToolCall], list[str]]:
    try:
        return parse_kiln_actions(text), []
    except Exception as error:  # validation and parse errors
        return [], [str(error)]


# ---------------------------------------------------------------------------
# In-memory patch application, used by eval and tests
# ---------------------------------------------------------------------------


def _normalize_line(line: str) -> str:
    return re.sub(r"\s+", " ", line).strip()


def _find_windows(lines: Sequence[str], search_lines: Sequence[str], same) -> list[int]:
    windows: list[int] = []
    for start in range(0, len(lines) - len(search_lines) + 1):
        if all(same(lines[start + offset], search_lines[offset]) for offset in range(len(search_lines))):
            windows.append(start)
    return windows


def apply_hunks(content: str, hunks: Sequence[PatchHunk]) -> str:
    if not hunks:
        raise ActionParseError("no SEARCH/REPLACE hunks in the patch")
    lines = str(content).split("\n")
    for index, hunk in enumerate(hunks, start=1):
        if not hunk.search.strip():
            raise ActionParseError(f"hunk {index} has an empty SEARCH block")
        search_lines = hunk.search.split("\n")
        replace_lines = [] if hunk.replace == "" else hunk.replace.split("\n")
        windows = _find_windows(lines, search_lines, lambda left, right: left == right)
        if not windows:
            windows = _find_windows(
                lines, search_lines, lambda left, right: _normalize_line(left) == _normalize_line(right)
            )
        if not windows:
            raise ActionParseError(f"hunk {index}: SEARCH text not found")
        if len(windows) > 1:
            raise ActionParseError(f"hunk {index}: SEARCH text matches {len(windows)} places; include more context")
        start = windows[0]
        lines = [*lines[:start], *replace_lines, *lines[start + len(search_lines) :]]
    return "\n".join(lines)


def apply_actions_to_files(
    actions: Sequence[ToolCall],
    files: dict[str, str],
    *,
    allow_overwrite: bool = False,
) -> dict[str, Any]:
    """Apply Kiln actions to an in-memory workspace with the runtime's rules."""
    workspace = {validate_relative_path(path): content for path, content in files.items()}
    results: list[dict[str, Any]] = []
    packages: list[str] = []
    touched: list[str] = []

    def fail(action: ToolCall, error: str) -> None:
        results.append({"type": action.type, "path": action.path, "ok": False, "error": error})

    for action in actions:
        if action.type in {"think", "verify"}:
            results.append({"type": action.type, "ok": True})
            continue
        if action.type == "install_packages":
            packages.extend(action.packages)
            results.append({"type": action.type, "ok": True, "packages": action.packages})
            continue
        try:
            path = validate_relative_path(action.path or "")
        except ValueError as error:
            fail(action, str(error))
            continue
        if action.type == "file_write":
            if path in workspace and not (action.overwrite or allow_overwrite):
                fail(action, 'file exists; use <file_patch> or overwrite="true"')
                continue
            workspace[path] = action.body or ""
            touched.append(path)
            results.append({"type": action.type, "path": path, "ok": True})
            continue
        if path not in workspace:
            fail(action, "file does not exist; new files need <file_write>")
            continue
        try:
            workspace[path] = apply_hunks(workspace[path], action.hunks)
        except ActionParseError as error:
            fail(action, str(error))
            continue
        touched.append(path)
        results.append({"type": action.type, "path": path, "ok": True, "hunks": len(action.hunks)})

    return {
        "ok": all(result["ok"] for result in results),
        "files": workspace,
        "results": results,
        "packages": list(dict.fromkeys(packages)),
        "touched": list(dict.fromkeys(touched)),
    }


# ---------------------------------------------------------------------------
# Prompt extraction from the live runtime
# ---------------------------------------------------------------------------


def load_kiln_prompts(repo_root: str | Path = ".") -> dict[str, str]:
    """Read the canonical prompts from agent/adapters/models.mjs via Node.

    This avoids a second, drifting copy of the system prompts in Python.
    """
    script = """
import {
  NEMOTRON_PLANNER_PROMPT,
  DEEPSEEK_PLANNER_PROMPT,
  DEEPSEEK_BUILDER_PROMPT,
  NEMOTRON_BUILDER_PROMPT,
  DEEPSEEK_DEBUGGER_PROMPT,
  NEMOTRON_DEBUGGER_PROMPT
} from './agent/adapters/models.mjs';
process.stdout.write(JSON.stringify({
  NEMOTRON_PLANNER_PROMPT,
  DEEPSEEK_PLANNER_PROMPT,
  DEEPSEEK_BUILDER_PROMPT,
  NEMOTRON_BUILDER_PROMPT,
  DEEPSEEK_DEBUGGER_PROMPT,
  NEMOTRON_DEBUGGER_PROMPT
}));
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=str(repo_root),
        check=False,
        capture_output=True,
        text=True,
        timeout=30,
    )
    if result.returncode != 0:
        raise RuntimeError(f"could not read Kiln prompts: {result.stderr.strip() or result.stdout.strip()}")
    return json.loads(result.stdout)


# ---------------------------------------------------------------------------
# Scrubbing and deduplication
# ---------------------------------------------------------------------------

_SECRET_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\bsk-(?:live|test|proj)-[A-Za-z0-9_-]{12,}\b"), "[redacted-key]"),
    (re.compile(r"\bsk-[A-Za-z0-9_-]{16,}\b"), "[redacted-key]"),
    (re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b"), "[redacted-token]"),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b"), "[redacted-token]"),
    (re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"), "[redacted-token]"),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{30,}\b"), "[redacted-key]"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "[redacted-key]"),
    (re.compile(r"\bBearer\s+[A-Za-z0-9._~+/-]+=*", re.I), "Bearer [redacted-token]"),
    (re.compile(r"\b(?:api[_-]?key|access[_-]?token|secret|password)\s*[:=]\s*[\"']?[^\"'\s,;]{8,}", re.I), "[redacted-secret]"),
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----"), "[redacted-private-key]"),
    (re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.I), "[email]"),
    (re.compile(r"\b(?:C:\\Users\\|/Users/|/home/)[^\\/\s\"']+"), "<home>"),
    (re.compile(r"(?i)\b(?:postgres|mysql|mongodb|redis)://[^\s:@]+:[^\s@]+@"), "[redacted-connection-string]@"),
]


def scrub_text(value: str, *, max_chars: int | None = None) -> str:
    text = str(value or "")
    for pattern, replacement in _SECRET_PATTERNS:
        text = pattern.sub(replacement, text)
    if max_chars is not None:
        text = text[:max_chars]
    return text


def scrub_action(action: ToolCall) -> ToolCall:
    return action.model_copy(
        update={
            "body": scrub_text(action.body) if action.body is not None else None,
            "raw": scrub_text(action.raw) if action.raw is not None else None,
            "hunks": [
                hunk.model_copy(
                    update={"search": scrub_text(hunk.search), "replace": scrub_text(hunk.replace)}
                )
                for hunk in action.hunks
            ],
        }
    )


def scrub_blueprint(blueprint: KilnBlueprint) -> KilnBlueprint:
    return blueprint.model_copy(
        update={
            "goal": scrub_text(blueprint.goal),
            "acceptance": [scrub_text(item) for item in blueprint.acceptance],
            "files": [item.model_copy(update={"why": scrub_text(item.why)}) for item in blueprint.files],
            "contracts": [
                item.model_copy(update={"code": scrub_text(item.code)}) for item in blueprint.contracts
            ],
        }
    )


def normalize_for_dedup(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(value or "").lower()).strip()


def _shingles(value: str, size: int = 5) -> set[str]:
    tokens = normalize_for_dedup(value).split()
    if len(tokens) <= size:
        return {" ".join(tokens)} if tokens else set()
    return {" ".join(tokens[index : index + size]) for index in range(len(tokens) - size + 1)}


def _simhash(value: str, bits: int = 64) -> int:
    vector = [0] * bits
    for shingle in _shingles(value):
        digest = int.from_bytes(hashlib.blake2b(shingle.encode(), digest_size=8).digest(), "big")
        for bit in range(bits):
            vector[bit] += 1 if digest & (1 << bit) else -1
    result = 0
    for bit, weight in enumerate(vector):
        if weight >= 0:
            result |= 1 << bit
    return result


def jaccard(left: str, right: str) -> float:
    left_set = _shingles(left)
    right_set = _shingles(right)
    if not left_set and not right_set:
        return 1.0
    if not left_set or not right_set:
        return 0.0
    return len(left_set & right_set) / len(left_set | right_set)


def dedupe_records(
    records: Iterable[Any],
    *,
    text_fn,
    threshold: float = 0.9,
    max_candidates: int = 20,
) -> tuple[list[Any], list[dict[str, Any]]]:
    """Near-duplicate removal with exact keys + SimHash banding.

    Returns ``(kept, dropped)``. The first occurrence wins; callers can sort by
    source priority before calling if a specific provenance should win.
    """
    kept: list[Any] = []
    dropped: list[dict[str, Any]] = []
    exact: set[str] = set()
    simhashes: list[int] = []
    buckets: list[dict[int, list[int]]] = [dict() for _ in range(4)]

    for index, record in enumerate(records):
        text = str(text_fn(record) or "")
        normalized = normalize_for_dedup(text)
        if not normalized:
            dropped.append({"index": index, "reason": "empty"})
            continue
        if normalized in exact:
            dropped.append({"index": index, "reason": "exact"})
            continue
        fingerprint = _simhash(text)
        candidates: set[int] = set()
        for band in range(4):
            key = (fingerprint >> (band * 16)) & 0xFFFF
            for candidate in buckets[band].get(key, []):
                candidates.add(candidate)
                if len(candidates) >= max_candidates:
                    break
        duplicate_of = None
        for candidate in candidates:
            if jaccard(text, str(text_fn(kept[candidate]) or "")) >= threshold:
                duplicate_of = candidate
                break
        if duplicate_of is not None:
            dropped.append({"index": index, "reason": "near_duplicate", "duplicate_of": duplicate_of})
            continue
        position = len(kept)
        kept.append(record)
        exact.add(normalized)
        simhashes.append(fingerprint)
        for band in range(4):
            key = (fingerprint >> (band * 16)) & 0xFFFF
            buckets[band].setdefault(key, []).append(position)
    return kept, dropped
