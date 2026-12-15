# Node ↔ Foundry host protocol

The Node desktop host and Python Foundry runtime communicate through a
versioned, local JSON Lines protocol. The Node application owns workspace,
session and policy identity. Python constructs a fixed read-only runtime from
those host-supplied startup settings; model proposals cannot change them.

## Process boundary

The host launches Python directly with an argument array and `shell: false`.
It supplies absolute paths for the repository, task database, workspace and
audit journal, plus host-owned workspace/session/policy identifiers and
readable workspace-relative roots. Keep the database and audit journal in a
protected application state directory outside user-editable workspaces.
The workspace reader pins its root and rejects symlink traversal.

Standard output is reserved for protocol frames; startup diagnostics go to
standard error. Requests are bounded to 256 KiB and responses to 4 MiB.
The Python side rejects duplicate JSON keys, non-finite values, malformed
envelopes, invalid UTF-8 and unknown fields. The Node side validates finite
plain JSON, method allowlists, response schemas, request correlation, timeouts
and the maximum in-flight request count. Malformed protocol output terminates
the child session.

## Version 1 methods

- `protocol.describe`: protocol version, limits and enabled execution tools.
- `plan.validate`: validate a bounded plan and return its canonical hash and
  stable topological order. Executes nothing.
- `task.create`: persist a plan only when its workspace/session/policy
  identities match the host configuration.
- `task.get` and `task.events`: retrieve durable task state and lifecycle
  metadata.
- `task.run`: claim and resume one task using the host-created
  `ToolRuntime`; every call passes through the audited policy/registry
  dispatcher and durable task checkpoints.
- `task.cancel`: request cooperative cancellation for an active task. The
  host protocol dispatches requests concurrently so cancellation can be
  delivered while a run is in progress. Cancellation is checked between tool
  calls; it cannot interrupt a filesystem read already in progress.

The only executable tools are `inspect_file` and `search_files`. There is no
arbitrary Python dispatch, shell command, write/patch tool, browser automation
or generated-code execution. A crash between a read and its checkpoint can
replay that read after lease recovery; this is at-least-once read behavior.

## JavaScript use

```js
import { FoundryHostClient } from './foundry-host.mjs';

const foundry = new FoundryHostClient({
  repositoryRoot: process.cwd(),
  databasePath: '/protected/app-state/tasks.sqlite',
  auditPath: '/protected/app-state/audit.jsonl',
  workspacePath: '/projects/my-app',
  workspaceId: 'host-created-workspace-id',
  sessionId: 'host-created-session-id',
  policyId: 'desktop-readonly-v1',
  readableRoots: ['src', 'docs'],
});

try {
  const created = await foundry.createTask(plan, { idempotencyKey: 'session-plan-1' });
  const running = foundry.runTask(created.task.task_id);
  // A host UI cancellation event can call this while runTask is pending.
  // await foundry.cancelTask(created.task.task_id);
  const result = await running;
} finally {
  foundry.close();
}
```

Do not expose raw protocol access or host configuration to model-generated
code. The adapter does not implement a consent UI. Read-only access is the
entire current execution surface; command/write/browser capabilities require
separate consent, isolation, resource limits and security review.

## Cross-platform audit journal

The audit journal uses POSIX advisory locks on Unix and byte-range file locks
on Windows, with a seek/read fallback where `pread` is unavailable. This
removes the unconditional Unix-only import from the desktop runtime path.
The journal remains tamper-evident, not tamper-proof; protect its parent
directory and externally anchor signed checkpoints for production.


## Platform support boundary

The secure `ReadOnlyWorkspace` adapter currently requires POSIX
`O_NOFOLLOW` and descriptor-relative `openat`-style operations. On platforms
without those primitives, host startup fails closed rather than falling back
to race-prone path checks. Windows/macOS desktop packaging passing CI does not
mean the Python read-only execution host is supported on Windows yet. A
handle-based Win32 implementation that rejects reparse points is a required
follow-up before enabling the host there.


## Real process integration coverage

`tests/foundry-host.integration.test.mjs` launches the actual Python host via
`FoundryHostClient` on supported POSIX CI hosts. It exercises protocol
discovery, task creation, read-only file inspection, audited execution,
persistent task state, lifecycle events, and cancellation after completion.
It also verifies that file contents are not copied into the audit journal.
The test is enabled only in the Foundry workflow with
`KILN_FOUNDRY_E2E=1`; ordinary Node unit tests skip it so they do not depend
on a locally installed Python Foundry environment.

This is a real process-boundary integration test, not a Windows compatibility
test, not a mutating-tool test, and not evidence of model capability.
