---
id: model-candidate-union-reranker
title: Candidate-union reranker prototype
category: decision
status: experimental
tags: [evaluation, reranker, candidates, calibration]
created: "2026-11-18T15:30:00"
updated: "2026-11-18T12:56:55"
---

<!-- compiled_truth -->
## What was decided

Kiln has a candidate-union reranker:

- `worker/rerank.js` defines the fixed 17-feature candidate representation, a small linear probability model, and the union ordering.
- `worker/engine.js` accepts `createEngine(weights, { rerank: model })`. Candidates come from lexical memory rows, teacher-written phrasings, exact aliases/phrases, semantic top matches, and the current accepted memory.
- `scripts/train-rerank.mjs` / `npm run rerank:train` fits the model on `eval/set.json` plus `eval/calib.json`, calibrates a refusal threshold on those fit questions, judges on `eval/fresh.json`, and writes `model/rerank.js`.

The guarded reranker is now **on by default in the production Worker**. Direct `createEngine` use remains opt-in. The guard keeps an already-accepted current memory unchanged; the candidate-union model only adds recall when the existing path refused. This is why main and fresh behavior stay at their current levels while calibration refusals are recovered.

Conversational openings (`hello`, `hi`, `thanks`, `who are you`, `what can you do`) are deterministic local behavior replies, not training misses. Exact short persona examples from the training panel, including one-word prompts, bypass the two-content-hit corpus guard because the user explicitly authored them.

## Development judgment

Final run: 1,997 fit candidates (208 positive, 1,789 negative), 17 features, threshold 0.91.

| set | current in | rerank in | current out | rerank out |
| --- | ---: | ---: | ---: | ---: |
| main (fit) | 24/24 | 24/24 | 6/6 | 6/6 |
| calib (fit) | 28 correct, 26 refused, 4 wrong | 52 correct, 1 refused, 5 wrong | — | — |
| fresh (dev judge) | 19/19 | 19/19 | 6/6 | 6/6 |

The fresh development judgment excludes five behavior cases because `worker/behavior.js` answers them before the memory engine; the report prints that omission. The calibration set shows the trade: 24 additional correct answers and 25 fewer refusals, but one additional wrong recall. The guarded reranker therefore adds recall without changing the main or fresh development scores, at the cost of a small precision loss on the calibration paraphrases.

No blind set was read, scored, or used for training or threshold selection.

## Alternatives considered

- Replace the default engine path — rejected; the reranker remains guarded so a failed candidate cannot silently override a known-good answer.
- Use only the highest-probability union candidate — rejected after it lost main and fresh answers on development data.
- Use the current accepted memory as a hard rule outside the model — the current accepted candidate is a model feature; the explicit guard keeps that behavior stable.
- Tune against the blind holdouts — rejected; the frozen blind sets remain one-shot evaluation artifacts, not development data.

## Consequences

- The production Worker uses the guarded reranker; the existing answer object, source, score, and `via` are preserved when it defers.
- `tests/model.test.mjs` covers the feature contract, model artifact, candidate-union evidence, opt-in behavior, the deferral guard, and exact short persona examples.
- `tests/chat-route.test.mjs` covers conversational behavior and the local-only request path.
- `npm test` passes 96/96 and `npm run typecheck` passes.
- The reranker is still a retrieval improvement, not general knowledge. Novel facts remain outside the local model unless they are taught, researched through the private service, or served by a different model.


## Timeline

- time: 2026-11-18T15:30:00
  kind: decision
  summary: "Created this page: Candidate-union reranker prototype"
  source: "reranker implementation and development report, 2026-11-18"
  affects: [model-candidate-union-reranker]

- time: 2026-11-18T15:30:00
  kind: decision
  summary: "Recorded opt-in rerank path, guarded development scores, and no blind evaluation"
  source: "worker/rerank.js, worker/engine.js, scripts/train-rerank.mjs, model/rerank.js"
  affects: [model-candidate-union-reranker]

- time: 2026-11-18T12:56:55
  kind: decision
  summary: "Enabled the guarded candidate-union reranker in the Worker by default; added local conversational behavior and exact short persona examples."
  source: "worker/index.js, worker/engine.js, worker/behavior.js, tests/model.test.mjs, tests/chat-route.test.mjs"
  affects: [model-candidate-union-reranker]
