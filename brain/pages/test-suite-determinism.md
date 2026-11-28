---
id: test-suite-determinism
title: Deterministic test suite and CI
category: decision
status: active
tags: [testing, ci, model, verification]
created: "2026-11-23T18:47:06"
updated: "2026-11-28T13:21:35"
---

<!-- compiled_truth -->
## What was decided

`npm test` is a deterministic gate and CI enforces it. At the 20,120-pair
snapshot it passes **392/392**, including the six retrieval assertions that the
retrain had turned red.

- **Corpus and weights are separate artifacts.** `model/corpus.json` is
  append-only; `model/weights.js` is a trained snapshot. Tests assert the
  snapshot's internal consistency and that every trained prompt still exists in
  the corpus, not `weights.pairs === corpus.length`.
- **The 20,120-pair false recalls are fixed in retrieval, not in tests.**
  `worker/engine-core.js` now rejects a marginal two-word overlap when the
  query's remaining subject words are unaccounted for: two or more unmatched
  content words, or one unknown subject word with low memory coverage. Carded
  rare slots, decisive three-hit/high-coverage memories, and user-authored or
  shared memories are exempt. The reranker also refuses an under-specified
  candidate, so the gate holds on the Worker path.
- **Curated device facts report the displaced research record.** When a fact
  outranks a same-query research record, `why.runnerUp` is that research record
  instead of an unrelated corpus neighbor the reranker scored higher.
- **Timing-sensitive tests use conditions, not sleeps.** DAG/BuildDAG builders
  use explicit release gates; preview-bridge tests poll bounded deadlines.
- **Static-gate tests use an explicit 30s budget** through
  `KILN_STATIC_BUDGET_MS`; the interactive default stays 1.5s.
- **CI** runs all documented typechecks, `npm run size:check` and `npm test` on
  Node 22, plus the browser suite with Playwright Chromium.

## Constraints

- Do not weaken assertions to make the suite pass; the engine gate above is the
  fix, and the original six expectations were left intact.
- Do not raise the interactive static-gate budget; pass a budget in tests.
- Keep `npm test` free of network and API keys.
- CI must not require branded Chrome.

## Why

A larger corpus adds neighbors that share generic two-word phrases. Requiring
two hits alone let those neighbors answer questions whose actual subject they
never mention. The under-specified gate keeps the recall paths that carry real
evidence and rejects the shallow ones.

See [[worker-performance-budgets]] for the model-load changes.


## Timeline

- time: 2026-11-23T18:47:06
  kind: decision
  summary: "Created this page: Deterministic test suite and CI"
  source: "tests, .github/workflows/ci.yml, worker/engine.js, agent/cli.mjs"
  affects: [test-suite-determinism]

- time: 2026-11-23T18:47:08
  kind: decision
  summary: "Made the suite deterministic: snapshot-integrity corpus tests, explicit static budgets for tests/E2E, and a two-job CI workflow"
  source: "tests, .github/workflows/ci.yml, agent/cli.mjs"
  affects: [test-suite-determinism]

- time: 2026-11-23T18:47:33
  kind: decision
  summary: "Deterministic suite: snapshot-integrity corpus tests, explicit static budgets, CI"
  source: "tests, .github/workflows/ci.yml, agent/cli.mjs"
  affects: [test-suite-determinism]

- time: 2026-11-23T19:08:20
  kind: decision
  summary: "Suite is 384/384 green; one walker consolidation added a regression test"
  source: "tests, npm test"
  affects: [test-suite-determinism]

- time: 2026-11-23T19:30:22
  kind: decision
  summary: "Expanded CI to all pushes/PRs with typecheck, core:typecheck, types:check, browser:typecheck and studio:typecheck; replaced fixed sleeps in DAG, BuildDAG and preview-bridge tests with explicit gates and bounded condition polling"
  source: ".github/workflows/ci.yml, tests/dag-executor.test.mjs, tests/agent.test.mjs, tests/ui-qa.test.mjs, tests/preview-inspector.test.mjs"
  affects: [test-suite-determinism]

- time: 2026-11-23T19:30:47
  kind: decision
  summary: "CI now runs every documented typecheck on every push/PR; timing-sensitive tests use gates and polling"
  source: ".github/workflows/ci.yml, tests/dag-executor.test.mjs, tests/agent.test.mjs, tests/ui-qa.test.mjs, tests/preview-inspector.test.mjs"
  affects: [test-suite-determinism]

- time: 2026-11-23T19:41:29
  kind: decision
  summary: "Recorded the 20,120 retrain's six false-recall failures; suite is 379/385, not green"
  source: "npm test, eval/results/main-20120-2026-11-23.json, eval/results/fresh-20120-2026-11-23.json"
  affects: [test-suite-determinism]

- time: 2026-11-23T19:41:30
  kind: reversal
  summary: "Reversal: the suite is no longer 385/385 green after the 20,120-pair retrain. Main 29/30 and fresh 25/30; six false-recall tests fail and were not weakened."
  source: "npm test, model/weights.js, model/memory-vectors.js, eval/results/main-20120-2026-11-23.json, eval/results/fresh-20120-2026-11-23.json"
  affects: [test-suite-determinism]

- time: 2026-11-24T11:49:12
  kind: decision
  summary: "Suite is green 392/392 at 20,120 pairs; the six false recalls are fixed in engine-core without changing assertions."
  source: "npm test, npm run typecheck, worker/engine-core.js"
  affects: [test-suite-determinism]

- time: 2026-11-24T11:49:14
  kind: reversal
  summary: "Reversal: suite is green 392/392 at 20,120 pairs after the under-specified-query gate and curated-fact runner-up fix; the six assertions were not changed."
  source: "npm test, npm run typecheck, worker/engine-core.js"
  affects: [test-suite-determinism]

- time: 2026-11-28T13:21:35
  kind: decision
  summary: "The suite runs through scripts/run-tests.mjs with an explicit file list: node --test rejects a directory on Node 22 (the CI version) and npm scripts do not glob on Windows. npm test is the 468-test unit suite (--skip browser), npm run test:browser is the 23 page tests for the job that installs Chromium, and each test has a 120s bound so a hang names itself. Tests must also create the gitignored .kiln/ state dir they mkdtemp into, or seven of them pass only on a warm machine."
  source: "scripts/run-tests.mjs, package.json, .github/workflows/ci.yml, tests/compliance.test.mjs, tests/grow-domains.test.mjs"
  affects: [test-suite-determinism]
