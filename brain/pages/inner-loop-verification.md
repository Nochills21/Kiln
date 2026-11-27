---
id: inner-loop-verification
title: Inner-loop shadow checkpoints and fast static verification
category: decision
status: active
tags: [verification, checkpoints, git, static-analysis, agent]
created: "2026-11-23T11:12:00"
updated: "2026-11-23T18:47:11"
---

<!-- compiled_truth -->
<!-- compiled_truth -->
<!-- compiled_truth -->
## What was decided

Kiln's inner coding loop now has two code-owned fast-feedback subsystems:

- **ShadowCheckpointManager** (`src/core/verification/shadow-checkpoint.mjs`) checkpoints the workspace in a private bare git repository. Worktree git children receive `GIT_DIR`, `GIT_WORK_TREE`, a dedicated `GIT_INDEX_FILE`, an empty global config and no system config; the initial bare init uses `GIT_DIR` only because Git rejects that variable combination during init, and it touches no worktree. The user's `.git/HEAD`, index, refs and stash are untouched. Staging walks eligible files explicitly, excludes generated/dependency/secret paths, and drops files over 5 MB before they can enter the shadow object database. `diffTurn()` returns a capped unified diff plus name-status/numstat changes; `diffWorkspace()` compares a checkpoint with the current worktree; `restore()` stages current edits, removes managed files absent from the target, and preserves ignored, secret and oversized files.
- **StaticVerificationGate** (`src/core/verification/static-verification.mjs`) returns the `StaticGateResult` contract: `passed`, `status` (`PASSED` | `FAILED` | `INCOMPLETE`), `complete`, `durationMs`, `skippedTools`, `diagnostics`, `totalRawErrors`, `uncheckedFiles`, and `formattedPromptBlock`. Diagnostics use the `tsc`, `biome`, `oxlint` or `eslint` tool name, POSIX-relative `file`, `line`, `col`, `code`, `message` and `severity`. The gate runs a tsc syntax pass (`--noCheck`/`--ignoreConfig`), tsc module resolution for unresolved imports when no project typecheck will run, project typecheck when a `tsconfig.json` exists, and locally installed linters. Import diagnostics are produced by tsc (`TS2307`, `TS2792`, `TS2882`) rather than a local resolver; a generated `.kiln/static/imports.d.ts` declares common asset modules so valid CSS/image imports are not false failures. ESLint requires a config; Biome and Oxlint use their defaults when installed. Diagnostics are deduplicated, sorted by file/line/column, capped at 15, while `totalRawErrors` keeps the pre-cap error count. `formattedPromptBlock` is empty on a full pass and bounded feedback when failed or incomplete.

`status` is `FAILED` when any error diagnostic exists, `INCOMPLETE` when the gate could not check every requested changed file, and `PASSED` only when it checked the whole requested set with no errors. The gate reports `INCOMPLETE` when selecting explicit files hits `maxFiles`, when a repository scan hits `maxFiles`, when a requested path is missing, excluded, unsupported, unreadable, or otherwise left unchecked. `passed` is true only for `PASSED`; `complete` mirrors file coverage; `uncheckedFiles` names each omitted path and why. `formattedPromptBlock` explains the incomplete coverage and tells the caller the full verifier must run.

`agent/snapshots.mjs` is the single checkpoint facade. `createSnapshots(root, { backend: 'auto' | 'git' | 'shadow-git' | 'cas' })` selects `ShadowCheckpointManager` at `<root>/.kiln/snapshots/git` when git is available and the content-addressed SHA-256 store at `<root>/.kiln/snapshots` otherwise. It exposes the legacy `commit/list/diff/restore` methods for the `snapshots` CLI and the richer `checkpoint/createCheckpoint/get/diffTurn/getTurnDiff/trackedFiles/rollback` methods used by the run loop. The CLI's `snapshots` command and `run --checkpoints` path both use this facade; `--no-checkpoints` remains.

