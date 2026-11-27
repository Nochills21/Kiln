---
id: agent-cognitive-runtime
title: "Agent brain: deterministic cognitive runtime"
category: decision
status: active
tags: [agent, orchestrator, routing, memory, verification]
created: "2026-11-22T15:59:06"
updated: "2026-11-23T14:10:09"
---

<!-- compiled_truth -->
## What was decided

The Node agent's intelligence lives in deterministic scaffolding under `agent/brain/`, wrapped around probabilistic model turns. Code owns every transition, budget and gate; the models own judgement inside a phase the machine has already entered.

- **State machine** — `agent/brain/machine.mjs` lists ten phases and a transition table. `perceive -> route -> recall -> plan -> execute -> verify`, then `heal -> verify` or `plan` (bounded re-plan), always exiting through `synthesize` to `done` or `failed`. An illegal transition throws `TransitionError`; a phase cap is a structural backstop.
- **Perception** — `agent/brain/perception.mjs` reads the brief lexically into intent, scope, risk, complexity, constraints, assumptions and questions. No model call, deterministic, and an ambiguous brief produces recorded assumptions/questions instead of a silent reinterpretation.
- **Routing** — `agent/brain/router.mjs` maps intent x risk x scope x complexity to `fast` / `standard` / `deep`, selecting planner, builder and debugger tier, attempt/replan/model-call budgets and context budgets. `deep` work is planned and repaired by the strong model but **built by the fast model by default**; the strong builder is opt-in via `overrides.strongBuilder` or the CLI `--strong-builder`, because it costs materially more. `standard` also plans strong and builds/repairs fast. Escalation after a stuck run raises model capability but deliberately keeps the attempt and replan caps chosen at run start, and it preserves the operator's builder opt-in rather than silently buying the strong builder.
- **Workspace grounding** — `agent/brain/workspace.mjs` indexes the real tree (exports, types, imports with line numbers), ranks files for a brief, and pre-flights a blueprint: `modify`/`delete` targets must exist, `create` targets must not, a contract on a deleted file is an error, and an unplanned contract is a warning. It reports unresolvable relative imports and named imports that the resolved module does not export, skipping `export *` targets whose surface is unknowable lexically.
- **Context packing** — `agent/brain/context.mjs` keeps per-section priorities and a hard character budget; it drops the lowest priority first and records truncation instead of hard-slicing a concatenated prompt.
- **Memory with belief revision** — `agent/brain/memory.mjs` stores only verified fixes as append-only JSONL under `.kiln/brain/lessons.jsonl`, recalls by failure signature, and marks an older fix superseded when a newer verified fix covers the same signature. Superseded records remain as evidence but are never served.
- **Loop guard** — `agent/brain/loop-guard.mjs` detects identical non-empty action streams, repeated diagnostic signatures, A→B→A workspace oscillation, applied changes that did not move the failure and repeated visual defects, and returns a directive the next prompt must carry.
- **Escalation circuit breaker** — `src/core/orchestration/circuit-breaker.mjs` counts failed execute+verify cycles in code. Defaults trip on two identical failure signatures, four consecutive failures, six total failures, or an optional token budget; an open breaker refuses further drafting attempts (`canAttempt()` is false) and sets `shouldEscalate`. `agent/orchestrator.mjs` records every failed verification, emits `circuit-breaker` events/trace, folds `shouldEscalate` into the existing replan/escalation decision, and closes the circuit after a passing verification. `src/core/orchestration/circuit-breaker.ts` is the typed facade over the same runtime implementation. It does not execute retries or choose a provider.
- **Verification beyond the compiler** — `agent/brain/acceptance.mjs` adds plan conformance, contract identifiers, dropped-export regression, unresolved relative imports and unknown named imports, all in the existing `{ stage, file, line, column, code, message }` diagnostic shape.
- **Synthesis** — `agent/brain/synthesis.mjs` derives the final report from evidence: status is `failed` without a passing gate, `partial` when a runnable check was skipped or browser QA did not run, `verified` only when every run check passed. It never claims a check that did not run and lists acceptance criteria that have no deterministic check. It also states which builder tier built the run.
- **Builder provenance** — the orchestrator records the tier of every successful builder call in `run.builtBy`, the synthesis text/evidence and the trace; the CLI prints `builder: fast|strong` with the concrete provider model when the live adapter exposes one.
- **Wiring** — `createOrchestrator` keeps its option names, `{ run }` shape, result keys and action grammar; the CLI now passes `qa`, `memory`, `lessonStore`, `snapshots`, `onFailure`, `--effort`, `--strong-builder`, `--preview` and `--trace`. `orderSteps`, `createMemoryRecall` and `createQAGate`, previously dead code, are on the live path.

The forensic audit that motivated this is `docs/brain-audit.md`; its 23 cited paths are checked by a gate.

## Alternatives considered

- **Prompt-only upgrade** — rejected: retry limits, loop detection, budgets and verification gates in prose are unenforceable and untestable.
- **A second orchestration framework** — rejected: the repository already had plan/execute/verify/heal, patch grammar, snapshots, diagnostics and a QA client. The defect was dead wiring, so the runtime reuses those primitives.
- **Always building deep work with the strong model** — rejected as the default: it raised cost on every deep run. It remains available as an explicit operator opt-in and is recorded per run.
- **Auto-applying blueprint contracts** — rejected: writing planner-authored code over an existing file is exactly the blind rewrite the mission forbids. Contracts are validated for presence, not applied.
- **Escalating attempt budgets** — rejected: a bound that grows when the run is failing is not a bound. Escalation changes the model and the strategy directive only.
- **Storing lessons from every failure** — rejected: only a fix that passed verification is stored, so memory cannot teach an unverified guess.
- **Blocking on lexical symbol checks everywhere** — rejected: re-export barrels and path aliases make lexical symbol proof unreliable, so `export *` targets are skipped and the compiler/build remains the authority for symbol correctness.

