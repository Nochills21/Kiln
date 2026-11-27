---
id: answer-path-performance
title: Skip unnecessary vector work and pace streams faster
category: decision
status: active
tags: [performance, engine, streaming, latency]
created: "2026-11-19T12:07:31"
updated: "2026-11-19T12:07:34"
---

<!-- compiled_truth -->
## What was decided

Two measured request-path optimizations are in place:

- `worker/engine.js` skips the semantic vector scan when the lexical path already has a whole-prompt alias/phrasing or a memory with full coverage. The guarded reranker would defer to that accepted memory anyway. `debugCandidates` keeps the full semantic union so the inspector and its tests still see every retrieval path.
- `worker/index.js` streams at 6ms per chunk instead of 18ms. The typewriter cadence remains, but a short answer no longer waits about a second for text it already has.

## Measurements

On the 1,152-pair corpus used for the before/after benchmark:

- Exact prompt with embedding, 100 runs: median **18.54ms -> 9.66ms**, p90 **22.67ms -> 11.45ms**.
- Live `/api/chat` for the same 266-character answer: total **1,191-1,263ms -> 668-710ms**. First text stayed about 23-28ms after warm-up.
- At the final check the live corpus was 1,173 pairs; eval remained 30/30 and the full suite 156/156.

The semantic scan is still used for ordinary paraphrases and misses; exact/alias/high-coverage prompts are the common fast path.

## Alternatives considered

- **Build an inverted index now** — deferred; the corpus is still small and the measured exact-match win came from not doing work the reranker cannot use.
- **Cache whole replies** — deferred; repeat-prompt rate is unknown, and a cache keyed by persona and embedding adds invalidation work without evidence.
- **Only lower stream pacing** — rejected as cosmetic; the engine scan was a real request-time cost.
- **Remove semantics entirely** — rejected; the semantic path is still needed for paraphrases and refusals.

## Consequences

- Exact and alias prompts get faster without changing their source, score, or guarded rerank behavior.
- Debug mode is intentionally slower so the memory inspector remains complete.
- The next scale step remains an inverted index or a private retrieval service if the corpus grows past the Worker bundle, per [[corpus-scale-plan]].

See [[model-candidate-union-reranker]] and [[local-first-answer-path]].


## Timeline

- time: 2026-11-19T12:07:31
  kind: decision
  summary: "Created this page: Skip unnecessary vector work and pace streams faster"
  source: "conversation: make Kiln faster"
  affects: [answer-path-performance]

- time: 2026-11-19T12:07:33
  kind: decision
  summary: "Exact lexical matches skip the semantic vector scan, and stream pacing drops from 18ms to 6ms per chunk."
  source: brain update-truth
  affects: [answer-path-performance]

- time: 2026-11-19T12:07:34
  kind: evidence
  summary: "Measured exact-match retrieval at 9.66ms median (was 18.54ms) and live chat at 668-710ms (was 1191-1263ms); eval 30/30, full suite 156/156."
  source: "benchmark scripts, curl /api/chat, npm run eval, node --test --test-concurrency=1 tests"
  affects: [model-candidate-union-reranker, local-first-answer-path]
