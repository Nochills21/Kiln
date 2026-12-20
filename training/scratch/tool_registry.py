"""Typed, read-only tool registry for Kiln's first local runtime adapter.

Only inspect_file and search_files are executable in this initial registry.
Every call is validated, authorized by the host policy, then dispatched to a
host-owned handler. Model output never supplies a handler or permission.
"""
from __future__ import annotations

import hashlib
import json
import os
import stat
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Type
from datetime import datetime, timezone

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from training.schemas.trajectory import validate_relative_path
from training.scratch.runtime_policy import RuntimePolicy, action_approval_digest, authorize_plan


class StrictArguments(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class InspectFileArguments(StrictArguments):
    path: str = Field(min_length=1, max_length=4096)
    max_bytes: int = Field(default=65536, ge=1, le=262144)


class SearchFilesArguments(StrictArguments):
    query: str = Field(min_length=1, max_length=500)
    root: str = Field(min_length=1, max_length=4096)
    max_results: int = Field(default=20, ge=1, le=100)
    max_files: int = Field(default=200, ge=1, le=1000)
    max_file_bytes: int = Field(default=32768, ge=1, le=65536)


@dataclass(frozen=True)
class ToolSpec:
    name: str
    arguments_model: Type[StrictArguments]
    handler: Callable[[BaseModel], dict[str, Any]]
    read_only: bool = True


class ToolRegistryError(Exception):
    """Raised for invalid registry configuration or unavailable tools."""


class ReadOnlyWorkspace:
    """Workspace reader using descriptor-relative, no-follow opens on POSIX."""

    def __init__(self, workspace: str | Path, *, allowed_roots: list[str]):
        if not hasattr(os, "O_NOFOLLOW") or os.open not in os.supports_dir_fd:
            raise RuntimeError("secure descriptor-relative no-follow file access is unavailable")
        absolute_root = Path(os.path.abspath(os.fspath(workspace)))
        self.allowed_roots = tuple(validate_relative_path(item) for item in allowed_roots)
        # Pin the workspace from the filesystem root one component at a time.
        # O_NOFOLLOW on every descriptor-relative open rejects symlinked
        # ancestors too, and the resulting root fd survives path replacement.
        directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        current_fd = os.open(absolute_root.anchor, directory_flags)
        try:
            for component in absolute_root.parts[1:]:
                next_fd = os.open(component, directory_flags, dir_fd=current_fd)
                os.close(current_fd)
                current_fd = next_fd
            if not stat.S_ISDIR(os.fstat(current_fd).st_mode):
                raise ValueError("workspace must be an existing directory")
            self.workspace = absolute_root
            self._root_fd = current_fd
            current_fd = -1
        finally:
            if current_fd >= 0:
                os.close(current_fd)

    def close(self) -> None:
        if self._root_fd is not None:
            os.close(self._root_fd)
            self._root_fd = None

    def __enter__(self) -> "ReadOnlyWorkspace":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def _allowed(self, relative: str) -> str:
        normalized = validate_relative_path(relative)
        if not any(root == "." or normalized == root or normalized.startswith(root.rstrip("/") + "/") for root in self.allowed_roots):
            raise PermissionError("path is outside the workspace reader's allowed roots")
        return normalized

    def _open_file(self, relative: str) -> int:
        if self._root_fd is None:
            raise RuntimeError("workspace reader is closed")
        normalized = self._allowed(relative)
        parts = normalized.split("/")
        current = os.dup(self._root_fd)
        try:
            for component in parts[:-1]:
                next_fd = os.open(
                    component,
                    os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                    dir_fd=current,
                )
                os.close(current)
                current = next_fd
            fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=current)
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode):
                os.close(fd)
                raise ValueError("only regular files can be inspected")
            return fd
        finally:
            os.close(current)

    def inspect_file(self, path: str, *, max_bytes: int = 65536) -> dict[str, Any]:
        fd = self._open_file(path)
        try:
            chunks: list[bytes] = []
            remaining = max_bytes + 1
            while remaining:
                block = os.read(fd, min(remaining, 16384))
                if not block:
                    break
                chunks.append(block)
                remaining -= len(block)
            data = b"".join(chunks)
            truncated = len(data) > max_bytes
            data = data[:max_bytes]
            return {
                "path": self._allowed(path),
                "content": data.decode("utf-8", errors="replace"),
                "bytes_read": len(data),
                "truncated": truncated,
                "sha256": hashlib.sha256(data).hexdigest(),
            }
        finally:
            os.close(fd)

    def search_files(
        self,
        query: str,
        root: str,
        *,
        max_results: int = 20,
        max_files: int = 200,
        max_file_bytes: int = 32768,
    ) -> dict[str, Any]:
        normalized_root = self._allowed(root)
        # Open the search root through the same no-follow descriptor walk.
        root_fd = self._open_directory(normalized_root)
        matches: list[dict[str, Any]] = []
        visited = 0
        file_limit_reached = False
        result_limit_reached = False
        stack: list[tuple[int, str]] = [(root_fd, normalized_root)]
        try:
            while stack and visited < max_files and len(matches) < max_results:
                directory_fd, relative_dir = stack.pop()
                try:
                    for name in sorted(os.listdir(directory_fd)):
                        if visited >= max_files:
                            file_limit_reached = True
                            break
                        if len(matches) >= max_results:
                            result_limit_reached = True
                            break
                        if name in {".", ".."}:
                            continue
                        relative = f"{relative_dir}/{name}"
                        try:
                            info = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
                            if stat.S_ISDIR(info.st_mode):
                                child_fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory_fd)
                                stack.append((child_fd, relative))
                            elif stat.S_ISREG(info.st_mode):
                                visited += 1
                                try:
                                    result = self.inspect_file(relative, max_bytes=max_file_bytes)
                                except (OSError, ValueError, PermissionError):
                                    continue
                                if query.casefold() in result["content"].casefold() or query.casefold() in name.casefold():
                                    matches.append({
                                        "path": relative,
                                        "excerpt": result["content"][:500],
                                        "sha256": result["sha256"],
                                    })
                        except (FileNotFoundError, PermissionError, OSError):
                            continue
                finally:
                    os.close(directory_fd)
        finally:
            for directory_fd, _ in stack:
                try:
                    os.close(directory_fd)
                except OSError:
                    pass
        return {"query": query, "root": normalized_root, "matches": matches, "files_scanned": visited, "truncated": bool(stack) or file_limit_reached or result_limit_reached}

    def _open_directory(self, relative: str) -> int:
        if self._root_fd is None:
            raise RuntimeError("workspace reader is closed")
        normalized = self._allowed(relative)
        current = os.dup(self._root_fd)
        try:
            for component in normalized.split("/"):
                next_fd = os.open(component, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=current)
                os.close(current)
                current = next_fd
            result = current
            current = -1
            return result
        finally:
            if current >= 0:
                os.close(current)


