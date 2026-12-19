"""Host-owned approval grants and hash-chained audit journal.

This module does not expose approvals to model output and executes no tools.
The caller must invoke issue() only after a real host UI/user-consent event.
"""
from __future__ import annotations

from contextlib import closing
import hashlib
import json
import os
import sqlite3
import stat
import threading
import time
import uuid
from pathlib import Path
from typing import Any

if os.name == "nt":
    import msvcrt
else:
    import fcntl

_WINDOWS = os.name == "nt"

from training.scratch.runtime_policy import action_approval_digest


def _lock_file(fd: int) -> None:
    if _WINDOWS:
        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_LOCK, 1)
    else:
        fcntl.flock(fd, fcntl.LOCK_EX)


def _unlock_file(fd: int) -> None:
    if _WINDOWS:
        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
    else:
        fcntl.flock(fd, fcntl.LOCK_UN)


def _canonical(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


class AuditIntegrityError(RuntimeError):
    """Raised when an audit journal is malformed or its hash chain is broken."""


class AuditJournal:
    """Append-only JSONL journal with a verifiable SHA-256 hash chain.

    This detects accidental edits/reordering/truncation. It is not a signed
    remote transparency log: a privileged attacker able to rewrite the entire
    file can recompute the chain. Protect and externally anchor it in production.
    """

    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if self.path.is_symlink():
            raise ValueError("audit journal cannot be a symlink")
        flags = os.O_CREAT | os.O_RDWR | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0)
        self._fd = os.open(self.path, flags, 0o600)
        self._thread_lock = threading.RLock()
        info = os.fstat(self._fd)
        if not stat.S_ISREG(info.st_mode):
            os.close(self._fd)
            raise ValueError("audit journal must be a regular file")
        os.fchmod(self._fd, 0o600)

    def close(self) -> None:
        with self._thread_lock:
            if self._fd is not None:
                os.close(self._fd)
                self._fd = None

    def __enter__(self) -> "AuditJournal":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def _read_and_verify_locked(self) -> tuple[int, str]:
        size = os.fstat(self._fd).st_size
        if hasattr(os, "pread"):
            raw = os.pread(self._fd, size, 0)
        else:
            os.lseek(self._fd, 0, os.SEEK_SET)
            chunks = []
            remaining = size
            while remaining:
                chunk = os.read(self._fd, min(remaining, 1024 * 1024))
                if not chunk:
                    break
                chunks.append(chunk)
                remaining -= len(chunk)
            raw = b"".join(chunks)
        if len(raw) != size:
            raise AuditIntegrityError("could not read complete audit journal")
        previous = "0" * 64
        count = 0
        if raw and not raw.endswith(b"\n"):
            raise AuditIntegrityError("audit journal ends with an incomplete record")
        for line_number, line in enumerate(raw.splitlines(), start=1):
            try:
                record = json.loads(line)
                if not isinstance(record, dict):
                    raise ValueError("record must be a JSON object")
                supplied_hash = record.pop("record_hash")
                if record.get("sequence") != line_number or record.get("previous_hash") != previous:
                    raise ValueError("sequence or previous hash mismatch")
                expected_hash = hashlib.sha256(_canonical(record)).hexdigest()
                if supplied_hash != expected_hash:
                    raise ValueError("record hash mismatch")
            except (ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
                raise AuditIntegrityError(f"audit integrity failure at line {line_number}: {exc}") from exc
            previous = supplied_hash
            count += 1
        return count, previous

    def verify(self) -> dict[str, Any]:
        with self._thread_lock:
            if self._fd is None:
                raise RuntimeError("audit journal is closed")
            _lock_file(self._fd)
            try:
                count, head = self._read_and_verify_locked()
                return {"ok": True, "records": count, "head_hash": head}
            finally:
                _unlock_file(self._fd)

    def append(self, event_type: str, details: dict[str, Any]) -> dict[str, Any]:
        if not event_type or len(event_type) > 80 or not isinstance(details, dict):
            raise ValueError("event_type and details are invalid")
        with self._thread_lock:
            if self._fd is None:
                raise RuntimeError("audit journal is closed")
            _lock_file(self._fd)
            try:
                count, previous = self._read_and_verify_locked()
                record = {
                    "sequence": count + 1,
                    "timestamp_unix": time.time(),
                    "event_type": event_type,
                    "details": details,
                    "previous_hash": previous,
                }
                record["record_hash"] = hashlib.sha256(_canonical(record)).hexdigest()
                payload = _canonical(record) + b"\n"
                view = memoryview(payload)
                while view:
                    written = os.write(self._fd, view)
                    if written <= 0:
                        raise OSError("audit journal append made no progress")
                    view = view[written:]
                os.fsync(self._fd)
                return record
            finally:
                _unlock_file(self._fd)


class ApprovalStore:
    """SQLite-backed one-time grants bound to action, workspace, session and policy."""

    def __init__(self, database: str | Path, audit: AuditJournal):
        self.database = Path(database)
        self.database.parent.mkdir(parents=True, exist_ok=True)
        if self.database.is_symlink():
            raise ValueError("approval database cannot be a symlink")
        self.audit = audit
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.database, timeout=10, isolation_level=None)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA synchronous=FULL")
        return connection

    def _initialize(self) -> None:
        with closing(self._connect()) as connection:
            connection.execute("PRAGMA journal_mode=DELETE")
            connection.execute("PRAGMA synchronous=FULL")
            connection.execute("""
                CREATE TABLE IF NOT EXISTS approvals (
                    grant_id TEXT PRIMARY KEY,
                    action_hash TEXT NOT NULL,
                    step_id TEXT NOT NULL,
                    workspace_id TEXT NOT NULL,
                    session_id TEXT NOT NULL,
                    policy_id TEXT NOT NULL,
                    issued_at REAL NOT NULL,
                    expires_at REAL NOT NULL,
                    status TEXT NOT NULL CHECK(status IN ('issued', 'consumed'))
                )
            """)
        if self.database.exists():
            os.chmod(self.database, 0o600)

    def issue(
        self,
        action: dict[str, Any],
        *,
        workspace_id: str,
        session_id: str,
        policy_id: str,
        host_confirmed: bool,
        ttl_seconds: int = 300,
    ) -> dict[str, Any]:
        """Issue a grant only when the trusted host confirms an actual consent event."""
        if host_confirmed is not True:
            raise PermissionError("approval requires explicit host-confirmed user consent")
        if not all(isinstance(item, str) and item.strip() for item in (workspace_id, session_id, policy_id)):
            raise ValueError("workspace_id, session_id and policy_id are required")
        if not isinstance(action, dict) or not isinstance(action.get("step_id"), str) or not action["step_id"].strip():
            raise ValueError("action must include a non-empty step_id")
        if not 1 <= ttl_seconds <= 600:
            raise ValueError("approval lifetime must be between 1 and 600 seconds")
        digest = action_approval_digest(action)
        grant_id = str(uuid.uuid4())
        now = time.time()
        expires = now + ttl_seconds
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                connection.execute(
                    "INSERT INTO approvals VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'issued')",
                    (grant_id, digest, action["step_id"], workspace_id, session_id, policy_id, now, expires),
                )
                self.audit.append("approval.issued", {
                    "grant_id": grant_id, "step_id": action["step_id"], "action_sha256": digest,
                    "workspace_id": workspace_id, "session_id": session_id, "policy_id": policy_id,
                    "expires_at": expires,
                })
                connection.commit()
            except Exception:
                connection.rollback()
                raise
        return {"grant_id": grant_id, "step_id": action["step_id"], "action_sha256": digest, "expires_at": expires}

    def consume(
        self,
        grant_id: str,
        action: dict[str, Any],
        *,
        workspace_id: str,
        session_id: str,
        policy_id: str,
    ) -> dict[str, str]:
        """Atomically consume a matching, unexpired grant exactly once."""
        if not isinstance(grant_id, str) or not grant_id:
            raise PermissionError("missing approval grant")
        digest = action_approval_digest(action)
        now = time.time()
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                row = connection.execute("SELECT * FROM approvals WHERE grant_id = ?", (grant_id,)).fetchone()
                reason = None
                if row is None:
                    reason = "unknown grant"
                elif row["status"] != "issued":
                    reason = "grant has already been consumed"
                elif row["expires_at"] <= now:
                    reason = "grant has expired"
                elif row["action_hash"] != digest or row["step_id"] != action.get("step_id"):
                    reason = "grant does not match this exact action"
                elif row["workspace_id"] != workspace_id or row["session_id"] != session_id or row["policy_id"] != policy_id:
                    reason = "grant belongs to a different workspace, session or policy"
                if reason:
                    self.audit.append("approval.denied", {
                        "grant_id": grant_id, "action_sha256": digest, "reason": reason,
                        "workspace_id": workspace_id, "session_id": session_id, "policy_id": policy_id,
                    })
                    connection.commit()
                    raise PermissionError(reason)
                updated = connection.execute(
                    "UPDATE approvals SET status='consumed' WHERE grant_id=? AND status='issued'",
                    (grant_id,),
                ).rowcount
                if updated != 1:
                    raise PermissionError("grant could not be consumed")
                self.audit.append("approval.consumed", {
                    "grant_id": grant_id, "step_id": action["step_id"], "action_sha256": digest,
                    "workspace_id": workspace_id, "session_id": session_id, "policy_id": policy_id,
                })
                connection.commit()
                return {action["step_id"]: digest}
            except Exception:
                if connection.in_transaction:
                    connection.rollback()
                raise
