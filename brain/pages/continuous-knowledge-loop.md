---
id: continuous-knowledge-loop
title: Continuous knowledge loop
category: decision
status: active
tags: [teaching, research, evaluation, operations]
created: "2026-11-18T13:30:44"
updated: "2026-11-21T10:17:22"
---

<!-- compiled_truth -->
# Continuous knowledge loop

Kiln learns through a private Node loop, not through the Worker request path. `npm run teach:loop` asks the configured teacher for new pairs, optionally enriches the batch with sanitized, untrusted-wrapped evidence from the private research service, validates/dedupes the pairs, retrains the local weights, and runs both eval sets before advancing.

A regression restores the previous `model/corpus.json` and `model/weights.js`. The loop stops after three consecutive failed or rolled-back batches, honors `.kiln/knowledge-loop.stop`, and writes PID/status/log files under `.kiln/`. It does not start automatically and cannot hot-reload a deployed Worker; new weights require a rebuild.

The default teacher is OpenRouter's Nemotron 3 Ultra (`openrouter`), and research runs on every batch when the private service reports a search provider. Without one, the loop logs the gap and stays teacher-only, rechecking periodically. Teacher and search keys remain outside the Worker.

Front planning is separate: `worker/thinking.js` splits at most three independent questions, recalls a local memory for each, and combines only when every part passes the local gate. Reply metadata exposes a high-level route plan, not hidden reasoning. Research remains an explicit user opt-in.


## Timeline

- time: 2026-11-18T13:30:44
  kind: decision
  summary: "Created this page: Continuous knowledge loop"
  source: scripts/knowledge-loop.mjs
  affects: [continuous-knowledge-loop]

- time: 2026-11-18T13:30:46
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "scripts/knowledge-loop.mjs; docs/three-layer-integration.md"
  affects: [continuous-knowledge-loop]

- time: 2026-11-18T13:31:21
  kind: evidence
  summary: "Implemented gated continuous teacher/research loop with status, stop file, retries, and eval rollback."
  source: scripts/knowledge-loop.mjs
  affects: [continuous-knowledge-loop]

- time: 2026-11-19T09:33:16
  kind: evidence
  summary: "Distill now retries a truncated or unparseable teacher answer once with a doubled token budget and then with half the requested pairs; stub-teacher tests cover both fallbacks."
  source: "scripts/distill.mjs, tests/distill-retry.test.mjs"
  affects: [continuous-knowledge-loop]

- time: 2026-11-20T18:39:12
  kind: decision
  summary: "Free-tier OpenRouter calls now carry a 150s request deadline with retry on 429/502/503/504 and Retry-After, so a queued batch fails in minutes instead of hanging for hours. The eval gate was rejecting real regressions, not good batches: one weak recall (in-09) flipped on every retrain, so a cost/CPU pair was taught instead of relaxing the gate."
  affects: [continuous-knowledge-loop]

- time: 2026-11-21T10:17:22
  kind: decision
  summary: "Folded cheap/cheaper/cheapest into one synonym group; in-09 now recalls the cost/CPU pair at lexical 0.764 vs 0.585, rerank 0.938 vs 0.676; main and fresh 30/30 and one gated batch passed (1227 to 1231)"
  source: session 2026-11-21
  affects: [continuous-knowledge-loop]
