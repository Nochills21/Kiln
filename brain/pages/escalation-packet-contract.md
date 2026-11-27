---
id: escalation-packet-contract
title: Escalation packet contract and breaker attempt history
category: decision
status: active
tags: [agent, orchestration, circuit-breaker, verification]
created: "2026-11-23T13:33:01"
updated: "2026-11-23T15:37:04"
---

<!-- compiled_truth -->
## What was decided

`EscalationCircuitBreaker` records each failed drafting attempt as a `BreakerAttempt`:

- `attemptNumber`
- `modelId` — the concrete provider model that drafted the failed attempt
- `modelTier` — the routing tier (`fast` / `strong`) kept separately from the provider model
- `source` (`compiler`, `runtime`, `qa`, `visual`, `network`, `console`, `unknown`)
- `errorSignature`
- `rawSummary`
- `timestamp`

The live model adapter returns `{ text, model, tier }` for planner, builder and debugger calls. `agent/orchestrator.mjs` records the provider model and tier per role as calls complete, then passes both into `breaker.recordAttempt()`. When an adapter exposes no concrete model, `modelId` is `unknown` rather than reusing the tier; `modelTier` still carries `fast` / `strong`. The debugger prompt renders attempts as `[provider-model / tier]`.

The breaker is now an enforced gate, not advice. Before the builder starts, `agent/orchestrator.mjs` checks `breaker.allowAttempt()`. If the circuit is open the builder is not called: the run emits `circuit-block` and stops with `reason: 'circuit open'`. When a counted failure trips the breaker, the orchestrator skips re-planning, forces a frontier policy (`escalated: true`, strong debugger) and permits one frontier repair. If that repair's verification fails, `recordAttempt()` returns `counted: false`; the run stops with `circuit open` instead of calling the builder or debugger again. A breaker passed in already open stops before the first builder and debugger call, and `run.escalation` still exposes its packet as evidence.

It opens on a repeated `errorSignature` (`repeated_signature`) or when the subtask iteration/failure cap is reached (`max_subtask_iterations`). The decision carries `attemptHistory` and, once open, a complete `EscalationPacket`:

- `subtaskId`
- `userObjective`
- `triggerReason`
- `errorSignature`
- ordered `attemptHistory`
- `fullDiagnostics`
- `turnDiff` from `ShadowCheckpointManager.getTurnDiff()`
- `affectedFiles` with path and current content
- `projectRules` from `.kiln/rules.md` when present

`agent/orchestrator.mjs` supplies the objective, provider model and tier, failure source, diagnostics, turn diff, changed file contents and trace id as the subtask id. The packet is emitted in the `circuit-breaker` event, stored as `run.escalation`, and passed into the debugger context as both `escalation` and `escalationPacket`. The context's `escalated` flag is true when the routing policy escalated or a packet exists, so the frontier debugger is selected even when the run has no remaining re-plan budget. `agent/adapters/models.mjs` renders the packet near the top of the debugger prompt with its trigger, ordered attempts, diagnostics, actual diff, affected file contents, and project rules, bounded to 30k characters. The trace stores only packet counts and character sizes so the trace does not duplicate source.

## Constraints

- The breaker never calls a model, executes a retry or chooses a provider; the orchestrator enforces the decision at each drafting boundary.
- An open circuit never admits another builder call, and never admits another debugger call once a frontier repair has failed while open.
- `modelId` is never the routing tier; the tier lives in `modelTier`. Legacy callers that pass only `modelId` get `modelTier: 'unknown'`.
- Packet text is bounded: diagnostics 20k chars, turn diff 60k chars, affected files 20 files with 20k chars each, rules 100 lines.
- `.kiln/rules.md` is optional; an absent file yields an empty `projectRules` array.
- `getTurnDiff()` returns the unified diff text, while `diffTurn()` keeps the structured diff metadata.
- Attempt history is cleared by a successful verification; a run's final `escalation` remains available as evidence when one was produced.
- The debugger gets the packet object itself, not a summary formatted only for the event timeline.
- The rendered escalation prompt is bounded separately at 30k characters and keeps diagnostics and the actual diff before affected file contents.

## Why

The drafting model needs a handoff that is sufficient for a frontier auditor to act without replaying the whole run. Passing the packet in the debugger context makes the escalation behavioral rather than observational; the prompt render gives the live frontier model the same evidence. Recording the concrete provider model and tier separately makes the evidence accurate about which model failed and why it was selected, instead of conflating a routing decision with a provider identity. Enforcing `allowAttempt()` at the call boundary makes the circuit breaker a real stop condition: an open circuit cannot keep spending calls on the same failing model or strategy, and the only remaining chance is one frontier repair. Deterministic attempt history, the actual diff and the affected file contents make the escalation evidence-based; the rules file carries project-specific constraints that are not derivable from the failing patch alone.

See [[agent-cognitive-runtime]], [[inner-loop-verification]] and [[visual-design-and-ui-qa]].


## Timeline

- time: 2026-11-23T13:33:01
  kind: decision
  summary: "Created this page: Escalation packet contract and breaker attempt history"
  source: "src/core/orchestration/circuit-breaker.ts, src/core/orchestration/circuit-breaker.mjs, tests/circuit-breaker.test.mjs"
  affects: [escalation-packet-contract]

- time: 2026-11-23T13:33:13
  kind: decision
  summary: Recorded BreakerAttempt/EscalationPacket contract and orchestrator packet generation
  source: "src/core/orchestration/circuit-breaker.ts, src/core/orchestration/circuit-breaker.mjs, src/core/verification/shadow-checkpoint.mjs, agent/orchestrator.mjs"
  affects: [escalation-packet-contract]

- time: 2026-11-23T13:35:28
  kind: evidence
  summary: "Focused breaker/agent/verification tests 26/26 pass, typecheck passes, and the full suite is 347 tests with 345 passing; the only two failures remain the known pre-existing tests/model.test.mjs corpus-weight assertions."
  source: "npm run typecheck, node --test tests/circuit-breaker.test.mjs tests/agent.test.mjs tests/verification.test.mjs, npm test"
  affects: [escalation-packet-contract, agent-cognitive-runtime]

- time: 2026-11-23T15:22:29
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "agent/orchestrator.mjs, agent/adapters/models.mjs, src/core/orchestration/circuit-breaker.mjs, tests/agent.test.mjs"
  affects: [escalation-packet-contract]

- time: 2026-11-23T15:28:12
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "agent/orchestrator.mjs, agent/adapters/models.mjs, src/core/orchestration/circuit-breaker.mjs, tests/agent.test.mjs, tests/model-adapters.test.mjs"
  affects: [escalation-packet-contract]

- time: 2026-11-23T15:37:04
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "agent/orchestrator.mjs, tests/agent.test.mjs, tests/brain.test.mjs, src/core/orchestration/circuit-breaker.mjs"
  affects: [escalation-packet-contract]
