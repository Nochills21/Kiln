from __future__ import annotations

import json
import os

import pytest

from training.scratch.runtime_governance import ApprovalStore, AuditIntegrityError, AuditJournal


@pytest.fixture
def governance(tmp_path):
    audit = AuditJournal(tmp_path / "audit" / "events.jsonl")
    store = ApprovalStore(tmp_path / "state" / "approvals.sqlite3", audit)
    yield store, audit
    audit.close()


def sample_action():
    return {
        "step_id": "edit-1",
        "tool": "write_file",
        "arguments": {"path": "src/app.py", "content": "print('safe')", "overwrite": True},
        "approval_required": True,
    }


def issue(store, action=None, **overrides):
    values = {
        "workspace_id": "workspace-A",
        "session_id": "session-A",
        "policy_id": "policy-A",
        "host_confirmed": True,
        "ttl_seconds": 300,
    }
    values.update(overrides)
    return store.issue(action or sample_action(), **values)


def consume(store, grant, action=None, **overrides):
    values = {"workspace_id": "workspace-A", "session_id": "session-A", "policy_id": "policy-A"}
    values.update(overrides)
    return store.consume(grant["grant_id"], action or sample_action(), **values)


def test_approval_requires_explicit_host_confirmed_consent(governance):
    store, _ = governance
    with pytest.raises(PermissionError):
        issue(store, host_confirmed=False)


def test_grant_is_action_workspace_session_and_policy_bound(governance):
    store, _ = governance
    grant = issue(store)
    with pytest.raises(PermissionError, match="exact action"):
        consume(store, grant, action={**sample_action(), "arguments": {"path": "src/evil.py"}})
    with pytest.raises(PermissionError, match="different workspace"):
        consume(store, grant, workspace_id="workspace-B")
    with pytest.raises(PermissionError, match="different workspace"):
        consume(store, grant, session_id="session-B")
    with pytest.raises(PermissionError, match="different workspace"):
        consume(store, grant, policy_id="policy-B")
    assert consume(store, grant) == {"edit-1": grant["action_sha256"]}


def test_grant_is_one_time_and_cannot_be_replayed(governance):
    store, _ = governance
    grant = issue(store)
    assert consume(store, grant)["edit-1"] == grant["action_sha256"]
    with pytest.raises(PermissionError, match="already been consumed"):
        consume(store, grant)


def test_expired_grant_is_rejected(governance, monkeypatch):
    import training.scratch.runtime_governance as governance_module
    store, _ = governance
    now = [1000.0]
    monkeypatch.setattr(governance_module.time, "time", lambda: now[0])
    grant = issue(store, ttl_seconds=1)
    now[0] = 1002.0
    with pytest.raises(PermissionError, match="expired"):
        consume(store, grant)


def test_invalid_ttl_and_missing_binding_fields_are_rejected(governance):
    store, _ = governance
    with pytest.raises(ValueError):
        issue(store, ttl_seconds=601)
    with pytest.raises(ValueError):
        issue(store, session_id="")


def test_audit_journal_is_append_only_and_hash_chain_verifies(governance):
    _, audit = governance
    first = audit.append("tool.started", {"step_id": "read-1", "tool": "inspect_file"})
    second = audit.append("tool.completed", {"step_id": "read-1", "ok": True})
    assert second["previous_hash"] == first["record_hash"]
    verified = audit.verify()
    assert verified["ok"] is True
    assert verified["records"] == 2
    assert verified["head_hash"] == second["record_hash"]


def test_audit_detects_modified_record(governance):
    _, audit = governance
    audit.append("approval.issued", {"step_id": "edit-1"})
    path = audit.path
    audit.close()
    content = path.read_text(encoding="utf-8").replace("edit-1", "edit-2")
    path.write_text(content, encoding="utf-8")
    with AuditJournal(path) as reopened:
        with pytest.raises(AuditIntegrityError):
            reopened.verify()


def test_audit_detects_truncated_final_record(governance):
    _, audit = governance
    audit.append("tool.started", {"step_id": "x"})
    path = audit.path
    audit.close()
    with path.open("ab") as stream:
        stream.write(b'{"partial":')
    with AuditJournal(path) as reopened:
        with pytest.raises(AuditIntegrityError):
            reopened.verify()


