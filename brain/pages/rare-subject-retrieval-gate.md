---
id: rare-subject-retrieval-gate
title: Rare-subject retrieval gate and near-tie policy
category: decision
status: active
tags: [retrieval, engine]
created: "2026-12-07T16:39:34"
updated: "2026-12-07T17:09:51"
---

<!-- compiled_truth -->
## What was decided

Retrieval gets two narrow policies in `worker/engine-core.js`:

1. **Rare-subject gate.** A memory with more than `MIN_CONTENT_HITS` (2) overlapping content words is no longer decisive by itself. If the question contains a rare in-vocabulary subject word (document frequency at or below 0.1% of the corpus, minimum 1), the broad match must cover at least one such word (directly or through a known synonym) or it is under-specified. This targets the measured generic-sibling failure: a short memory matching four common words ("redirect", "search") while missing the subject ("temporary", "pwa", "installation").
2. **Near-tie preference.** `preferMemory()` breaks a score gap under 0.03 by phrase evidence, then memory coverage (only when the scores are not exactly equal), then content hits. Exact score ties keep corpus order.

Also: `modelInfo()` reports `semantic` and `vectors`; `loadSemanticModel` and `createEngine` refuse a vector file whose document count does not match the weights instead of silently dropping semantic search.

## Why

`eval/results/blind-240-20120-2026-11-24.json` scored 27/180 in-domain (15%) while main/fresh were 96.7%/83.3%. The documented cause (`docs/blind-240-run-comparison-2026-11-24.md`) is generic 3-4-hit siblings displacing specific gold memories, because `underSpecified` exempted them at `hits > 2`. The rare-subject gate removes that exemption only for questions with a genuinely distinctive subject word, so it does not touch queries whose rare words a correct paraphrase may omit.

## Blast radius

- `worker/engine-core.js`: `underSpecified`, `preferMemory`, `modelInfo`.
- `worker/index.js`: vector-count integrity guard in `loadSemanticModel`.
- `tests/model.test.mjs`: specificity, tie-break, semantic-info tests.
- Fresh gate: 20/24 -> 22/24 in-domain, 25/30 -> 27/30 overall (gains f-in-01, f-in-11; no losses). Main: 29/30 -> 30/30.
- Known limit: blind u-111 and u-113 still resolve to generic siblings because their specific memory is itself rejected and the reranker deliberately decides the refusal branch; overriding it would break the tested refusal policy. u-112 now returns the gold breadcrumb memory.

# PATCH 002 final report (2026-12-07)

This section persists the mission report in the same artifact that records the retrieval half of PATCH 002. Code behavior is unchanged by the housekeeping pass that wrote this section; no eval was re-run for it.

## Files touched and per-file changes

- `worker/engine-core.js` — rare-subject gate (`underSpecified`), `preferMemory` near-tie policy, `modelInfo` semantic/vector counts; optional `question` on `createReply`, with `why.query` holding the verbatim user turn and `why.resolvedQuery` holding the combined follow-up query.
- `worker/index.js` — vector-count integrity guard in `loadSemanticModel`; chat passes the latest user turn as `question` while retrieval uses the resolved follow-up query.
- `worker/thinking.js` — `REFERENCE_OBJECT` resolves "the other one?" and "the second one?" without a conjunction; action verbs (`disable`, `enable`, `add`, `remove`, `fix`, …) let multi-part splitting retain forms such as "center a div and disable CSS animations".
- `worker/runtime-engine.js` — canonical engine factory (`memoryGate`, vectors pass-through, reranker plus override) shared by the Worker and eval.
- `scripts/eval.mjs` — answer-level metrics over real runs: concept coverage (`expect` any-of; behaviour `require` AND-groups), informational variant breadth, unsupported/forbidden claims, evidence and synthesis-lead alignment, verbatim-question preservation, abstention honesty; per-case `quality` plus aggregate `answerQuality`.
- `tests/model.test.mjs` — specificity, tie-break, semantic-info, verbatim-question, resolved-follow-up and no-cross-conversation-bleed tests.
- `tests/thinking.test.mjs` — reference-object follow-ups, conjunction multi-part splitting, cross-conversation anchoring.
- `tests/chat-route.test.mjs` — follow-up assertion now checks verbatim `why.query` plus `why.resolvedQuery`.
- `tests/refusal-rule.test.mjs` — pins the runtime factory and the refusal guard it must not weaken.
- `package.json` — typecheck chain syntax-checks `worker/runtime-engine.js`.
- `brain/pages/runtime-engine-factory.md`, `brain/pages/rare-subject-retrieval-gate.md`, `brain/index.md` — decision records and index.

## Bugs fixed

- "the other one?" and "the second one?" initially resolved to `null`; both now anchor to the current subject. "and the other one?" already worked and was left alone.
- "How do I center a div and disable CSS animations?" split into 0 parts; it now splits into 2, both parts are recalled, and both appear in the combined answer. The explicit "and how do I …" form already worked.
- A follow-up reply reported the concatenated retrieval query as `why.query`; the reply now preserves the user's exact latest turn and exposes the rewrite separately as `why.resolvedQuery`.
- The eval harness could not score answers at all; it now reports concept coverage, variant breadth, unsupported claims, evidence alignment, verbatim questions and abstention from actual runs.

## Eval metrics and per-case failures