## Why

The audit found that most of the agent's cognitive machinery existed as dead code: `orderSteps` and `relevantFiles` were used only by tests, `createMemoryRecall` and `createQAGate` had no caller, and the CLI passed the orchestrator neither QA, memory, snapshots nor a failure log. The loop could replay an identical action stream, had one fixed model tier per role, hard-sliced prompts at 60,000 characters, and ended with a JSON dump. Code-owned scaffolding plus real wiring converts those modules into behaviour that can be tested and bounded. The circuit breaker closes the remaining unbounded loop: a drafting model that repeats a failed patch must escalate rather than burn more tokens on the same signature.

## Blast radius

- `agent/brain/*.mjs` — ten new modules (machine, perception, router, context, workspace, memory, loop-guard, acceptance, synthesis, trace).
- `src/core/orchestration/circuit-breaker.mjs` — runtime breaker and typed `.ts`/`.d.mts` facade.
- `agent/orchestrator.mjs` — same public entry point and result keys; new phases, events and result fields (`perception`, `policy`, `synthesis`, `trace`, `acceptance`, `builtBy`) and circuit-breaker events.
- `agent/adapters/models.mjs` — tiered planner/builder/debugger prompts, cached repo map, packer-based prompts, `capabilities`.
- `agent/cli.mjs` — QA/memory/lesson/snapshot/failure wiring, `--strong-builder`, `builder:` provenance line and the new flags.
- `tests/brain.test.mjs`, `tests/brain-cli.test.mjs` — acceptance, CLI and both builder paths; `tests/agent.test.mjs`, `tests/m


## Timeline

- time: 2026-11-22T15:59:06
  kind: decision
  summary: "Created this page: Agent brain: deterministic cognitive runtime"
  source: "conversation: audit, architect and implement a high-intelligence brain for Kiln"
  affects: [agent-cognitive-runtime]

- time: 2026-11-22T15:59:25
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: brain update-truth
  affects: [agent-cognitive-runtime]

- time: 2026-11-22T16:10:22
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: brain update-truth
  affects: [agent-cognitive-runtime]

- time: 2026-11-22T16:22:01
  kind: decision
  summary: "Consolidated tree scanning into agent/repo-map.mjs: scanRepo/readRepoFile now own the walker and module parsing, and the workspace index consumes those records (same search, pre-flight, export-surface and import-resolution semantics) instead of keeping a second copy."
  source: agent/brain/workspace.mjs
  affects: [agent-cognitive-runtime]

- time: 2026-11-22T16:39:58
  kind: decision
  summary: "Deep routing now builds with the fast model by default; the strong builder is an explicit opt-in, and each run records the builder tier it used."
  source: "conversation: make the strong builder opt-in"
  affects: [agent-cognitive-runtime]

- time: 2026-11-22T16:40:11
  kind: reversal
  summary: "Reversed the deep-tier builder default: deep runs now build with the fast model unless overrides.strongBuilder or --strong-builder is set. Escalation preserves the opt-in and never buys the strong builder silently; run.builtBy, synthesis and trace record the builder tier actually used."
  source: "agent/brain/router.mjs, agent/cli.mjs, agent/orchestrator.mjs"
  affects: [agent-cognitive-runtime]

- time: 2026-11-23T13:09:12
  kind: decision
  summary: Recorded the code-owned escalation circuit breaker and its orchestrator wiring
  source: "src/core/orchestration/circuit-breaker.mjs, agent/orchestrator.mjs"
  affects: [agent-cognitive-runtime]

- time: 2026-11-23T13:09:24
  kind: decision
  summary: "Added a code-owned escalation circuit breaker: identical/consecutive/total failure and token thresholds open the circuit, the orchestrator emits and consumes it in the existing replan path, and the typed core facade shares one runtime implementation."
  source: "src/core/orchestration/circuit-breaker.mjs, src/core/orchestration/circuit-breaker.ts, agent/orchestrator.mjs, tests/circuit-breaker.test.mjs"
  affects: [agent-cognitive-runtime, visual-design-and-ui-qa]

- time: 2026-11-23T13:33:16
  kind: decision
  summary: "Extended the breaker with the BreakerAttempt/EscalationPacket contract: attempts carry model/source/signature/timestamp, packets carry history, diagnostics, getTurnDiff output, affected file contents and .kiln/rules.md rules, and the orchestrator exposes the packet via events and run.escalation."
  source: "src/core/orchestration/circuit-breaker.ts, src/core/orchestration/circuit-breaker.mjs, src/core/verification/shadow-checkpoint.mjs, agent/orchestrator.mjs, tests/circuit-breaker.test.mjs"
  affects: [agent-cognitive-runtime, escalation-packet-contract, inner-loop-verification]

- time: 2026-11-23T14:10:09
  kind: decision
  summary: "Added an additive Tree-sitter AST repo-map indexer at src/core/context/repo-map.ts and a dependency-wave TaskDAGExecutor at src/core/orchestration/dag-executor.ts, with file-conflict serialization and bounded parallel execution."
  source: "src/core/context/repo-map.mjs, src/core/orchestration/dag-executor.mjs, tests/repo-map-indexer.test.mjs, tests/dag-executor.test.mjs"
  affects: [ast-repo-map-and-task-dag, agent-cognitive-runtime]
