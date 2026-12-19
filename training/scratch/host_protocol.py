"""Versioned JSONL IPC between the trusted desktop host and Foundry.

Only bounded plan admission, task metadata and the host-configured read-only
task runner are exposed. Permissions are constructed from trusted process
arguments, never from model-supplied requests.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import re
import sys
import threading
import uuid
from typing import Any, BinaryIO, TextIO

from training.scratch.plan_runtime import _parse_plan, _topological_order
from training.scratch.persistent_plan_runtime import execute_persistent_plan
from training.scratch.runtime_governance import AuditJournal
from training.scratch.runtime_policy import RuntimePolicy
from training.scratch.task_store import PersistentPlanStore, TaskStoreError
from training.scratch.tool_registry import create_read_only_registry
from training.scratch.tool_runtime import ToolRuntime

PROTOCOL = "kiln.host.v1"
REQUEST_SCHEMA = "kiln.host-request.v1"
RESPONSE_SCHEMA = "kiln.host-response.v1"
MAX_FRAME_BYTES = 256 * 1024
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
MAX_WORKERS = 8
_REQUEST_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_METHODS = frozenset({
    "protocol.describe", "plan.validate", "task.create", "task.get",
    "task.events", "task.run", "task.cancel",
})


class ProtocolError(ValueError):
    """A bounded, safe-to-return protocol error."""


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ProtocolError("duplicate_json_key")
        result[key] = value
    return result


def _reject_constant(_: str) -> None:
    raise ProtocolError("non_finite_json_number")


def _canonical(value: Any) -> bytes:
    try:
        return json.dumps(value, sort_keys=True, ensure_ascii=False,
                          separators=(",", ":"), allow_nan=False).encode("utf-8")
    except (TypeError, ValueError, RecursionError):
        raise ProtocolError("value_must_be_finite_json") from None


def decode_request(line: bytes) -> dict[str, Any]:
    if not isinstance(line, bytes) or len(line) > MAX_FRAME_BYTES:
        raise ProtocolError("request_frame_too_large")
    try:
        value = json.loads(line.decode("utf-8"), object_pairs_hook=_unique_object,
                            parse_constant=_reject_constant)
    except ProtocolError:
        raise
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ProtocolError("invalid_json_frame") from None
    if not isinstance(value, dict):
        raise ProtocolError("request_must_be_object")
    if set(value) != {"schema", "request_id", "method", "params"}:
        raise ProtocolError("invalid_request_envelope")
    if value["schema"] != REQUEST_SCHEMA:
        raise ProtocolError("unsupported_request_schema")
    if not isinstance(value["request_id"], str) or not _REQUEST_ID.fullmatch(value["request_id"]):
        raise ProtocolError("invalid_request_id")
    if not isinstance(value["method"], str) or value["method"] not in _METHODS:
        raise ProtocolError("method_not_supported")
    if not isinstance(value["params"], dict):
        raise ProtocolError("params_must_be_object")
    _canonical(value)
    return value


class FoundryProtocolServer:
    """Narrow RPC facade over host-owned state and the audited read-only runtime."""

    def __init__(self, store: PersistentPlanStore, *,
                 runtime: ToolRuntime | None = None,
                 workspace_id: str | None = None,
                 session_id: str | None = None):
        self.store = store
        self.runtime = runtime
        self.workspace_id = workspace_id
        self.session_id = session_id
        self._active_lock = threading.RLock()
        self._active: dict[str, threading.Event] = {}

    @staticmethod
    def _exact_params(params: dict[str, Any], required: set[str],
                      optional: set[str] | None = None) -> None:
        allowed = required | (optional or set())
        if not required.issubset(params) or not set(params).issubset(allowed):
            raise ProtocolError("invalid_method_parameters")

    @staticmethod
    def _task_id(params: dict[str, Any]) -> str:
        task_id = params.get("task_id")
        if not isinstance(task_id, str) or not _REQUEST_ID.fullmatch(task_id):
            raise ProtocolError("invalid_task_id")
        return task_id

    def dispatch(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        if method == "protocol.describe":
            self._exact_params(params, set())
            return {
                "protocol": PROTOCOL, "methods": sorted(_METHODS),
                "max_request_bytes": MAX_FRAME_BYTES,
                "max_response_bytes": MAX_RESPONSE_BYTES,
                "execution_methods_enabled": self.runtime is not None,
                "execution_tools": list(self.runtime.registry.names) if self.runtime else [],
            }
        if method == "plan.validate":
            self._exact_params(params, {"plan"})
            plan, digest = _parse_plan(params["plan"])
            return {"valid": True, "plan_id": plan.plan_id,
                    "plan_sha256": digest,
                    "ordered_step_ids": _topological_order(plan),
                    "execution_performed": False}
        if method == "task.create":
            self._exact_params(params, {"plan"}, {"task_id", "idempotency_key"})
            plan, _ = _parse_plan(params["plan"])
            if self.workspace_id is not None and plan.workspace_id != self.workspace_id:
                raise ProtocolError("workspace_identity_mismatch")
            if self.session_id is not None and plan.session_id != self.session_id:
                raise ProtocolError("session_identity_mismatch")
            if self.runtime is not None and plan.policy_id != self.runtime.policy.policy_id:
                raise ProtocolError("policy_identity_mismatch")
            return {"task": self.store.create_task(
                params["plan"], task_id=params.get("task_id"),
                idempotency_key=params.get("idempotency_key"),
            )}
        if method == "task.get":
            self._exact_params(params, {"task_id"})
            return {"task": self.store.get_task(self._task_id(params))}
        if method == "task.events":
            self._exact_params(params, {"task_id"})
            task_id = self._task_id(params)
            if self.store.get_task(task_id) is None:
                return {"events": None}
            return {"events": self.store.events(task_id)}
        if method == "task.run":
            self._exact_params(params, {"task_id"})
            task_id = self._task_id(params)
            if self.runtime is None or self.workspace_id is None or self.session_id is None:
                raise ProtocolError("execution_not_configured")
            with self._active_lock:
                if task_id in self._active:
                    raise ProtocolError("task_already_running")
                cancel_event = threading.Event()
                self._active[task_id] = cancel_event
            worker_id = "host-" + uuid.uuid4().hex
            try:
                self.store.recover_expired()
                run = execute_persistent_plan(
                    self.runtime, self.store, task_id, worker_id,
                    workspace_id=self.workspace_id, session_id=self.session_id,
                    cancel_check=cancel_event.is_set,
                )
                return {"run": run}
            finally:
                with self._active_lock:
                    if self._active.get(task_id) is cancel_event:
                        self._active.pop(task_id, None)
        if method == "task.cancel":
            self._exact_params(params, {"task_id"})
            task_id = self._task_id(params)
            with self._active_lock:
                event = self._active.get(task_id)
                if event is not None:
                    event.set()
            return {"task_id": task_id, "cancellation_requested": event is not None}
        raise ProtocolError("method_not_supported")

    def handle_line(self, line: bytes) -> dict[str, Any]:
        request_id: str | None = None
        try:
            request = decode_request(line)
            request_id = request["request_id"]
            result = self.dispatch(request["method"], request["params"])
            response = {"schema": RESPONSE_SCHEMA, "request_id": request_id,
                        "ok": True, "result": result}
        except (ProtocolError, ValueError, TaskStoreError) as exc:
            message = str(exc)
            safe = message if re.fullmatch(r"[A-Za-z0-9_.:, -]{1,160}", message) else "request_rejected"
            response = {"schema": RESPONSE_SCHEMA, "request_id": request_id,
                        "ok": False, "error": {"code": safe}}
        except Exception:
            response = {"schema": RESPONSE_SCHEMA, "request_id": request_id,
                        "ok": False, "error": {"code": "host_internal_error"}}
        if len(_canonical(response)) > MAX_RESPONSE_BYTES:
            response = {"schema": RESPONSE_SCHEMA, "request_id": request_id,
                        "ok": False, "error": {"code": "response_exceeds_size_limit"}}
        return response


def serve(input_stream: BinaryIO, output_stream: TextIO,
          server: FoundryProtocolServer) -> None:
    """Serve bounded JSONL requests concurrently with a reserved cancel path."""
    write_lock = threading.Lock()

    def respond(response: dict[str, Any]) -> None:
        payload = json.dumps(response, ensure_ascii=False,
                             separators=(",", ":"), allow_nan=False) + "\n"
        with write_lock:
            output_stream.write(payload)
            output_stream.flush()

    with ThreadPoolExecutor(max_workers=MAX_WORKERS, thread_name_prefix="kiln-host") as pool:
        futures = []
        while True:
            line = input_stream.readline(MAX_FRAME_BYTES + 2)
            if not line:
                break
            if len(line) > MAX_FRAME_BYTES + 1 or not line.endswith(b"\n"):
                while line and not line.endswith(b"\n"):
                    line = input_stream.readline(8192)
                respond({"schema": RESPONSE_SCHEMA, "request_id": None,
                         "ok": False, "error": {"code": "request_frame_too_large"}})
                continue
            frame = line[:-1]
            try:
                request = decode_request(frame)
            except Exception:
                request = None
            # Cancellation bypasses the task worker queue, so a saturated pool
            # of long-running reads cannot starve the RPC that stops them.
            if request is not None and request["method"] == "task.cancel":
                respond(server.handle_line(frame))
                continue
            future = pool.submit(server.handle_line, frame)
            future.add_done_callback(lambda item: respond(
                item.result() if not item.exception() else {
                    "schema": RESPONSE_SCHEMA, "request_id": None, "ok": False,
                    "error": {"code": "host_internal_error"},
                }
            ))
            futures.append(future)
        for future in futures:
            future.result()


def main() -> int:
    parser = argparse.ArgumentParser(description="Kiln Foundry local host protocol")
    parser.add_argument("--database", required=True)
    parser.add_argument("--workspace", required=True)
    parser.add_argument("--audit", required=True)
    parser.add_argument("--workspace-id", required=True)
    parser.add_argument("--session-id", required=True)
    parser.add_argument("--policy-id", required=True)
    parser.add_argument("--readable-root", action="append", required=True)
    args = parser.parse_args()
    reader = None
    audit = None
    try:
        from pathlib import Path
        for name, value in (("database", args.database), ("workspace", args.workspace),
                            ("audit", args.audit)):
            if not Path(value).is_absolute():
                raise ValueError(f"{name}_path_must_be_absolute")
        policy = RuntimePolicy(
            policy_id=args.policy_id,
            allowed_tools=["inspect_file", "search_files"],
            readable_roots=args.readable_root,
        )
        registry, reader = create_read_only_registry(
            args.workspace, readable_roots=args.readable_root,
        )
        audit = AuditJournal(args.audit)
        runtime = ToolRuntime(registry, policy, audit)
        store = PersistentPlanStore(args.database)
        server = FoundryProtocolServer(
            store, runtime=runtime,
            workspace_id=args.workspace_id, session_id=args.session_id,
        )
        serve(sys.stdin.buffer, sys.stdout, server)
    except Exception as exc:
        print(f"kiln-foundry-host: startup failed ({type(exc).__name__})", file=sys.stderr)
        return 2
    finally:
        if reader is not None:
            reader.close()
        if audit is not None:
            audit.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