- Main: retrieval 30/30 (24/24 in, 6/6 out); answer quality 30/30. Concepts 24/24 complete, variant breadth 0.708, unsupported 0, evidence 24/24 aligned, questions 30/30, abstained 0 in / 6 out.
- Fresh: retrieval 27/30 (22/24 in, 5/6 out); answer quality 29/30. Concepts 5/5 behaviour cases, unsupported 0, evidence 22/22, questions 30/30, abstained 0 in / 5 out.
- Answer-quality failure: `f-out-03` ("How do I install a ceiling fan safely?") answers confidently from "What is the safest way to relocate a standing fan?".
- Retrieval failures: `f-in-03` (Friday model update) recalls "Make this warmer: Send the file by Friday." and `f-in-15` (report model quality to a non-technical founder) recalls "How do I evaluate whether my model is good?".
- Diagnosis: retrieval ceiling, not composition. No main case drops a concept that exists in its recalled memory (0 cases, 0 variants). `f-out-03` (score 0.634, semantic 0.634, 1 shared evidence term) is nearly identical to the wrong recall `f-in-03` (0.631, 0.631, 1), while the correct in-domain `f-in-01` has a lower score (0.325) and zero evidence hits. Applying the existing `sourceCoversQuery` check to the primary would reject 8/24 main and 7/21 fresh in-domain answers. No lexical/evidence threshold separates the near-neighbour OOD case from supported paraphrases.

## Attempted and reverted answer-side evidence gate

Attempted: require at least two question content tokens across the memories actually composed (`MIN_ANSWER_EVIDENCE = 2`) and take the existing abstention path otherwise.

- Main: retrieval 30/30 and answer quality 30/30, unchanged.
- Fresh before (kept baseline): retrieval 27/30 (22/24 in, 5/6 out), answer quality **29/30**.
- Fresh with the gate: retrieval 27/30 (21/24 in, 6/6 out), answer quality **27/30**; it fixed `f-out-03` but abstained the correct in-domain `f-in-01`, `f-in-03` and `f-in-15`.
- Decision: reverted in full (`worker/synthesis.js` has no diff; the engine abstention block was removed). Keeping it would regress answer quality 29/30 -> 27/30.

## Verification actually executed (kept tree)

- Focused `thinking` + `model` + `refusal-rule`: 52/52 pass, exit 0.
- `npm test`: 557/557 pass, exit 0.
- `npm run typecheck`: exit 0.
- `npm run browser:typecheck`: exit 0.
- `npm run test:browser`: 25/25 pass, exit 0.
- Eval main: retrieval 30/30, answer quality 30/30.
- Eval fresh: retrieval 27/30, answer quality 29/30.

## Comparison with recorded baseline artifacts

- `eval/results/main-20120-2026-11-23.json`: 29/30 (24/24 in, 5/6 out) -> 30/30 (24/24, 6/6); fixed `out-05`.
- `eval/results/fresh-20120-2026-11-23.json`: 25/30 (20/24 in, 5/6 out) -> 27/30 (22/24, 5/6); fixed `f-in-01` and `f-in-11`; no retrieval losses.
- Caveat: those artifacts predate the answer-quality metrics, so they compare retrieval identity only. Answer quality is compared against the measured kept baseline above.

## Remaining problems

- `f-out-03` still answers confidently; `f-in-03` and `f-in-15` still recall wrong memories. All three are retrieval-ceiling failures under the frozen gate.
- Fresh answer quality cannot reach 30/30 without a retrieval-side fix or a trained evidence/domain discriminator.
- Evidence scoring validates source/winner and lead membership, not sentence-level citations.

## Anything reverted

The answer-side evidence gate in `worker/synthesis.js` plus the corresponding `worker/engine-core.js` abstention block. Reverted after fresh answer quality fell from 29/30 to 27/30.

## Recommended next patch

Unfreeze and calibrate the retrieval gate specifically for reranker-accepted candidates that miss a rare subject (the `f-out-03`/`f-in-03` class), against a fresh holdout containing near-neighbour OOD pairs. Do not retry an answer-side threshold: supported and unsupported cases are not separable with the current signals. A secondary patch should add a small scored context set so follow-up behavior is measured rather than probed.

## Stages measured and limitations

Measured: retrieval identity on main and fresh against recorded artifacts; answer quality on main and fresh (concept coverage/breadth, unsupported claims, evidence and lead alignment, verbatim questions, abstention); query understanding/context through probes and regression tests (follow-up resolution, multi-part retention, verbatim preservation, no cross-conversation bleed).

Not re-scored: follow-up cases, blind-240, and any already-consumed set. Context behavior is covered by probes/tests, not a scored eval set.

## Housekeeping

Temporary probes `.tmp-probe-context.mjs`, `.tmp-probe-answer.mjs`, `.tmp-probe-evidence.mjs` and the stray untracked `screenshot.png` were removed. Temporary eval outputs were written outside the repository (OS temp). No probe script was added under `scripts/`; the existing tracked `scripts/probe.mjs`, `scripts/measure-models.mjs`, `scripts/topic-coverage.mjs` and `probe/` are pre-existing and untouched. The kept tree contains only the PATCH 002 files; no pipeline behavior was changed by this housekeeping pass.


## Timeline

- time: 2026-12-07T16:39:34
  kind: decision
  summary: "Created this page: Rare-subject retrieval gate and near-tie policy"
  source: created via brain create-page
  affects: [rare-subject-retrieval-gate]

- time: 2026-12-07T16:39:35
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: brain update-truth
  affects: [rare-subject-retrieval-gate]

- time: 2026-12-07T17:07:52
  kind: decision
  summary: "Persisted the PATCH 002 final report: answer-quality metrics, context fixes, and the measured-and-reverted evidence gate"
  source: PATCH 002 verification
  affects: [rare-subject-retrieval-gate]

- time: 2026-12-07T17:09:51
  kind: decision
  summary: Restored the complete PATCH 002 final report after the first write was truncated
  source: PATCH 002 verification
  affects: [rare-subject-retrieval-gate]