class ToolRegistry:
    def __init__(self, tools: list[ToolSpec] | None = None):
        self._tools: dict[str, ToolSpec] = {}
        self._frozen = False
        for spec in tools or []:
            self.register(spec)

    def freeze(self) -> None:
        """Prevent registry mutation after it is bound to a runtime."""
        self._frozen = True

    @property
    def frozen(self) -> bool:
        return self._frozen

    def register(self, spec: ToolSpec) -> None:
        if self._frozen:
            raise ToolRegistryError("tool registry is frozen")
        if not spec.name or spec.name in self._tools:
            raise ToolRegistryError(f"duplicate or empty tool name: {spec.name!r}")
        if not spec.read_only or spec.name not in {"inspect_file", "search_files"}:
            raise ToolRegistryError("this registry version only accepts the built-in read-only tool names")
        self._tools[spec.name] = spec

    @property
    def names(self) -> tuple[str, ...]:
        return tuple(sorted(self._tools))

    def describe(self) -> list[dict[str, Any]]:
        return [
            {
                "name": spec.name,
                "read_only": spec.read_only,
                "arguments_schema": spec.arguments_model.model_json_schema(),
            }
            for spec in sorted(self._tools.values(), key=lambda item: item.name)
        ]

    def execute(
        self,
        call: dict[str, Any],
        *,
        policy: RuntimePolicy,
        approved_action_hashes: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        started = time.monotonic()
        handler_started = False
        if not isinstance(call, dict):
            return self._result("", None, False, "invalid_call", {"error": "call must be an object"}, started)
        call_id = call.get("step_id")
        tool_name = call.get("tool")
        if not isinstance(call_id, str) or not call_id.strip() or len(call_id) > 128:
            return self._result("", tool_name if isinstance(tool_name, str) else None, False, "invalid_call", {"error": "step_id is invalid"}, started)
        if not isinstance(tool_name, str) or not tool_name.strip() or len(tool_name) > 80:
            return self._result(call_id, None, False, "invalid_call", {"error": "tool name is invalid"}, started)
        if set(call) - {"step_id", "tool", "arguments", "approval_required"}:
            return self._result(call_id, tool_name, False, "invalid_call", {"error": "call contains unknown top-level fields"}, started)
        if not isinstance(call.get("arguments", {}), dict):
            return self._result(call_id, tool_name, False, "invalid_call", {"error": "arguments must be an object"}, started)
        if type(call.get("approval_required", False)) is not bool:
            return self._result(call_id, tool_name, False, "invalid_call", {"error": "approval_required must be boolean"}, started)
        try:
            serialized = json.dumps(call, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
        except (TypeError, ValueError, RecursionError):
            return self._result(call_id, tool_name, False, "invalid_call", {"error": "call must contain finite JSON values"}, started)
        if len(serialized) > 256 * 1024:
            return self._result(call_id, tool_name, False, "invalid_call", {"error": "call exceeds size limit"}, started)
        spec = self._tools.get(tool_name)
        if spec is None:
            return self._result(call_id, tool_name, False, "tool_not_registered", {"error": "tool is not registered"}, started)
        try:
            args = spec.arguments_model.model_validate(call.get("arguments", {}))
            canonical_call = {
                "step_id": call_id,
                "tool": tool_name,
                "arguments": args.model_dump(mode="json"),
                "approval_required": call.get("approval_required", False),
            }
            decision = authorize_plan(
                {"actions": [canonical_call]},
                policy,
                approved_action_hashes=approved_action_hashes,
            )
            if not decision["allowed"]:
                return self._result(call_id, tool_name, False, "policy_denied", {"decision": decision}, started)
            handler_started = True
            output = spec.handler(args)
            return self._result(call_id, tool_name, True, "ok", output, started, execution_performed=True)
        except ValidationError as exc:
            issues = [
                {
                    "path": ".".join(str(part) for part in item.get("loc", ()))[:160],
                    "code": str(item.get("type", "invalid"))[:80],
                }
                for item in exc.errors(include_input=False)[:20]
            ]
            return self._result(
                call_id, tool_name, False, "invalid_arguments",
                {"error": "arguments do not match the registered tool schema", "issues": issues},
                started, execution_performed=False,
            )
        except Exception:
            return self._result(
                call_id, tool_name, False, "tool_error", {"error": "tool execution failed"},
                started, execution_performed=handler_started,
            )

    @staticmethod
    def _result(
        call_id: str,
        tool: str | None,
        ok: bool,
        status: str,
        output: dict[str, Any],
        started: float,
        *,
        execution_performed: bool = False,
    ) -> dict[str, Any]:
        canonical = json.dumps(output, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        return {
            "schema": "kiln.tool-result.v1",
            "step_id": call_id,
            "tool": tool,
            "ok": ok,
            "status": status,
            "execution_performed": execution_performed,
            "output": output,
            "result_sha256": hashlib.sha256(canonical.encode("utf-8")).hexdigest(),
            "duration_ms": max(0, int((time.monotonic() - started) * 1000)),
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }


def create_read_only_registry(workspace: str | Path, *, readable_roots: list[str]) -> tuple[ToolRegistry, ReadOnlyWorkspace]:
    reader = ReadOnlyWorkspace(workspace, allowed_roots=readable_roots)
    registry = ToolRegistry([
        ToolSpec("inspect_file", InspectFileArguments, lambda args: reader.inspect_file(args.path, max_bytes=args.max_bytes)),
        ToolSpec("search_files", SearchFilesArguments, lambda args: reader.search_files(
            args.query, args.root, max_results=args.max_results,
            max_files=args.max_files, max_file_bytes=args.max_file_bytes,
        )),
    ])
    return registry, reader
