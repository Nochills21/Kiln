---
id: retrieval-reranker-override-prototype
title: Retrieval reranker override prototype
category: decision
status: active
tags: [retrieval, reranking, evaluation]
created: "2026-11-21T17:20:12"
updated: "2026-11-25T16:24:57"
---

<!-- compiled_truth -->
## What was decided

The candidate-union reranker stays, and its opt-in override is now **on in
production** (`worker/index.js` passes `rerankOverride: true` to both
`createEngine` calls). It adds no generative model and no request-time teacher
call.

The override requires all of:

- the alternative's reranker probability clears `0.89`;
- it is at least `0.02` above the currently accepted candidate;
- it has independent evidence: at least two lexical content hits, or semantic
  similarity `>= 0.70` with phrasing coverage `>= 0.45`.

Enabling it also adds semantic candidates to the union even when the lexical
path is strong, so every reply pays one extra semantic scan once the vectors are
decoded.

## Measured development result

113 rerankable development cases: 58 calibration paraphrases, 30 main-dev cases,
25 source-labelled fresh-dev cases (12 out-of-domain inside the 30 and 25). The
frozen 240-case blind set is not read or scored.

| Config | Overall | In-domain | Out-of-domain |
|---|---:|---:|---:|
| baseline | 80/113 (70.8%) | 69/101 | 11/12 |
| shipped, reranker only | 96/113 (85.0%) | 85/101 | 11/12 |
| **shipped + override (now production)** | **100/113 (88.5%)** | **89/101** | **11/12** |

`npm run prototype:retrieval` reports: changed 5, fixed 4 (`c-022`, `c-036`,
`c-037`, `c-055`), regressed 0. Latency is unchanged: `npm run perf:check`
still passes with compute p95 157 ms against a 400 ms budget.

## Two defects found while promoting it

1. **The eval graded a path no user sees.** `scripts/eval.mjs` built the engine
   without `rerank`, while `worker/index.js` always passes it. That made every
   semantic candidate unable to win and understated production. The eval now
   passes `model/rerank.js`, so the recorded frozen `blind-240` score of 91/240
   (37.9%) was produced on the pre-rerank path and is not comparable to any
   later run.
2. **The under-specified veto was refusing the reranker's confident picks.** In
   the refusal branch the lexical veto was applied on top of the model's own
   calibrated threshold, refusing paraphrases the model scored 0.95-0.96. The
   branch now accepts a candidate that clears the model threshold with at least
   one real content hit. Live fresh-dev went 24/30 → 26/30 with out-of-domain
   refusal unchanged at 5/6.

## Why Kiln still refuses a third of in-domain paraphrases

On the 60 live labelled cases, the reranker's top probability is 0.84-0.96 for
in-domain refusals and 0.69-0.88 for out-of-domain refusals; centered semantic
similarity is 0.49-0.65 versus 0.28-0.59. **Neither signal separates the two
populations**, so lowering the 0.91 threshold would buy recall by accepting
out-of-domain questions. The remaining work is better evidence (a reranker
retrained with paraphrase positives and near-miss negatives, or alias/synonym
expansion), not a threshold change.

## Alternatives considered

- Always letting the reranker override the current answer — rejected; it
  regressed correct answers on shallow semantic matches.
- Lowering the global reranker threshold — rejected; out-of-domain tops reach
  0.88 and do not separate from in-domain refusals.
- Retraining the reranker with new features — deferred; the override rule is
  smaller and measurable.
- Re-running the frozen blind set — rejected; the one-shot score is locked.

## Consequences

- `worker/index.js` enables `rerankOverride`; the knobs
  `rerankOverrideMargin` and `rerankRecallFloor` remain available.
- `npm run prototype:retrieval` reproduces the dev comparison; `npm run
  eval:blind240` still refuses to re-score the frozen set.
- A new, independently generated frozen set is the next honest confirmation
  step.


## Timeline

- time: 2026-11-21T17:20:12
  kind: decision
  summary: "Created this page: Retrieval reranker override prototype"
  source: "scripts/prototype-retrieval.mjs, 2026-11-21"
  affects: [retrieval-reranker-override-prototype]

- time: 2026-11-21T17:20:30
  kind: decision
  summary: Prototyped an evidence-gated reranker override with a measured development delta
  source: "scripts/prototype-retrieval.mjs, worker/engine.js"
  affects: [retrieval-reranker-override-prototype]

- time: 2026-11-21T17:23:11
  kind: evidence
  summary: "Three-way development measurement: no-rerank baseline 87/113 (77.0%), shipped reranker 102/113 (90.3%), prototype 110/113 (97.3%). Paraphrase calibration 32/58 → 47/58 → 55/58; in-domain wrong recalls 6 → 6 → 1 and refusals 20 → 5 → 2. Main 30/30 and fresh 25/25 unchanged; out-of-domain 12/12 unchanged. Prototype adds 8 fixed and 0 regressions versus the shipped reranker."
  source: "scripts/prototype-retrieval.mjs, 2026-11-21"
  affects: [retrieval-reranker-override-prototype, model-report-card-freeze-guard]

- time: 2026-11-24T13:23:43
  kind: decision
  summary: "The reranker no longer lets the under-specified gate veto a candidate with strong semantic evidence (semantic similarity >= RERANK_OVERRIDE_SEMANTIC, 0.7). The exemption applies to both the replacement evidence gate and the new-recall branch; weak lexical candidates still hit the veto. Added a focused model regression test for a zero-lexical-overlap zipper paraphrase that the reranker accepts via semantic evidence. npm test: 393/393 pass."
  source: "worker/engine-core.js, tests/model.test.mjs, README.md"
  affects: [retrieval-reranker-override-prototype, model-report-card-freeze-guard]

- time: 2026-11-25T16:03:19
  kind: decision
  summary: "Promoted: rerankOverride is now on in worker/index.js (+4/113 dev, 0 regressions, latency unchanged); eval now passes the reranker so it grades the shipped path"
  source: "dev sets + prototype:retrieval + perf:check, 2026-11-25"
  affects: [retrieval-reranker-override-prototype]

- time: 2026-11-25T16:24:57
  kind: evidence
  summary: "Regression tests added for the relaxed refusal rule and the enabled override (tests/refusal-rule.test.mjs, 7 tests); mutation-checked by re-adding the lexical veto and removing rerankOverride from index.js, which failed 4 of them"
  source: "tests/refusal-rule.test.mjs, 2026-11-25"
  affects: [retrieval-reranker-override-prototype]
