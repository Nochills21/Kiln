# Kiln Runtime Governance: Approvals and Audit

## Scope

`runtime_governance.py` implements two host-owned persistence primitives:

1. A SQLite approval ledger for short-lived, one-time grants.
2. An append-only JSONL audit journal with a SHA-256 hash chain.

Neither component executes tools or exposes an approval path to model output.
The caller is responsible for keeping the database, journal and their parent
directory under host control.

## Approval lifecycle

The host application must first present the exact proposed action to a person
and obtain consent. Only after that UI event may trusted host code call:

```python
grant = approvals.issue(
    action=action,
    workspace_id=workspace_id,
    session_id=session_id,
    policy_id=policy.policy_id,
    host_confirmed=True,
    ttl_seconds=300,
)
```

The action must be the complete policy action envelope:

```python
{
    "step_id": "edit-1",
    "tool": "write_file",
    "arguments": {"path": "src/app.py", "content": "...", "overwrite": True},
    "approval_required": True,
}
```

The ledger binds the grant to the SHA-256 digest of that complete object,
workspace ID, session ID, policy ID, step ID and an expiry (maximum ten
minutes). Consumption is an atomic SQLite transaction and succeeds once:

```python
approved_hashes = approvals.consume(
    grant["grant_id"],
    action,
    workspace_id=workspace_id,
    session_id=session_id,
    policy_id=policy.policy_id,
)
decision = authorize_plan(
    {"actions": [action]},
    policy,
    approved_action_hashes=approved_hashes,
)
```

A changed payload, different workspace/session/policy, expired grant or
replayed grant is denied. The returned mapping is host state; never serialize
it into model context or accept it from a model response.

**Important:** `host_confirmed=True` is an assertion by trusted application
code, not proof of a UI event. Do not expose this API to model-generated code,
plugins, untrusted IPC clients or user-editable request payloads. The actual
consent UI and identity/session binding still need to be implemented.

## Audit journal

`AuditJournal.append(event_type, details)` writes a canonical JSONL record
with a monotonically increasing sequence, timestamp, previous-record hash
and current SHA-256 record hash. Appends use an exclusive file lock, complete
writes and `fsync`. The journal rejects symlink paths, non-regular files and
is created with owner-only permissions.

`verify()` detects changed records, reordered records, missing records and
truncated final records. Approval issue, denial and consumption events are
automatically recorded. The `ToolRuntime` dispatcher also records call admission,
policy denial, completion and failure events using hashes and status metadata;
it never writes file contents or raw tool arguments into the journal. The host can also append additional lifecycle events; it should avoid writing secrets or entire file contents to the journal. The dispatcher uses bounded event metadata and records rejected call envelopes without copying their payloads.

### Security limitation

This is **tamper-evident, not tamper-proof**. A privileged attacker who can
rewrite the entire journal can recompute the hash chain. Production needs a
host-owned protected state directory, signed checkpoints or remote append-only
storage, retention controls and monitoring. SQLite is a local approval ledger,
not a secure enclave or multi-user identity provider.

## What remains disabled

- No consent UI is included.
- No mutating tool is registered.
- No command or browser executor exists.
- The `ToolRuntime` host dispatcher connects the read-only registry, policy
  and audit journal. It requires a durable admission event before dispatch and
  records completion/failure metadata without logging file contents.
- No container/VM sandbox, network isolation, resource quotas or cancellation
  service has been implemented.

Do not enable writes, commands or browser interactions until those separate
enforcement boundaries are implemented and tested.


## Audited read-only runtime

```python
registry, workspace = create_read_only_registry(
    workspace_path,
    readable_roots=policy.readable_roots,
)
runtime = ToolRuntime(registry, policy, audit)
result = runtime.execute(model_proposed_call)
```

The dispatcher is intentionally limited to the registry's two read-only
tools. A failed admission write prevents execution. A completion-write failure
is reported distinctly because the read already occurred. The dispatcher does
not activate the approval ledger for mutations: no mutating tools are
registered, and command/browser execution remains disabled.