The orchestrator runs the static gate in the verify phase before the full verifier. Only a `FAILED` static result skips the build/runtime/browser budget and enters the existing bounded heal loop; `PASSED` and `INCOMPLETE` proceed to the full verifier. `INCOMPLETE` emits a `static-verify` event with status `INCOMPLETE`, `ok:false`, and an unchecked-file count, and may supply its bounded feedback block to the debugger if the full verifier later fails. `PASSED` and `FAILED` events, turn-diff events and static feedback retain their existing shapes.

The `run` CLI prints a static result's skipped tools on its `static:` line (`skipped: tsc (no tsconfig.json; project typecheck skipped)`), and the `result:` JSON carries the same entries as `skippedTools` with `tool` and `reason`, so a skipped typecheck cannot look like a clean pass. The rest of both outputs is unchanged.

## Constraints

- Never point git at the user's repository, even accidentally via inherited `GIT_*` variables.
- Large assets and ignored/secret files are outside checkpoint scope by design; restore preserves unmanaged files.
- The static gate is an early-failure gate, not a replacement for build/runtime/UI verification.
- `INCOMPLETE` is not a failure and must not skip the full verifier; only `FAILED` takes the fast-failure path.
- A tool that is missing, unconfigured, or over budget is recorded in `skippedTools`; a skipped tool by itself does not make the result `INCOMPLETE`. File coverage is the completeness boundary: if every requested changed file was in the selected set, the gate can still be `PASSED` while reporting skipped tools for the full verifier.
- `maxFiles` is a hard selection bound. Hitting it marks the result `INCOMPLETE` and names the omitted paths rather than silently passing.
- The prompt block contains at most the 15 retained diagnostics and names the tools that were skipped. Incomplete feedback is capped at 10 named unchecked files plus a count.
- Biome JSON diagnostics carry zero-based `location.start.line`/`column`, so the parser converts them to the one-based positions the gate reports; Oxlint label spans are already one-based. Both parsers are covered by fixtures shaped like the real `--reporter=json` and `--format json` output.
- Import diagnostics must be tsc-produced. Do not label locally inferred findings as `tool: 'tsc'`, and do not add a new tool-union member to work around it.
- The import pass retains only module-resolution codes; syntax and project type errors keep their existing passes.
- Files that already failed tsc parsing are excluded from the import pass; path aliases that require a project tsconfig are not reported without one.

## Why

A bad multi-file turn should be reversible without manual undo or user-repo pollution, and a missing import, syntax error or type error should fail in milliseconds instead of waiting for a headless browser. The gate must not claim a pass when it only inspected a prefix of the changed files: `INCOMPLETE` preserves the fast path's honesty and delegates the full check. One checkpoint facade removes the duplicate git/CAS selection paths while keeping the CLI commands and turn diffs intact. Sourcing import diagnostics from tsc keeps the diagnostic's `tool` field truthful while preserving the no-tsconfig fast path.

See [[agent-cognitive-runtime]] and [[escalation-packet-contract]].


## Timeline

- time: 2026-11-23T11:12:00
  kind: decision
  summary: "Created this page: Inner-loop shadow checkpoints and fast static verification"
  source: "src/core/verification, agent/orchestrator.mjs, agent/cli.mjs"
  affects: [inner-loop-verification]

- time: 2026-11-23T11:12:12
  kind: decision
  summary: Recorded the shadow-checkpoint and static-gate inner loop
  source: "src/core/verification/shadow-checkpoint.mjs, src/core/verification/static-verification.mjs"
  affects: [inner-loop-verification]

- time: 2026-11-23T11:12:17
  kind: evidence
  summary: "Focused verification suite 4/4, agent/snapshot suites 13/13, real Vite repair through static fast path, typecheck and types.d.ts check pass; full suite 332/334 with only the two known corpus/weights failures."
  source: "node --test tests/verification.test.mjs, node --test tests/agent-e2e.test.mjs tests/snapshots.test.mjs tests/agent.test.mjs, npm run typecheck, npm test"
  affects: [inner-loop-verification]

