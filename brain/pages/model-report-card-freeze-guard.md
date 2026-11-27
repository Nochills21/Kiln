---
id: model-report-card-freeze-guard
title: Model report card and one-shot freeze guard
category: decision
status: active
tags: [evaluation, holdout, governance]
created: "2026-11-18T12:11:12"
updated: "2026-11-24T13:12:59"
---

<!-- compiled_truth -->
## What was decided

Kiln has a single report-card command:

`npm run report:card` or `node scripts/eval.mjs --report-card`.

It prints live current-model scores for the main and fresh eval sets, then the saved one-shot scores for the blind holdouts. Each frozen set is verified against its manifest before any score is used: SHA-256, manifest path, declared composition, and case-to-score association must all match. The three registered sets are `eval/blind-holdout.json`, `eval/blind-aliases.json`, and the broad `eval/blind-240.json` set.

The broad set mixes four categories: 60 paraphrases, 60 scenario-style unseen questions, 60 code questions, and 60 out-of-domain prompts. The first three are exact-gold rewrites of source memories; out-of-domain cases count as correct only when the engine refuses. `eval/blind-240.json` is frozen read-only at SHA-256 `0c6f4dcfd06c7d4143505edc054b16aa95f9956ec9771a49eeb6da5507834fc7`. Its one-shot score is `eval/results/blind-240.json`.

The report card separates each domain into correct, refused (mode unknown), wrong recall (a recalled memory that did not satisfy the case), and other failures. Out-of-domain refusals are counted even when they are correct, so the refusal behavior stays visible instead of collapsing into the accuracy percentage. Sets that declare categories also print a category total.

A frozen blind set is one-shot. `scripts/eval.mjs` refuses it without `--holdout`, verifies the freeze hash, requires output into its registered score artifact, and refuses a second score once that artifact exists. The report card never scores a frozen set; it reads the existing artifact and validates that its case IDs, prompts, domains, and categories match the frozen questions. A mismatched or missing artifact fails verification.

`--rescore` is the audited exception for tracking a later weights version. It still requires `--holdout`, verifies the frozen hash, requires a new `--out` path, refuses to overwrite the registered one-shot artifact, stamps `runAt`, `scoreKind: "rescore"`, `setSha256`, `weights`, `pairs`, and an optional `--compare` baseline, and skips the post-freeze corpus duplicate check because the set was already frozen and validated. It must not be used for tuning.

On 2026-11-23 the audited rescore against the 9,086-pair weights scored 84/240 (35.0%): in-domain 31/180 (17.2%), out-of-domain 53/60 (88.3%), versus the one-shot 91/240 (37.9%), 37/180 (20.6%), 54/60 (90%) at 3,919 pairs. The rerun on the same 9,086-pair weights at 2026-11-23T17:52Z scored 85/240 (35.4%): in-domain 32/180 (17.8%), out-of-domain 53/60 (88.3%) — +1 overall and +1 in-domain over the prior rescore, but still below the one-shot. Artifacts are `eval/results/blind-240-9086-2026-11-23.json` and `eval/results/blind-240-9086-2026-11-23-rerun.json`; both record one 0.75-Jaccard near-duplicate between a blind prompt and the 9,086 trained prompts (`trainingOverlap`), so these are indicative comparisons, not clean holdouts.

On 2026-11-23 the corpus, weights and memory vectors were rebuilt together at 20,120 pairs (weights snapshot hash `37af28d174dcb95de441bbeec14f1d4fa6d5262458c941993078872333089a34`). Main scored 29/30 (24/24 in, 5/6 out) in `eval/results/main-20120-2026-11-23.json`; fresh scored 25/30 (20/24 in, 5/6 out) in `eval/results/fresh-20120-2026-11-23.json`; the report card was captured in `eval/results/report-card-20120-2026-11-23.txt`. The blind one-shot rows remain historical and were not rerun. The retrain introduced six retrieval false-recall test failures, so it is not a free upgrade.

The blind aliases manifest previously named the wrong holdout path even though its hash matched `blind-aliases.json`; that metadata was corrected without changing the frozen bytes. Future freeze generation now writes the actual output path into the manifest.

The current-engine broad baseline is 91/240 overall: paraphrases 14/60, unseen 10/60, code 13/60, out-of-domain 54/60. In-domain failures split into 69 refusals and 74 wrong recalls.


## Timeline

- time: 2026-11-18T12:11:12
  kind: decision
  summary: "Created this page: Model report card and one-shot freeze guard"
  source: "report-card implementation, 2026-11-18"
  affects: [model-report-card-freeze-guard]

- time: 2026-11-18T12:11:14
  kind: decision
  summary: "Recorded the frozen-set registry, report-card command, and one-shot blind guard"
  source: "scripts/frozen.mjs, scripts/eval.mjs, scripts/freeze-holdout.mjs, tests/frozen.test.mjs"
  affects: [model-report-card-freeze-guard]

- time: 2026-11-21T17:06:32
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: brain update-truth
  affects: [model-report-card-freeze-guard]

- time: 2026-11-21T17:06:37
  kind: evidence
  summary: "Froze and scored the broad blind set before any engine commit: 240 cases (60 paraphrase, 60 unseen, 60 code, 60 out-of-domain), hash 0c6f4dcfd06c7d4143505edc054b16aa95f9956ec9771a49eeb6da5507834fc7. Current engine baseline: in-domain 37/180 (20.6%), out-of-domain 54/60 (90%), overall 91/240 (37.9%); categories paraphrase 14/60, unseen 10/60, code 13/60, out 54/60. In-domain failures were 69 refusals and 74 wrong recalls. The set is registered and the score artifact is locked after the one run."
  source: "scripts/freeze-broad-blind.mjs, eval/blind-240.json, eval/results/blind-240.json, npm run report:card"
  affects: [model-report-card-freeze-guard, local-first-answer-path]

