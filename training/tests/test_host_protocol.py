import json
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest

from training.scratch import host_protocol
from training.scratch.host_protocol import (
    FoundryProtocolServer, MAX_FRAME_BYTES, ProtocolError,
    REQUEST_SCHEMA, RESPONSE_SCHEMA, decode_request,
)
from training.scratch.runtime_governance import AuditJournal
from training.scratch.runtime_policy import RuntimePolicy
from training.scratch.task_store import PersistentPlanStore
from training.scratch.tool_registry import create_read_only_registry
from training.scratch.tool_runtime import ToolRuntime


def plan():
    return {
        "schema_version": "kiln.agent-plan.v1",
        "plan_id": "protocol-plan",
        "workspace_id": "workspace-a",
        "session_id": "session-a",
        "policy_id": "policy-a",
        "steps": [
            {"step_id": "inspect", "tool": "inspect_file",
             "arguments": {"path": "src/README.md"}, "depends_on": []}
        ],
    }


def request(method, params, request_id="request-1"):
    return {"schema": REQUEST_SCHEMA, "request_id": request_id,
            "method": method, "params": params}


def configured_host(tmp_path):
    workspace = tmp_path / "workspace"
    (workspace / "src").mkdir(parents=True)
    (workspace / "src" / "README.md").write_text("Foundry host integration", encoding="utf-8")
    registry, reader = create_read_only_registry(workspace, readable_roots=["src"])
    audit = AuditJournal(tmp_path / "state" / "audit.jsonl")
    policy = RuntimePolicy(policy_id="policy-a",
                           allowed_tools=["inspect_file", "search_files"],
                           readable_roots=["src"])
    runtime = ToolRuntime(registry, policy, audit)
    store = PersistentPlanStore(tmp_path / "state" / "tasks.sqlite")
    server = FoundryProtocolServer(store, runtime=runtime,
                                   workspace_id="workspace-a", session_id="session-a")
    return server, store, audit, reader


def test_protocol_describe_reports_execution_boundary(tmp_path):
    server, _, audit, reader = configured_host(tmp_path)
    try:
        response = server.handle_line(json.dumps(request("protocol.describe", {})).encode())
        assert response["schema"] == RESPONSE_SCHEMA
        assert response["ok"] is True
        assert response["result"]["protocol"] == "kiln.host.v1"
        assert response["result"]["execution_methods_enabled"] is True
        assert response["result"]["execution_tools"] == ["inspect_file", "search_files"]
    finally:
        audit.close()
        reader.close()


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


def test_task_create_get_events_and_execution_round_trip(tmp_path):
    server, store, audit, reader = configured_host(tmp_path)
    try:
        created = server.handle_line(json.dumps(request(
            "task.create", {"plan": plan(), "task_id": "task-1", "idempotency_key": "idem-1"}
        )).encode())
        assert created["ok"] is True
        assert created["result"]["task"]["status"] == "queued"
        run = server.handle_line(json.dumps(request("task.run", {"task_id": "task-1"})).encode())
        assert run["ok"] is True
        assert run["result"]["run"]["status"] == "completed"
        assert run["result"]["run"]["steps"][0]["tool_result"]["output"]["content"] == "Foundry host integration"
        assert store.get_task("task-1")["status"] == "completed"
        assert any('"event_type":"tool.completed"' in line for line in audit.path.read_text().splitlines())
        fetched = server.handle_line(json.dumps(request("task.get", {"task_id": "task-1"})).encode())
        assert fetched["ok"] is True
        assert fetched["result"]["task"]["plan_id"] == "protocol-plan"
        events = server.handle_line(json.dumps(request("task.events", {"task_id": "task-1"})).encode())
        assert events["ok"] is True
        assert events["result"]["events"][0]["event_type"] == "task.created"
    finally:
        audit.close()
        reader.close()


def test_host_rejects_task_plan_with_wrong_workspace_identity(tmp_path):
    server, _, audit, reader = configured_host(tmp_path)
    try:
        raw = plan()
        raw["workspace_id"] = "attacker-workspace"
        response = server.handle_line(json.dumps(request("task.create", {"plan": raw})).encode())
        assert response["ok"] is False
        assert response["error"]["code"] == "workspace_identity_mismatch"
    finally:
        audit.close()
        reader.close()


def test_cancel_rpc_signals_running_plan_from_another_protocol_worker(tmp_path, monkeypatch):
    server, _, audit, reader = configured_host(tmp_path)
    started = threading.Event()
    release = threading.Event()
    observed = {}

    def fake_execute(runtime, store, task_id, worker_id, **kwargs):
        started.set()
        observed["cancelled"] = kwargs["cancel_check"]()
        release.wait(timeout=2)
        observed["cancelled_after"] = kwargs["cancel_check"]()
        return {"status": "cancelled", "execution_performed": False}

    monkeypatch.setattr(host_protocol, "execute_persistent_plan", fake_execute)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            running = pool.submit(server.dispatch, "task.run", {"task_id": "task-1"})
            assert started.wait(timeout=1)
            cancelled = server.dispatch("task.cancel", {"task_id": "task-1"})
            observed["cancel_rpc"] = cancelled["cancellation_requested"]
            release.set()
            result = running.result(timeout=2)
        assert observed["cancel_rpc"] is True
        assert observed["cancelled_after"] is True
        assert result["run"]["status"] == "cancelled"
    finally:
        release.set()
        audit.close()
        reader.close()


def test_missing_task_is_explicit_null(tmp_path):
    server = FoundryProtocolServer(PersistentPlanStore(tmp_path / "tasks.sqlite"))
    response = server.handle_line(json.dumps(request("task.get", {"task_id": "missing"})).encode())
    assert response["ok"] is True
    assert response["result"]["task"] is None


@pytest.mark.parametrize("raw,code", [
    (b"[]", "request_must_be_object"),
    (b'{"schema":"kiln.host-request.v1","schema":"x"}', "duplicate_json_key"),
    (b'{"schema":"kiln.host-request.v1","request_id":"x","method":"task.shell","params":{}}', "method_not_supported"),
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
