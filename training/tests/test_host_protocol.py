import json

import pytest

from training.scratch.host_protocol import (
    FoundryProtocolServer,
    MAX_FRAME_BYTES,
    ProtocolError,
    REQUEST_SCHEMA,
    RESPONSE_SCHEMA,
    decode_request,
)
from training.scratch.task_store import PersistentPlanStore


def plan():
    return {
        "schema_version": "kiln.agent-plan.v1",
        "plan_id": "protocol-plan",
        "workspace_id": "workspace-a",
        "session_id": "session-a",
        "policy_id": "policy-a",
        "steps": [
            {"step_id": "inspect", "tool": "inspect_file",
             "arguments": {"path": "README.md"}, "depends_on": []}
        ],
    }


def request(method, params, request_id="request-1"):
    return {"schema": REQUEST_SCHEMA, "request_id": request_id,
            "method": method, "params": params}


def test_protocol_describe_is_versioned_and_disables_execution(tmp_path):
    server = FoundryProtocolServer(PersistentPlanStore(tmp_path / "tasks.sqlite"))
    response = server.handle_line(json.dumps(request("protocol.describe", {})).encode())
    assert response["schema"] == RESPONSE_SCHEMA
    assert response["ok"] is True
    assert response["result"]["protocol"] == "kiln.host.v1"
    assert response["result"]["execution_methods_enabled"] is False


def test_plan_validate_returns_hash_and_stable_order_without_execution(tmp_path):
    server = FoundryProtocolServer(PersistentPlanStore(tmp_path / "tasks.sqlite"))
    raw = plan()
    raw["steps"].append({"step_id": "inspect-second", "tool": "inspect_file",
                         "arguments": {"path": "BRAIN.md"}, "depends_on": ["inspect"]})
    response = server.handle_line(json.dumps(request("plan.validate", {"plan": raw})).encode())
    assert response["ok"] is True
    assert response["result"]["ordered_step_ids"] == ["inspect", "inspect-second"]
    assert len(response["result"]["plan_sha256"]) == 64
    assert response["result"]["execution_performed"] is False


def test_task_create_get_and_events_round_trip(tmp_path):
    server = FoundryProtocolServer(PersistentPlanStore(tmp_path / "tasks.sqlite"))
    created = server.handle_line(json.dumps(request(
        "task.create", {"plan": plan(), "task_id": "task-1", "idempotency_key": "idem-1"}
    )).encode())
    assert created["ok"] is True
    assert created["result"]["task"]["status"] == "queued"
    fetched = server.handle_line(json.dumps(request("task.get", {"task_id": "task-1"})).encode())
    assert fetched["ok"] is True
    assert fetched["result"]["task"]["plan_id"] == "protocol-plan"
    events = server.handle_line(json.dumps(request("task.events", {"task_id": "task-1"})).encode())
    assert events["ok"] is True
    assert events["result"]["events"][0]["event_type"] == "task.created"


def test_missing_task_is_explicit_null(tmp_path):
    server = FoundryProtocolServer(PersistentPlanStore(tmp_path / "tasks.sqlite"))
    response = server.handle_line(json.dumps(request("task.get", {"task_id": "missing"})).encode())
    assert response["ok"] is True
    assert response["result"]["task"] is None


@pytest.mark.parametrize("raw,code", [
    (b"[]", "request_must_be_object"),
    (b'{"schema":"kiln.host-request.v1","schema":"x"}', "duplicate_json_key"),
    (b'{"schema":"kiln.host-request.v1","request_id":"x","method":"task.run","params":{}}', "method_not_supported"),
    (b'{"schema":"kiln.host-request.v1","request_id":"x","method":"protocol.describe","params":{"extra":1}}', "invalid_method_parameters"),
])
def test_protocol_rejects_malformed_envelopes_and_unknown_fields(tmp_path, raw, code):
    server = FoundryProtocolServer(PersistentPlanStore(tmp_path / "tasks.sqlite"))
    response = server.handle_line(raw)
    assert response["ok"] is False
    assert response["error"]["code"] == code


def test_non_finite_json_is_rejected():
    with pytest.raises(ProtocolError, match="non_finite_json_number"):
        decode_request(b'{"schema":"kiln.host-request.v1","request_id":"x","method":"protocol.describe","params":{"n":NaN}}')


def test_frame_limit_is_enforced():
    with pytest.raises(ProtocolError, match="request_frame_too_large"):
        decode_request(b" " * (MAX_FRAME_BYTES + 1))


def test_invalid_plan_does_not_leak_values(tmp_path):
    server = FoundryProtocolServer(PersistentPlanStore(tmp_path / "tasks.sqlite"))
    raw = plan()
    raw["unexpected_secret"] = "do-not-echo"
    response = server.handle_line(json.dumps(request("plan.validate", {"plan": raw})).encode())
    assert response["ok"] is False
    assert "do-not-echo" not in json.dumps(response)
