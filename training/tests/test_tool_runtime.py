from __future__ import annotations

import json

import pytest
from pydantic import BaseModel, ConfigDict

from training.scratch.runtime_governance import AuditJournal
from training.scratch.runtime_policy import RuntimePolicy
from training.scratch.tool_registry import ToolRegistry, ToolSpec, create_read_only_registry
from training.scratch.tool_runtime import ToolRuntime


def make_policy():
    return RuntimePolicy(
        policy_id="runtime-test",
        allowed_tools=["inspect_file", "search_files"],
        readable_roots=["src"],
    )


@pytest.fixture
def runtime(tmp_path):
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "app.py").write_text("print('hello')\n", encoding="utf-8")
    registry, reader = create_read_only_registry(tmp_path, readable_roots=["src"])
    audit = AuditJournal(tmp_path / "state" / "audit.jsonl")
    instance = ToolRuntime(registry, make_policy(), audit)
    yield instance, audit
    audit.close()
    reader.close()


def test_read_only_call_is_dispatched_and_audited_without_file_contents(runtime):
    instance, audit = runtime
    result = instance.execute({
        "step_id": "read-1",
        "tool": "inspect_file",
        "arguments": {"path": "src/app.py"},
    })
    assert result["ok"] is True
    assert result["execution_performed"] is True
    assert result["audit_status"] == "recorded"
    rows = [json.loads(line) for line in audit.path.read_text(encoding="utf-8").splitlines()]
    assert [row["event_type"] for row in rows] == ["tool.call_received", "tool.completed"]
    serialized = audit.path.read_text(encoding="utf-8")
    assert "print('hello')" not in serialized
    assert '"content"' not in serialized
    assert all("action_sha256" in row["details"] for row in rows)
    assert audit.verify()["ok"] is True


def test_policy_denial_is_audited_and_never_claims_execution(runtime):
    instance, audit = runtime
    result = instance.execute({
        "step_id": "read-outside",
        "tool": "inspect_file",
        "arguments": {"path": "secrets.txt"},
    })
    assert result["ok"] is False
    assert result["status"] == "policy_denied"
    assert result["execution_performed"] is False
    rows = [json.loads(line) for line in audit.path.read_text(encoding="utf-8").splitlines()]
    assert rows[-1]["event_type"] == "tool.policy_denied"


def test_unknown_tool_is_audited_as_failure(runtime):
    instance, audit = runtime
    result = instance.execute({
        "step_id": "unknown-1",
        "tool": "run_command",
        "arguments": {"argv": ["echo", "unsafe"]},
    })
    assert result["status"] == "tool_not_registered"
    assert result["execution_performed"] is False
    rows = [json.loads(line) for line in audit.path.read_text(encoding="utf-8").splitlines()]
    assert rows[-1]["event_type"] == "tool.failed"


def test_audit_admission_failure_prevents_handler_execution(tmp_path):
    class BrokenAudit:
        def append(self, *_args, **_kwargs):
            raise OSError("disk unavailable")

    class Args(BaseModel):
        model_config = ConfigDict(extra="forbid")
        path: str

    calls = []
    registry = ToolRegistry([
        ToolSpec("inspect_file", Args, lambda args: calls.append(args.path) or {"content": "x"})
    ])
    instance = ToolRuntime(registry, make_policy(), BrokenAudit())
    result = instance.execute({
        "step_id": "blocked-1",
        "tool": "inspect_file",
        "arguments": {"path": "src/app.py"},
    })
    assert result["status"] == "audit_unavailable"
    assert result["execution_performed"] is False
    assert calls == []


