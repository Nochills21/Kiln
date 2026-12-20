# Persistent Agent Task Store

Kiln now has a durable task ledger for validated read-only agent plans.

## Storage contract

`PersistentPlanStore` uses SQLite in a host-owned local state directory.
The database is created as a regular file without following a final-component
symlink and is restricted to owner read/write permissions. SQLite uses full
synchronous commits and transactional writes.

A task stores:
- The validated, bounded plan and its canonical SHA-256.
- Workspace, session and policy identity.
- A stable task ID and optional idempotency key.
- Task status, worker lease, attempts and timestamps.
- Ordered per-step status, attempt count, error code and result digest.
- An append-only task event sequence.

Tool result bodies and inspected file contents are never stored. Only the
canonical result SHA-256 and bounded metadata are persisted. The plan itself
contains proposed tool arguments and therefore remains sensitive local state;
protect the parent directory from untrusted writers.

## Idempotency and claims

- Repeating `create_task` with the same idempotency key and identical normalized
  plan returns the original task.
- Reusing that key for a different plan is rejected.
- Task IDs cannot be reused for different plan content.
- `claim` uses an immediate SQLite transaction so only one worker can own a
  live lease at a time. Even the same worker ID cannot claim its active lease
  again; `heartbeat` is the only renewal path.
- Workers can extend a live lease with `heartbeat`.
- Every step transition and task completion checks the current worker and
  unexpired lease.
- Terminal tasks cannot be claimed again.

## Crash recovery semantics

A worker lease expires if the process disappears. `recover_expired` moves the
task back to queued and marks any in-flight step as interrupted. Completed
steps remain completed. A new worker can claim the task and resume without
re-running completed checkpoints.

There is an unavoidable crash window between a tool completing and its
checkpoint transaction committing. In that case the in-flight read may be
executed again after recovery. This is **at-least-once for the currently
permitted read-only operations**, not exactly-once execution. No mutating tool
is eligible for persistent plan execution.

## Security boundaries and limitations

- The store is not an identity provider, secure enclave, or multi-user
  authorization system.
- The SQLite database and parent directory must be protected by the trusted
  host application. The final database component rejects symlinks; the parent
  directory must not be writable by untrusted users.
- The plan is rechecked against the host workspace/session and runtime policy
  before execution.
- Every actual tool action still passes through the audited read-only
  `ToolRuntime`.
- Result content is not persisted. A resumed UI can show step status and
  result hashes, not the original file contents.
- No write, patch, shell, browser, or generated-code executor is enabled.