- time: 2026-11-23T11:19:09
  kind: evidence
  summary: "Added JSX false-positive protection and rollback staging; focused verification suite is 5/5, real Vite repair passes, typecheck/types pass, and full suite is 333/335 with only the two known corpus/weights failures."
  source: "tests/verification.test.mjs, tests/agent-e2e.test.mjs, npm run typecheck, npm test"
  affects: [inner-loop-verification]

- time: 2026-11-23T11:22:01
  kind: decision
  summary: Corrected the shadow-git initialization detail
  source: src/core/verification/shadow-checkpoint.mjs
  affects: [inner-loop-verification]

- time: 2026-11-23T12:49:49
  kind: decision
  summary: Aligned the static gate with the StaticGateResult contract and added linter tool collection
  source: "src/core/verification/static-verification.mjs, src/core/verification/types.d.ts, agent/orchestrator.mjs, tests/verification.test.mjs"
  affects: [inner-loop-verification]

- time: 2026-11-23T12:51:39
  kind: evidence
  summary: "Static gate now returns StaticGateResult with tsc/Biome/Oxlint/ESLint diagnostics, dedupe/sort/cap at 15, totalRawErrors, skippedTools and a formatted debugger feedback block. Focused verification 7/7, Vite E2E pass, full suite 335/337 with only the two known corpus/weights failures, and typecheck pass."
  source: "tests/verification.test.mjs, tests/agent-e2e.test.mjs, npm run typecheck, npm test"
  affects: [inner-loop-verification]

- time: 2026-11-23T12:51:50
  kind: decision
  summary: Clarified skipped-tool semantics in the static gate
  source: src/core/verification/static-verification.mjs
  affects: [inner-loop-verification]

- time: 2026-11-23T15:10:53
  kind: decision
  summary: "Consolidated checkpoints behind agent/snapshots.mjs: createSnapshots selects ShadowCheckpointManager for git and the CAS store without git, exposes legacy commit/list/diff/restore plus checkpoint/diffTurn, and the CLI snapshots command and run loop use that facade."
  source: "agent/snapshots.mjs, agent/cli.mjs, src/core/verification/shadow-checkpoint.mjs, tests/snapshots.test.mjs"
  affects: [inner-loop-verification]

- time: 2026-11-23T15:11:20
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "src/core/verification/shadow-checkpoint.mjs, agent/snapshots.mjs, agent/cli.mjs, tests/snapshots.test.mjs"
  affects: [inner-loop-verification]

- time: 2026-11-23T15:17:08
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "src/core/verification/static-verification.mjs, src/core/verification/types.d.ts, agent/orchestrator.mjs, tests/verification.test.mjs, agent/snapshots.mjs"
  affects: [inner-loop-verification]

- time: 2026-11-23T15:52:05
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "src/core/verification/static-verification.mjs, tests/verification.test.mjs"
  affects: [inner-loop-verification]

- time: 2026-11-23T16:08:25
  kind: evidence
  summary: "CLI surfaces static skipped tools on the static: line and in result JSON skippedTools; brain-cli suite 6/6, manual dry run shows tsc skip, typecheck pass."
  source: "agent/cli.mjs, tests/brain-cli.test.mjs"
  affects: [inner-loop-verification]

- time: 2026-11-23T16:08:40
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: agent/cli.mjs
  affects: [inner-loop-verification]

- time: 2026-11-23T16:11:45
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "src/core/verification/static-verification.mjs, tests/verification.test.mjs"
  affects: [inner-loop-verification]

- time: 2026-11-23T16:11:47
  kind: evidence
  summary: "Added realistic Biome 2.x JSON and Oxlint JSON fixtures covering parser extraction, severity mapping and path normalization; Biome zero-based positions now convert to one-based. Verification suite 11/11."
  source: "tests/verification.test.mjs, src/core/verification/static-verification.mjs"
  affects: [inner-loop-verification]

- time: 2026-11-23T18:47:11
  kind: decision
  summary: "Tests pass an explicit 30s static-gate budget (KILN_STATIC_BUDGET_MS in the CLI); the interactive 1.5s default is unchanged"
  source: "agent/cli.mjs, tests/verification.test.mjs, tests/agent-e2e.test.mjs"
  affects: [inner-loop-verification]