- time: 2026-11-23T19:11:38
  kind: decision
  summary: "Added audited blind rescore path and recorded the 2026-11-23 9,086-pair result"
  source: "scripts/eval.mjs, eval/results/blind-240-9086-2026-11-23.json"
  affects: [model-report-card-freeze-guard]

- time: 2026-11-23T19:11:39
  kind: evidence
  summary: "Audited blind-240 rescore on current 9,086-pair weights: 84/240 overall (35.0%), 31/180 in-domain (17.2%), 53/60 out-of-domain (88.3%); one-shot baseline 91/240 (37.9%), 37/180 (20.6%), 54/60 (90%)"
  source: "eval/results/blind-240-9086-2026-11-23.json, eval/results/blind-240.json"
  affects: [model-report-card-freeze-guard]

- time: 2026-11-23T19:15:31
  kind: decision
  summary: "Recorded the blind rescore, restored alternatives/consequences, and noted the training overlap"
  source: "eval/results/blind-240-9086-2026-11-23.json, scripts/eval.mjs"
  affects: [model-report-card-freeze-guard]

- time: 2026-11-23T19:41:46
  kind: decision
  summary: "Recorded the aligned 20,120-pair snapshot and its main/fresh/report-card results"
  source: "eval/results/main-20120-2026-11-23.json, eval/results/fresh-20120-2026-11-23.json, eval/results/report-card-20120-2026-11-23.txt, model/weights.js, model/memory-vectors.js"
  affects: [model-report-card-freeze-guard]

- time: 2026-11-23T19:41:48
  kind: evidence
  summary: "Rebuilt corpus/weights/vectors at 20,120 pairs on 2026-11-23: main 29/30 (24/24 in, 5/6 out), fresh 25/30 (20/24 in, 5/6 out); report card captured. Blind scores left as historical one-shots."
  source: "eval/results/main-20120-2026-11-23.json, eval/results/fresh-20120-2026-11-23.json, eval/results/report-card-20120-2026-11-23.txt"
  affects: [model-report-card-freeze-guard]

- time: 2026-11-23T20:54:48
  kind: decision
  summary: "Recorded the 9,086-pair blind-240 rerun (85/240, 35.4%)"
  source: "eval/results/blind-240-9086-2026-11-23-rerun.json, scripts/eval.mjs"
  affects: [model-report-card-freeze-guard]

- time: 2026-11-24T11:49:16
  kind: evidence
  summary: "The six false-recall regressions from the 20,120-pair retrain are fixed in engine-core; npm test passes 392/392 with the original assertions."
  source: "npm test, worker/engine-core.js"
  affects: [model-report-card-freeze-guard]

- time: 2026-11-24T13:08:05
  kind: evidence
  summary: "Case-level audit of blind-240: 84→85 is only b240-p-024 (refused→correct) after the 9,086 vectors were rebuilt; same weights, so the fair 9,086 comparison to the one-shot 91 is 85. From 91→85: five in-domain correct answers lost (p-035 and c-172 became refusals; u-111, u-112, u-113 became wrong recalls), in-domain refusals flat at 69, wrong recalls 74→79, with 10 wrong→refused and 12 refused→wrong. OOD 54→53. Current-engine probe with 9,086 weights/vectors: underSpecified fixes out-014; u-111/u-112/u-113 still pick generic 3–4-hit siblings; p-035 gold semantic 0.844 but margin 0.115<0.14; c-172 lexical 0.39785<0.40 and semantic 0.804/margin 0.099. No retraining; proposed fixes are in docs/blind-240-run-comparison-2026-11-24.md."
  source: "eval/results/blind-240.json, eval/results/blind-240-9086-2026-11-23.json, eval/results/blind-240-9086-2026-11-23-rerun.json, .kiln/embed-9086-hf.log, docs/blind-240-run-comparison-2026-11-24.md"
  affects: [model-report-card-freeze-guard, retrieval-reranker-override-prototype]

- time: 2026-11-24T13:12:59
  kind: evidence
  summary: "Re-ran blind-240 with the archived 9,086 weights and matching 9,086 vectors on the current engine: 90/240 (35/180 in, 55/60 out), not 85. Two consecutive current-code runs were case-identical (0 differences in mode/score/source/correct/answer), so there are no nondeterministic cases; 85 is a historical artifact from the 2026-11-23 engine revision and cannot be reproduced from current code without that revision. The 22 deterministic changes from 85 to 90 are gains p-014, p-050, p-053, p-060 plus OOD out-014, out-018, out-046; losses u-085 and out-043; and abstention shifts (10 wrong→refused, 3 refused→wrong). Current mix is 35 correct / 74 refused / 71 wrong in-domain, versus 32 / 69 / 79 at 85. Report: docs/blind-240-reproducibility-2026-11-24.md; artifacts rerun2/rerun3."
  source: "eval/results/blind-240-9086-2026-11-24-rerun2.json, eval/results/blind-240-9086-2026-11-24-rerun3.json, eval/results/blind-240-9086-2026-11-23-rerun.json, docs/blind-240-reproducibility-2026-11-24.md"
  affects: [model-report-card-freeze-guard, retrieval-reranker-override-prototype]
