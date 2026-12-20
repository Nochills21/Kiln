# Kiln Agent Plan Runtime

The plan runtime adds deterministic multi-step orchestration over the existing
\`ToolRuntime\`. It does not add tool capabilities: every proposed action
is dispatched through the audited host runtime, whose registry still exposes
only \`inspect_file\` and \`search_files\`.

## Contract

A plan uses schema version \`kiln.agent-plan.v1\`:

\`\`\`json
{
  "schema_version": "kiln.agent-plan.v1",
  "plan_id": "inspect-project",
  "workspace_id": "workspace-123",
  "session_id": "session-456",
  "policy_id": "local-readonly-v1",
  "continue_on_error": false,
  "steps": [
    {
      "step_id": "read-entry",
      "tool": "inspect_file",
      "arguments": {"path": "src/main.py"},
      "depends_on": []
    },
    {
      "step_id": "find-config",
      "tool": "search_files",
      "arguments": {"query": "DATABASE_URL", "root": "src"},
      "depends_on": ["read-entry"]
    }
  ]
}
\`\`\`

All fields are strict; unknown fields are rejected. Plans are limited to 12
steps and 256 KiB of canonical JSON. Step IDs must be unique, dependencies
must exist and be unique, self-dependencies are rejected, and cycles fail
before any plan audit admission or tool dispatch. The accepted tool set is
intentionally fixed to the two currently registered read-only tools.

## Execution semantics

- Dependencies are ordered with a stable topological sort. Original plan order
  breaks ties between simultaneously ready steps.
- Each action is sent to \`ToolRuntime.execute\`; policy checks, strict tool
  argument validation, read-only workspace access and per-call audit remain
  mandatory.
- Workspace, session and policy identifiers are checked against host-supplied
  identity and the runtime's immutable policy before execution.
- The plan-start audit event must be persisted before the first tool call.
  Plan completion is separately recorded; a completion-journal failure is
  surfaced as \`audit_status=completion_write_failed\`.
- Default behavior stops after the first failed step. With
  \`continue_on_error=true\`, independent branches may continue, but every
  descendant of a failed/blocked step remains blocked.
- A host-provided cancellation callback is checked between tool calls. If it
  raises, the runtime fails closed and cancels remaining runnable steps.
  Cancellation does not interrupt a currently executing filesystem read.
- Results include ordered per-step statuses and execution flags. Tool results
  are returned to the host/UI; the audit journal continues to store only
  bounded metadata and hashes, not raw arguments or file contents.

## Status meanings

- \`completed\`: all plan steps completed successfully.
- \`partial\`: at least one step completed but the plan did not fully complete.
- \`failed\`: no step completed and at least one attempted step failed.
- \`blocked\`: plan admission/identity failed, or no step could run.
- \`cancelled\`: host cancellation was requested during plan execution.
- \`invalid\`: the plan schema, size, tool allowlist or dependency graph failed.

A plan result is an execution trace, not proof that the model chose a good
plan or that a larger task was solved correctly.

## Explicit non-goals

This module does not persist/resume tasks across process restarts, run steps
concurrently, expose a user consent UI, or execute writes, patches, shell
commands, browser actions or generated code. Cancellation is cooperative
between tool calls. Durable resumable task state and a Node/desktop host
adapter are separate future work. Do not describe this as a sandbox.
