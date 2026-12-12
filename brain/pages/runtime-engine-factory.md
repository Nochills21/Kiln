---
id: runtime-engine-factory
title: Runtime engine factory is canonical
category: decision
status: active
tags: [retrieval, engine]
created: "2026-12-06T22:52:41"
updated: "2026-12-07T08:04:51"
---

<!-- compiled_truth -->
## What was decided

`worker/runtime-engine.js` is the canonical local answer-engine configuration. The production Worker (`worker/index.js`) and the eval script (`scripts/eval.mjs`) build their engines through `createRuntimeEngine`, so the Worker retrieval policy is defined once and cannot drift.

The factory pins:

- `memoryGate: true`
- `memoryVectors` passes through from the caller: null for the lexical-only build, the decoded vectors for the semantic build
- `rerank: rerankModel` with `rerankOverride: true`

Call sites no longer pass ad-hoc `createEngine` options. The eval's legacy engine keeps `createEngine(weights, { memoryGate: false })`.

## Why

The Worker and the eval duplicated the same engine options inline, so the recorded policy could drift: the eval once graded a path no user sees. The factory single-sources the policy, and tests pin it: `tests/model.test.mjs` compares the factory's replies against the explicit Worker configuration for several prompts, and `tests/refusal-rule.test.mjs` pins the factory source.

## Blast radius

- `worker/index.js`: `loadModel` and `loadSemanticModel` call `createRuntimeEngine`.
- `scripts/eval.mjs`: `engineMode: 'current'` uses `createRuntimeEngine(weights, { memoryVectors })`; `'legacy'` keeps `createEngine(weights, { memoryGate: false })`.
- `package.json`: the typecheck chain also syntax-checks `worker/runtime-engine.js`.

See [[retrieval-reranker-override-prototype]] for the override's measured behavior.


## Timeline

- time: 2026-12-06T22:52:41
  kind: decision
  summary: "Created this page: Runtime engine factory is canonical"
  source: created via brain create-page
  affects: [runtime-engine-factory]

- time: 2026-12-07T08:04:51
  kind: decision
  summary: "Filled in the compiled_truth: runtime-engine.js is the canonical engine factory shared by the Worker and the eval; tests pin the policy"
  source: brain update-truth
  affects: [runtime-engine-factory]
