"""Versioned JSONL IPC for the local Node host and Foundry task store.

The protocol exposes task admission and read-only task metadata only. It does
not execute plans or expose a generic Python method dispatcher.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from typing import Any, BinaryIO, TextIO

from training.scratch.plan_runtime import _parse_plan, _topological_order
from training.scratch.task_store import PersistentPlanStore, TaskStoreError

PROTOCOL = "kiln.host.v1"
REQUEST_SCHEMA = "kiln.host-request.v1"
RESPONSE_SCHEMA = "kiln.host-response.v1"
MAX_FRAME_BYTES = 256 * 1024
MAX_RESPONSE_BYTES = 1024 * 1024
_REQUEST_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_METHODS = frozenset({"protocol.describe", "plan.validate", "task.create", "task.get", "task.events"})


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
    """Narrow RPC facade over plan validation and persistent task metadata."""

    def __init__(self, store: PersistentPlanStore):
        self.store = store

    @staticmethod
    def _exact_params(params: dict[str, Any], required: set[str], optional: set[str] | None = None) -> None:
        allowed = required | (optional or set())
        if not required.issubset(params) or not set(params).issubset(allowed):
            raise ProtocolError("invalid_method_parameters")

    def dispatch(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        if method == "protocol.describe":
            self._exact_params(params, set())
            return {"protocol": PROTOCOL, "methods": sorted(_METHODS),
                    "max_request_bytes": MAX_FRAME_BYTES,
                    "max_response_bytes": MAX_RESPONSE_BYTES,
                    "execution_methods_enabled": False}
        if method == "plan.validate":
            self._exact_params(params, {"plan"})
            plan, digest = _parse_plan(params["plan"])
            return {"valid": True, "plan_id": plan.plan_id,
                    "plan_sha256": digest,
                    "ordered_step_ids": _topological_order(plan),
                    "execution_performed": False}
        if method == "task.create":
            self._exact_params(params, {"plan"}, {"task_id", "idempotency_key"})
            task = self.store.create_task(params["plan"],
                                          task_id=params.get("task_id"),
                                          idempotency_key=params.get("idempotency_key"))
            return {"task": task}
        if method == "task.get":
            self._exact_params(params, {"task_id"})
            task_id = params["task_id"]
            if not isinstance(task_id, str) or not _REQUEST_ID.fullmatch(task_id):
                raise ProtocolError("invalid_task_id")
            return {"task": self.store.get_task(task_id)}
        if method == "task.events":
            self._exact_params(params, {"task_id"})
            task_id = params["task_id"]
            if not isinstance(task_id, str) or not _REQUEST_ID.fullmatch(task_id):
                raise ProtocolError("invalid_task_id")
            if self.store.get_task(task_id) is None:
                return {"events": None}
            return {"events": self.store.events(task_id)}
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


def serve(input_stream: BinaryIO, output_stream: TextIO, server: FoundryProtocolServer) -> None:
    """Serve one bounded JSON object per line; stdout is reserved for protocol."""
    while True:
        line = input_stream.readline(MAX_FRAME_BYTES + 2)
        if not line:
            return
        if len(line) > MAX_FRAME_BYTES + 1 or not line.endswith(b"\n"):
            while line and not line.endswith(b"\n"):
                line = input_stream.readline(8192)
            response = {"schema": RESPONSE_SCHEMA, "request_id": None,
                        "ok": False, "error": {"code": "request_frame_too_large"}}
        else:
            response = server.handle_line(line[:-1])
        output_stream.write(json.dumps(response, ensure_ascii=False,
                                       separators=(",", ":"), allow_nan=False) + "\n")
        output_stream.flush()


def main() -> int:
    parser = argparse.ArgumentParser(description="Kiln Foundry local host protocol")
    parser.add_argument("--database", required=True, help="host-owned SQLite task database")
    args = parser.parse_args()
    try:
        store = PersistentPlanStore(args.database)
        serve(sys.stdin.buffer, sys.stdout, FoundryProtocolServer(store))
    except Exception as exc:
        print(f"kiln-foundry-host: startup failed ({type(exc).__name__})", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
