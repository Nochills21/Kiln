# Persistent Plan Runtime

`execute_persistent_plan` connects `PersistentPlanStore` to the existing
read-only `ToolRuntime`.

## Lifecycle

1. Create a task from a validated `kiln.agent-plan.v1` plan.
2. A host worker claims it with a bounded lease.
3. The runtime checks workspace, session and policy identity.
4. It renews the lease before each step.
5. It skips completed checkpoints, starts pending/interrupted steps, and
   dispatches each action through `ToolRuntime.execute`.
6. It commits the step state and result digest.
7. It records a terminal task status when the plan finishes.

## Recovery

After a crash, call `recover_expired`, then claim the queued task with a new
worker ID and call `execute_persistent_plan` again. Completed steps are not
replayed. An interrupted read can be replayed if the process died after the
read executed but before the step checkpoint committed. This is at-least-once
behavior for read-only actions only.

## Status and safety

The runtime supports completed, partial, failed, blocked and cancelled tasks.
Host cancellation is checked between tool calls and is persisted as a step
transition. Lease loss stops the current worker from committing further
results.

This is durable orchestration state, not a sandbox or a distributed exactly-
once execution system. The current tool allowlist remains
`inspect_file` and `search_files`. Tool results are returned to the active
host call but only their digest is persisted.
