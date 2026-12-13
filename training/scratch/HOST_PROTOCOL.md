# Node ↔ Foundry host protocol

Kiln now has a versioned, local JSON Lines protocol between the Node desktop
host and the Python Foundry task store.

## Components

- `training/scratch/host_protocol.py` is the Python protocol endpoint.
- `desktop/foundry-host.mjs` owns the child process and exposes a typed,
  narrow JavaScript client.
- `training/scratch/task_store.py` remains the durable task-state authority.

The host launches Python directly with `spawn`, an argument array and
`shell: false`. It supplies an absolute repository root and host-owned SQLite
database path. Standard output is reserved for protocol frames; diagnostic
startup messages go to standard error.

## Version 1 envelope

Requests are one UTF-8 JSON object per line:

```json
{
  "schema": "kiln.host-request.v1",
  "request_id": "unique-host-generated-id",
  "method": "task.create",
  "params": { "plan": {} }
}
```

Responses echo the request ID and use either `result` or a bounded error code:

```json
{
  "schema": "kiln.host-response.v1",
  "request_id": "unique-host-generated-id",
  "ok": true,
  "result": {}
}
```

The Python side rejects duplicate JSON keys, non-finite values, malformed
envelopes, unknown fields, unsupported methods, invalid UTF-8 and oversized
frames. The Node side validates plain finite JSON, method allowlists, response
schemas, request correlation, timeouts and bounded in-flight request count.
A malformed response terminates the child session rather than being trusted.

## Supported methods

- `protocol.describe`: protocol version, method list and size limits.
- `plan.validate`: validate a plan and return its canonical hash and stable
  topological step order. It does not execute anything.
- `task.create`: validate and persist a task with optional idempotency key.
- `task.get`: retrieve validated task state and step metadata.
- `task.events`: retrieve ordered task lifecycle metadata.

There is deliberately no `task.run`, arbitrary Python dispatch, shell command,
file mutation, browser automation or generated-code execution method. The
existing Python persistent runtime still requires a host-created
`ToolRuntime`, workspace, policy and audit journal; v1 does not invent or
weaken those dependencies. This adapter is the stable process boundary and
task admission/read API, not yet the execution bridge.

## JavaScript use

```js
import { FoundryHostClient } from './foundry-host.mjs';

const foundry = new FoundryHostClient({
  repositoryRoot: process.cwd(),
  databasePath: '/absolute/path/owned/by/the/desktop-host/tasks.sqlite',
});

try {
  const task = await foundry.createTask(plan, { idempotencyKey: 'session-42-plan-1' });
  const current = await foundry.getTask(task.task.task_id);
  console.log(current.task.status);
} finally {
  foundry.close();
}
```

Use an application-controlled state directory for the database and keep it
outside user-editable project workspaces. The adapter does not create a consent
UI or grant permissions. The next integration step is host-owned runtime
construction and a cancellation-aware execution RPC that continues to route
every tool call through the audited read-only dispatcher.