def test_completion_audit_failure_is_explicit_after_read(tmp_path):
    class FailsOnSecondAppend:
        def __init__(self):
            self.count = 0

        def append(self, *_args, **_kwargs):
            self.count += 1
            if self.count == 2:
                raise OSError("disk full")

    class Args(BaseModel):
        model_config = ConfigDict(extra="forbid")
        path: str

    calls = []
    registry = ToolRegistry([
        ToolSpec("inspect_file", Args, lambda args: calls.append(args.path) or {"sha256": "abc"})
    ])
    instance = ToolRuntime(registry, make_policy(), FailsOnSecondAppend())
    result = instance.execute({
        "step_id": "read-2",
        "tool": "inspect_file",
        "arguments": {"path": "src/app.py"},
    })
    assert calls == ["src/app.py"]
    assert result["ok"] is True
    assert result["execution_performed"] is True
    assert result["audit_status"] == "completion_write_failed"
    assert "could not be persisted" in result["audit_warning"]


def test_runtime_rejects_registry_with_mutating_tools():
    class Args(BaseModel):
        model_config = ConfigDict(extra="forbid")

    registry = ToolRegistry([ToolSpec("inspect_file", Args, lambda _args: {})])
    assert registry.names == ("inspect_file",)


def test_handler_failure_is_reported_as_executed_and_audited(tmp_path):
    class Args(BaseModel):
        model_config = ConfigDict(extra="forbid")
        path: str

    def broken_handler(_args):
        raise OSError("read failed")

    registry = ToolRegistry([ToolSpec("inspect_file", Args, broken_handler)])
    audit = AuditJournal(tmp_path / "audit.jsonl")
    try:
        result = ToolRuntime(registry, make_policy(), audit).execute({
            "step_id": "failed-read",
            "tool": "inspect_file",
            "arguments": {"path": "src/app.py"},
        })
        assert result["status"] == "tool_error"
        assert result["execution_performed"] is True
        assert result["audit_status"] == "recorded"
        rows = [json.loads(line) for line in audit.path.read_text(encoding="utf-8").splitlines()]
        assert rows[-1]["event_type"] == "tool.failed"
    finally:
        audit.close()


def test_completion_audit_failure_after_policy_denial_does_not_claim_execution(tmp_path):
    class FailsOnSecondAppend:
        def __init__(self):
            self.count = 0

        def append(self, *_args, **_kwargs):
            self.count += 1
            if self.count == 2:
                raise OSError("disk full")

    class Args(BaseModel):
        model_config = ConfigDict(extra="forbid")
        path: str

    registry = ToolRegistry([ToolSpec("inspect_file", Args, lambda _args: {"content": "never called"})])
    result = ToolRuntime(registry, make_policy(), FailsOnSecondAppend()).execute({
        "step_id": "denied-2",
        "tool": "inspect_file",
        "arguments": {"path": "private/key.txt"},
    })
    assert result["status"] == "policy_denied"
    assert result["execution_performed"] is False
    assert result["audit_status"] == "completion_write_failed"


def test_registry_refuses_mutating_tool_registration():
    class Args(BaseModel):
        model_config = ConfigDict(extra="forbid")

    with pytest.raises(Exception, match="only accepts the built-in read-only"):
        ToolRegistry([ToolSpec("write_file", Args, lambda _args: {}, read_only=False)])


def test_audit_runtime_handles_invalid_envelope_without_leaking_payload(tmp_path):
    audit = AuditJournal(tmp_path / "audit.jsonl")
    registry, reader = create_read_only_registry(tmp_path, readable_roots=["src"])
    try:
        result = ToolRuntime(registry, make_policy(), audit).execute({
            "step_id": "bad-call",
            "tool": "inspect_file",
            "arguments": {"path": "src/app.py", "secret": "TOP-SECRET"},
        })
        assert result["ok"] is False
        assert result["status"] == "invalid_arguments"
        assert "TOP-SECRET" not in audit.path.read_text(encoding="utf-8")
    finally:
        audit.close()
        reader.close()