def test_audit_file_permissions_are_private(governance):
    _, audit = governance
    assert os.stat(audit.path).st_mode & 0o777 == 0o600


def test_approval_events_are_written_to_audit_journal(governance):
    store, audit = governance
    grant = issue(store)
    consume(store, grant)
    records = [json.loads(line) for line in audit.path.read_text(encoding="utf-8").splitlines()]
    assert [row["event_type"] for row in records] == [
        "approval.issued", "approval.consumed"
    ]
    assert all("action_sha256" in row["details"] for row in records)


def test_consumed_grant_is_accepted_by_runtime_policy(governance):
    from training.scratch.runtime_policy import RuntimePolicy, authorize_plan
    store, _ = governance
    action = sample_action()
    grant = issue(store, action)
    approved_hashes = consume(store, grant, action)
    policy = RuntimePolicy(
        policy_id="policy-A",
        allowed_tools=["write_file"],
        writable_roots=["src"],
    )
    decision = authorize_plan(
        {"actions": [action]},
        policy,
        approved_action_hashes=approved_hashes,
    )
    assert decision["allowed"] is True
    assert decision["execution_performed"] is False


def test_audit_rejects_non_object_json_record(governance):
    _, audit = governance
    path = audit.path
    audit.close()
    path.write_text("[]\n", encoding="utf-8")
    with AuditJournal(path) as reopened:
        with pytest.raises(AuditIntegrityError):
            reopened.verify()


def test_audit_journal_can_reopen_append_and_verify(tmp_path):
    path = tmp_path / "events.jsonl"
    with AuditJournal(path) as first:
        first.append("one", {"value": 1})
    with AuditJournal(path) as reopened:
        reopened.append("two", {"value": 2})
        verified = reopened.verify()
    assert verified["ok"] is True
    assert verified["records"] == 2


def test_audit_journal_rejects_missing_final_newline(tmp_path):
    path = tmp_path / "events.jsonl"
    with AuditJournal(path) as audit:
        audit.append("one", {"value": 1})
    path.write_bytes(path.read_bytes()[:-1])
    with AuditJournal(path) as reopened:
        with pytest.raises(AuditIntegrityError, match="incomplete record"):
            reopened.verify()


def test_audit_journal_serializes_concurrent_appends(tmp_path):
    from concurrent.futures import ThreadPoolExecutor

    path = tmp_path / "concurrent.jsonl"
    first = AuditJournal(path)
    second = AuditJournal(path)
    try:
        def write(index):
            journal = first if index % 2 == 0 else second
            journal.append("concurrent.event", {"index": index})

        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(write, range(24)))
        assert first.verify()["records"] == 24
    finally:
        first.close()
        second.close()



def test_audit_journal_uses_seek_read_fallback_without_pread(tmp_path, monkeypatch):
    monkeypatch.delattr(os, "pread")
    path = tmp_path / "fallback.jsonl"
    with AuditJournal(path) as audit:
        audit.append("fallback.test", {"ok": True})
        assert audit.verify()["records"] == 1


def test_windows_audit_lock_adapter_uses_byte_range_lock(monkeypatch):
    import training.scratch.runtime_governance as module

    calls = []

    class FakeMsvcrt:
        LK_LOCK = 1
        LK_UNLCK = 2

        @staticmethod
        def locking(fd, mode, count):
            calls.append(("locking", fd, mode, count))

    monkeypatch.setattr(module, "_WINDOWS", True)
    monkeypatch.setattr(module, "msvcrt", FakeMsvcrt, raising=False)
    monkeypatch.setattr(module.os, "lseek",
                        lambda fd, offset, whence: calls.append(("seek", fd, offset, whence)))
    module._lock_file(17)
    module._unlock_file(17)
    assert [item[0] for item in calls] == ["seek", "locking", "seek", "locking"]
    assert calls[1] == ("locking", 17, FakeMsvcrt.LK_LOCK, 1)
    assert calls[3] == ("locking", 17, FakeMsvcrt.LK_UNLCK, 1)
