"""Durable host-owned task state for bounded read-only agent plans.

This store persists plans and step metadata, never tool output contents. It
supports atomic claims and lease-based recovery. An operation interrupted
between tool execution and its completion commit may be replayed after a crash;
this is safe only because the current plan runtime permits read-only tools.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import stat
import time
import uuid
from contextlib import closing
from pathlib import Path
from typing import Any

from training.scratch.plan_runtime import _parse_plan, _topological_order

_TERMINAL = frozenset({"completed", "partial", "failed", "cancelled", "blocked"})
_STEP_TERMINAL = frozenset({"completed", "failed", "blocked", "cancelled"})
_TASK_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_WORKER_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
_MAX_LEASE_SECONDS = 300


class TaskStoreError(RuntimeError):
    """Base error for invalid task-store operations."""


class TaskConflictError(TaskStoreError):
    """An idempotency key or task ID was reused for different work."""


class TaskLeaseError(TaskStoreError):
    """The caller does not own a live lease for this task."""


def _json_bytes(value: Any) -> bytes:
    try:
        return json.dumps(
            value, sort_keys=True, ensure_ascii=False,
            separators=(",", ":"), allow_nan=False,
        ).encode("utf-8")
    except (TypeError, ValueError, RecursionError):
        raise ValueError("value_must_be_finite_json") from None


def _now(value: float | None) -> float:
    current = time.time() if value is None else float(value)
    if not (current >= 0 and current < float("inf")):
        raise ValueError("invalid_timestamp")
    return current


class PersistentPlanStore:
    """SQLite-backed task ledger for a trusted, host-owned state directory.

    The database is local state, not an identity provider or secure enclave.
    Protect its parent directory from untrusted writers. The DB file is created
    without following a final-component symlink and is chmod 0600.
    """

    def __init__(self, database: str | Path):
        self.database = Path(database).expanduser().absolute()
        self.database.parent.mkdir(parents=True, exist_ok=True)
        if self.database.is_symlink():
            raise ValueError("task database cannot be a symlink")
        flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
        descriptor = os.open(self.database, flags, 0o600)
        try:
            info = os.fstat(descriptor)
            if not stat.S_ISREG(info.st_mode):
                raise ValueError("task database must be a regular file")
            os.fchmod(descriptor, 0o600)
        finally:
            os.close(descriptor)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.database, timeout=10, isolation_level=None)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute("PRAGMA synchronous=FULL")
        connection.execute("PRAGMA busy_timeout=10000")
        return connection

    def _initialize(self) -> None:
        with closing(self._connect()) as db:
            db.execute("PRAGMA journal_mode=DELETE")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS tasks (
                    task_id TEXT PRIMARY KEY,
                    idempotency_key TEXT UNIQUE,
                    plan_id TEXT NOT NULL,
                    plan_json TEXT NOT NULL,
                    plan_sha256 TEXT NOT NULL,
                    workspace_id TEXT NOT NULL,
                    session_id TEXT NOT NULL,
                    policy_id TEXT NOT NULL,
                    status TEXT NOT NULL CHECK(status IN
                        ('queued','running','completed','partial','failed','cancelled','blocked')),
                    worker_id TEXT,
                    lease_expires_at REAL,
                    attempts INTEGER NOT NULL DEFAULT 0,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS task_steps (
                    task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
                    step_id TEXT NOT NULL,
                    ordinal INTEGER NOT NULL,
                    tool TEXT NOT NULL,
                    state TEXT NOT NULL CHECK(state IN
                        ('pending','running','interrupted','completed','failed','blocked','cancelled')),
                    attempts INTEGER NOT NULL DEFAULT 0,
                    result_sha256 TEXT,
                    error_code TEXT,
                    execution_performed INTEGER NOT NULL DEFAULT 0,
                    updated_at REAL NOT NULL,
                    PRIMARY KEY(task_id, step_id),
                    UNIQUE(task_id, ordinal)
                );
                CREATE TABLE IF NOT EXISTS task_events (
                    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
                    task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
                    event_type TEXT NOT NULL,
                    details_json TEXT NOT NULL,
                    created_at REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS task_status_lease
                    ON tasks(status, lease_expires_at);
                CREATE INDEX IF NOT EXISTS task_events_by_task
                    ON task_events(task_id, sequence);
            """)
        os.chmod(self.database, 0o600)

    @staticmethod
    def _event(db: sqlite3.Connection, task_id: str, event_type: str,
               details: dict[str, Any], now: float) -> None:
        if len(event_type) > 80:
            raise ValueError("event_type_too_long")
        db.execute(
            "INSERT INTO task_events(task_id,event_type,details_json,created_at) VALUES(?,?,?,?)",
            (task_id, event_type, _json_bytes(details).decode("utf-8"), now),
        )

    def create_task(
        self,
        raw_plan: Any,
        *,
        task_id: str | None = None,
        idempotency_key: str | None = None,
        now: float | None = None,
    ) -> dict[str, Any]:
        plan, _ = _parse_plan(raw_plan)
        order = _topological_order(plan)
        timestamp = _now(now)
        identifier = task_id or str(uuid.uuid4())
        if not isinstance(identifier, str) or not _TASK_ID.fullmatch(identifier):
            raise ValueError("invalid_task_id")
        if idempotency_key is not None and (
            not isinstance(idempotency_key, str) or not _TASK_ID.fullmatch(idempotency_key)
        ):
            raise ValueError("invalid_idempotency_key")
        plan_json = _json_bytes(plan.model_dump(mode="json")).decode("utf-8")
        plan_hash = hashlib.sha256(plan_json.encode("utf-8")).hexdigest()

        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                if idempotency_key:
                    existing = db.execute(
                        "SELECT task_id,plan_sha256 FROM tasks WHERE idempotency_key=?",
                        (idempotency_key,),
                    ).fetchone()
                    if existing:
                        if existing["plan_sha256"] != plan_hash:
                            raise TaskConflictError("idempotency_key_payload_mismatch")
                        db.commit()
                        return self.get_task(existing["task_id"])
                existing = db.execute(
                    "SELECT plan_sha256 FROM tasks WHERE task_id=?", (identifier,)
                ).fetchone()
                if existing:
                    if existing["plan_sha256"] != plan_hash:
                        raise TaskConflictError("task_id_payload_mismatch")
                    db.commit()
                    return self.get_task(identifier)

                db.execute(
                    """INSERT INTO tasks(task_id,idempotency_key,plan_id,plan_json,plan_sha256,
                       workspace_id,session_id,policy_id,status,created_at,updated_at)
                       VALUES(?,?,?,?,?,?,?,?, 'queued',?,?)""",
                    (identifier, idempotency_key, plan.plan_id, plan_json, plan_hash,
                     plan.workspace_id, plan.session_id, plan.policy_id, timestamp, timestamp),
                )
                steps = {step.step_id: step for step in plan.steps}
                for ordinal, step_id in enumerate(order):
                    step = steps[step_id]
                    db.execute(
                        """INSERT INTO task_steps(task_id,step_id,ordinal,tool,state,updated_at)
                           VALUES(?,?,?,?, 'pending',?)""",
                        (identifier, step_id, ordinal, step.tool, timestamp),
                    )
                self._event(db, identifier, "task.created", {
                    "plan_sha256": plan_hash, "step_count": len(order),
                    "workspace_id": plan.workspace_id, "session_id": plan.session_id,
                    "policy_id": plan.policy_id,
                }, timestamp)
                db.commit()
            except Exception:
                db.rollback()
                raise
        return self.get_task(identifier)

    def get_task(self, task_id: str) -> dict[str, Any] | None:
        with closing(self._connect()) as db:
            task = db.execute("SELECT * FROM tasks WHERE task_id=?", (task_id,)).fetchone()
            if task is None:
                return None
            try:
                stored_plan = json.loads(task["plan_json"])
                validated_plan, _ = _parse_plan(stored_plan)
                normalized_plan = _json_bytes(validated_plan.model_dump(mode="json"))
            except (ValueError, TypeError, json.JSONDecodeError):
                raise TaskStoreError("stored_plan_integrity_failure") from None
            if (hashlib.sha256(normalized_plan).hexdigest() != task["plan_sha256"]
                    or validated_plan.plan_id != task["plan_id"]
                    or validated_plan.workspace_id != task["workspace_id"]
                    or validated_plan.session_id != task["session_id"]
                    or validated_plan.policy_id != task["policy_id"]):
                raise TaskStoreError("stored_plan_integrity_failure")
            steps = db.execute(
                "SELECT step_id,ordinal,tool,state,attempts,result_sha256,error_code,"
                "execution_performed,updated_at FROM task_steps WHERE task_id=? ORDER BY ordinal",
                (task_id,),
            ).fetchall()
            expected_order = _topological_order(validated_plan)
            expected_tools = {step.step_id: step.tool for step in validated_plan.steps}
            if ([step["step_id"] for step in steps] != expected_order
                    or any(step["tool"] != expected_tools[step["step_id"]] for step in steps)):
                raise TaskStoreError("stored_step_integrity_failure")
            return {
                "task_id": task["task_id"],
                "plan_id": task["plan_id"],
                "plan": validated_plan.model_dump(mode="json"),
                "plan_sha256": task["plan_sha256"],
                "workspace_id": task["workspace_id"],
                "session_id": task["session_id"],
                "policy_id": task["policy_id"],
                "status": task["status"],
                "worker_id": task["worker_id"],
                "lease_expires_at": task["lease_expires_at"],
                "attempts": task["attempts"],
                "created_at": task["created_at"],
                "updated_at": task["updated_at"],
                "steps": [dict(step) for step in steps],
            }

    def claim(self, task_id: str, worker_id: str, *, lease_seconds: int = 60,
              now: float | None = None) -> dict[str, Any] | None:
        if not isinstance(worker_id, str) or not _WORKER_ID.fullmatch(worker_id):
            raise ValueError("invalid_worker_id")
        if not isinstance(lease_seconds, int) or not 1 <= lease_seconds <= _MAX_LEASE_SECONDS:
            raise ValueError("invalid_lease_seconds")
        timestamp = _now(now)
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                task = db.execute("SELECT * FROM tasks WHERE task_id=?", (task_id,)).fetchone()
                if task is None or task["status"] in _TERMINAL:
                    db.commit()
                    return None
                active = task["status"] == "running" and (task["lease_expires_at"] or 0) > timestamp
                # A live lease is never re-claimed, even by the same worker ID.
                # Heartbeat is the only lease-renewal path; this prevents two
                # concurrent coroutines sharing an ID from starting the same task.
                if active:
                    db.commit()
                    return None
                if task["status"] == "running" and not active:
                    interrupted = db.execute(
                        "SELECT step_id FROM task_steps WHERE task_id=? AND state='running'",
                        (task_id,),
                    ).fetchall()
                    db.execute(
                        "UPDATE task_steps SET state='interrupted',updated_at=? "
                        "WHERE task_id=? AND state='running'",
                        (timestamp, task_id),
                    )
                    self._event(db, task_id, "task.lease_expired", {
                        "previous_worker_id": task["worker_id"],
                        "interrupted_steps": [row["step_id"] for row in interrupted],
                    }, timestamp)
                expires = timestamp + lease_seconds
                db.execute(
                    "UPDATE tasks SET status='running',worker_id=?,lease_expires_at=?,"
                    "attempts=attempts+1,updated_at=? WHERE task_id=?",
                    (worker_id, expires, timestamp, task_id),
                )
                self._event(db, task_id, "task.claimed", {
                    "worker_id": worker_id, "lease_expires_at": expires,
                }, timestamp)
                db.commit()
            except Exception:
                db.rollback()
                raise
        return self.get_task(task_id)

    def heartbeat(self, task_id: str, worker_id: str, *, lease_seconds: int = 60,
                  now: float | None = None) -> float:
        if not isinstance(lease_seconds, int) or not 1 <= lease_seconds <= _MAX_LEASE_SECONDS:
            raise ValueError("invalid_lease_seconds")
        timestamp = _now(now)
        expires = timestamp + lease_seconds
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                changed = db.execute(
                    "UPDATE tasks SET lease_expires_at=?,updated_at=? "
                    "WHERE task_id=? AND status='running' AND worker_id=? AND lease_expires_at>?",
                    (expires, timestamp, task_id, worker_id, timestamp),
                ).rowcount
                if changed != 1:
                    raise TaskLeaseError("task_lease_not_owned")
                self._event(db, task_id, "task.heartbeat", {
                    "worker_id": worker_id, "lease_expires_at": expires,
                }, timestamp)
                db.commit()
            except Exception:
                db.rollback()
                raise
        return expires

    def start_step(self, task_id: str, worker_id: str, step_id: str,
                   *, now: float | None = None) -> dict[str, Any]:
        timestamp = _now(now)
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                self._require_lease(db, task_id, worker_id, timestamp)
                row = db.execute(
                    "SELECT state,attempts FROM task_steps WHERE task_id=? AND step_id=?",
                    (task_id, step_id),
                ).fetchone()
                if row is None:
                    raise TaskStoreError("unknown_step")
                if row["state"] == "completed":
                    db.commit()
                    return {"step_id": step_id, "state": "completed", "already_completed": True}
                if row["state"] not in {"pending", "interrupted"}:
                    raise TaskStoreError("step_not_startable")
                db.execute(
                    "UPDATE task_steps SET state='running',attempts=attempts+1,updated_at=? "
                    "WHERE task_id=? AND step_id=?",
                    (timestamp, task_id, step_id),
                )
                self._event(db, task_id, "task.step_started", {
                    "worker_id": worker_id, "step_id": step_id,
                    "attempt": row["attempts"] + 1,
                }, timestamp)
                db.commit()
            except Exception:
                db.rollback()
                raise
        return {"step_id": step_id, "state": "running", "already_completed": False}

    @staticmethod
    def _require_lease(db: sqlite3.Connection, task_id: str, worker_id: str,
                       timestamp: float) -> sqlite3.Row:
        task = db.execute("SELECT * FROM tasks WHERE task_id=?", (task_id,)).fetchone()
        if (task is None or task["status"] != "running" or task["worker_id"] != worker_id
                or (task["lease_expires_at"] or 0) <= timestamp):
            raise TaskLeaseError("task_lease_not_owned")
        return task

    def finish_step(self, task_id: str, worker_id: str, step_id: str, state: str, *,
                    result: Any = None, error_code: str | None = None,
                    execution_performed: bool = False, now: float | None = None) -> dict[str, Any]:
        if state not in _STEP_TERMINAL:
            raise ValueError("invalid_terminal_step_state")
        if not isinstance(execution_performed, bool):
            raise ValueError("execution_performed_must_be_boolean")
        result_hash = hashlib.sha256(_json_bytes(result)).hexdigest() if result is not None else None
        safe_error = (\n            re.sub(r"[^A-Za-z0-9_.:-]", "_", error_code[:100])\n            if isinstance(error_code, str) and error_code else None\n        )
        timestamp = _now(now)
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                self._require_lease(db, task_id, worker_id, timestamp)
                row = db.execute(
                    "SELECT state FROM task_steps WHERE task_id=? AND step_id=?",
                    (task_id, step_id),
                ).fetchone()
                if row is None or row["state"] != "running":
                    raise TaskStoreError("step_not_running")
                db.execute(
                    "UPDATE task_steps SET state=?,result_sha256=?,error_code=?,"
                    "execution_performed=?,updated_at=? WHERE task_id=? AND step_id=?",
                    (state, result_hash, safe_error, int(execution_performed), timestamp, task_id, step_id),
                )
                self._event(db, task_id, "task.step_finished", {
                    "worker_id": worker_id, "step_id": step_id, "state": state,
                    "result_sha256": result_hash, "error_code": safe_error,
                    "execution_performed": execution_performed,
                }, timestamp)
                db.commit()
            except Exception:
                db.rollback()
                raise
        return {"step_id": step_id, "state": state, "result_sha256": result_hash}

    def finish_task(self, task_id: str, worker_id: str, status: str, *,
                    now: float | None = None) -> dict[str, Any]:
        if status not in _TERMINAL:
            raise ValueError("invalid_terminal_task_status")
        timestamp = _now(now)
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                self._require_lease(db, task_id, worker_id, timestamp)
                counts = {
                    row["state"]: row["count"] for row in db.execute(
                        "SELECT state,COUNT(*) AS count FROM task_steps WHERE task_id=? GROUP BY state",
                        (task_id,),
                    ).fetchall()
                }
                if status == "completed" and counts.get("completed", 0) != sum(counts.values()):
                    raise TaskStoreError("cannot_complete_with_unfinished_steps")
                db.execute(
                    "UPDATE tasks SET status=?,worker_id=NULL,lease_expires_at=NULL,updated_at=? "
                    "WHERE task_id=?",
                    (status, timestamp, task_id),
                )
                self._event(db, task_id, "task.finished", {
                    "worker_id": worker_id, "status": status, "step_counts": counts,
                }, timestamp)
                db.commit()
            except Exception:
                db.rollback()
                raise
        return self.get_task(task_id) or {}

    def events(self, task_id: str) -> list[dict[str, Any]]:
        with closing(self._connect()) as db:
            rows = db.execute(
                "SELECT sequence,event_type,details_json,created_at FROM task_events "
                "WHERE task_id=? ORDER BY sequence", (task_id,),
            ).fetchall()
            return [{
                "sequence": row["sequence"], "event_type": row["event_type"],
                "details": json.loads(row["details_json"]), "created_at": row["created_at"],
            } for row in rows]

    def recover_expired(self, *, now: float | None = None) -> list[str]:
        """Expire stale worker leases; leave completed step checkpoints untouched."""
        timestamp = _now(now)
        recovered: list[str] = []
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                rows = db.execute(
                    "SELECT task_id,worker_id FROM tasks WHERE status='running' AND lease_expires_at<=?",
                    (timestamp,),
                ).fetchall()
                for row in rows:
                    interrupted = db.execute(
                        "SELECT step_id FROM task_steps WHERE task_id=? AND state='running'",
                        (row["task_id"],),
                    ).fetchall()
                    db.execute(
                        "UPDATE task_steps SET state='interrupted',updated_at=? "
                        "WHERE task_id=? AND state='running'",
                        (timestamp, row["task_id"]),
                    )
                    db.execute(
                        "UPDATE tasks SET status='queued',worker_id=NULL,lease_expires_at=NULL,updated_at=? "
                        "WHERE task_id=?",
                        (timestamp, row["task_id"]),
                    )
                    self._event(db, row["task_id"], "task.recovered", {
                        "previous_worker_id": row["worker_id"],
                        "interrupted_steps": [item["step_id"] for item in interrupted],
                    }, timestamp)
                    recovered.append(row["task_id"])
                db.commit()
            except Exception:
                db.rollback()
                raise
        return recovered