@pytest.mark.parametrize("call", [
    None,
    [],
    {"step_id": "x", "tool": [], "arguments": {}},
    {"step_id": "x", "tool": "inspect_file", "arguments": []},
    {"step_id": "x", "tool": "inspect_file", "arguments": {}, "approval_required": "yes"},
    {"step_id": "x" * 129, "tool": "inspect_file", "arguments": {}},
    {"step_id": "x", "tool": "inspect_file", "arguments": {}, "unexpected": "secret"},
])
def test_runtime_rejects_invalid_envelopes_and_audits_without_echoing_payload(tmp_path, call):
    audit = AuditJournal(tmp_path / "audit.jsonl")
    registry, reader = create_read_only_registry(tmp_path, readable_roots=["src"])
    try:
        result = ToolRuntime(registry, make_policy(), audit).execute(call)
        assert result["status"] == "invalid_call"
        assert result["execution_performed"] is False
        assert result["audit_status"] == "recorded"
        journal = audit.path.read_text(encoding="utf-8")
        assert "unexpected" not in journal
        assert "secret" not in journal
        assert audit.verify()["ok"] is True
    finally:
        audit.close()
        reader.close()


def test_runtime_rejects_oversized_call_before_dispatch(tmp_path):
    class Args(BaseModel):
        model_config = ConfigDict(extra="forbid")
        path: str

    calls = []
    registry = ToolRegistry([ToolSpec("inspect_file", Args, lambda args: calls.append(args.path) or {})])
    audit = AuditJournal(tmp_path / "audit.jsonl")
    try:
        runtime = ToolRuntime(registry, make_policy(), audit, max_call_bytes=1024)
        result = runtime.execute({
            "step_id": "large",
            "tool": "inspect_file",
            "arguments": {"path": "src/" + "a" * 2000},
        })
        assert result["status"] == "invalid_call"
        assert result["output"]["error"] == "call_exceeds_size_limit"
        assert calls == []
        assert "a" * 100 not in audit.path.read_text(encoding="utf-8")
    finally:
        audit.close()


def test_runtime_rejects_non_finite_or_non_json_payloads(tmp_path):
    audit = AuditJournal(tmp_path / "audit.jsonl")
    registry, reader = create_read_only_registry(tmp_path, readable_roots=["src"])
    try:
        runtime = ToolRuntime(registry, make_policy(), audit)
        for invalid in (float("nan"), object()):
            result = runtime.execute({
                "step_id": "bad-json",
                "tool": "inspect_file",
                "arguments": {"path": "src/app.py", "unexpected": invalid},
            })
            assert result["status"] == "invalid_call"
            assert result["output"]["error"] == "call_must_be_finite_json"
        assert audit.verify()["ok"] is True
    finally:
        audit.close()
        reader.close()


def test_registry_validation_errors_never_echo_untrusted_argument_values(tmp_path):
    class Args(BaseModel):
        model_config = ConfigDict(extra="forbid")
        path: str

    registry = ToolRegistry([ToolSpec("inspect_file", Args, lambda _args: {})])
    result = registry.execute({
        "step_id": "bad-args",
        "tool": "inspect_file",
        "arguments": {"path": "src/app.py", "api_key": "TOP-SECRET"},
    }, policy=make_policy())
    assert result["status"] == "invalid_arguments"
    assert "TOP-SECRET" not in json.dumps(result)
    assert result["output"]["issues"][0]["code"] == "extra_forbidden"


def test_runtime_freezes_registry_and_snapshots_host_policy(tmp_path):
    from training.scratch.tool_registry import InspectFileArguments, ToolRegistryError, ToolSpec

    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "app.py").write_text("stable", encoding="utf-8")
    registry, reader = create_read_only_registry(tmp_path, readable_roots=["src"])
    policy = make_policy()
    audit = AuditJournal(tmp_path / "audit.jsonl")
    try:
        runtime = ToolRuntime(registry, policy, audit)
        assert registry.frozen is True
        policy.allowed_tools.clear()
        policy.readable_roots.clear()
        result = runtime.execute({
            "step_id": "snapshot",
            "tool": "inspect_file",
            "arguments": {"path": "src/app.py"},
        })
        assert result["ok"] is True
        with pytest.raises(ToolRegistryError, match="frozen"):
            registry.register(ToolSpec("inspect_file", InspectFileArguments, lambda _args: {}))
    finally:
        audit.close()
        reader.close()
