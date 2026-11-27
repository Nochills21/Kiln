---
id: worker-performance-budgets
title: Worker cold-start and query latency budgets
category: decision
status: active
tags: [performance, worker, latency, budgets]
created: "2026-11-24T11:20:39"
updated: "2026-11-25T15:40:53"
---

<!-- compiled_truth -->
# Worker performance budgets

Measured 2026-11-24 on the current 20,120-pair `model/` snapshot with
`scripts/perf-budget.mjs`. All three budgets pass. Result artifact:
`eval/results/perf-20120-int8-index-2026-11-24.json`.

## Budgets

| Metric | Budget | Measured | Result |
|---|---:|---:|---|
| Cold start to first answer | 1,000 ms | 597 ms p50 | **pass** |
| Query total (SSE pacing included) | 1,500 ms p95 | 1,030 ms p95 | **pass** |
| Query compute (handler) | 400 ms p95 | 162 ms p95 | **pass** |

Worker module evaluation is 40 ms p50 / 47 ms p95.

## First-answer path

`weights.json` parse is 182 ms (43%), lexical engine build 234 ms (55%), and
templates 11 ms (3%). The semantic index is deferred; its fetch, parse, decode
and engine rebuild takes 950 ms after the first answer.

A lexical miss still waits for the semantic index when the request carries an
embedding. In the deployed Worker the post-answer warm is scheduled with
`ctx.waitUntil`; a local perf caller with no execution context leaves it lazy.

## Query latency

Compute p95 fell from 845 ms to 162 ms through structural changes, not
threshold tuning: centered memory vectors are quantised to int8 and packed into
one contiguous `Int8Array` scanned by one tight loop, and a question's content
terms, synonyms and IDF weights are prepared once per (vocabulary, idf) pair
instead of rebuilt for all 20,120 memories per query. Both semantic paths in
one reply share a single scan. Retrieval behavior is unchanged; the int8 rows
agree with the float rows at cosine 0.999971 and `npm test` passes 398/398.

## Isolate memory in workerd (measured)

Measured 2026-11-25 against a single `wrangler dev` isolate over the V8
inspector (`HeapProfiler.takeHeapSnapshot`, which also runs a full GC; workerd
does not implement `HeapProfiler.collectGarbage`). Harness: `.kiln/run-sequence.sh`,
`.kiln/cdp-heap.mjs`, `.kiln/poll-usage.mjs`.

| Stage | Live footprint |
|---|---:|
| Module evaluated, no model loaded | 1.6 MiB |
| After a lexical answer (weights + engine) | 24.1 MiB |
| After a semantic query, steady | 40.5 MiB (23.9 heap + 16.6 backing) |
| Peak while decoding the 20,120-pair index | 107 MiB |

The int8 index is one 16.1 MiB `JSArrayBufferData`; `centerAndQuantise` rewrites
in place, so no second buffer exists. The peak is the fetched asset text
(~22 MiB), the int8 buffer, and parse garbage V8 has not collected yet.

Against the 128 MB isolate limit: ~21 MiB headroom at the decode peak (84% used)
and 87 MiB steady. The Node harness under-reports the peak (93 MiB) because it
samples `heapUsed + arrayBuffers` around explicit `gc()` calls; the workerd
number is the one that governs the limit.

Consequence: the 200k projection in [[retrieval-ceiling-and-200k-plan]] cannot
be reached by growing the in-isolate index — the 20k decode transient already
consumes most of the headroom.

See [[worker-bundle-size-budget]], [[answer-path-performance]] and
[[corpus-scale-plan]]. Re-run `npm run perf` after any change to the vector
format, corpus size, or engine index, and re-run the workerd sequence after any
change to what is held in the isolate.


## Timeline

- time: 2026-11-24T11:20:39
  kind: decision
  summary: "Created this page: Worker cold-start and query latency budgets"
  source: "scripts/perf-budget.mjs, eval/results/perf-9086-2026-11-24.json"
  affects: [worker-performance-budgets]

- time: 2026-11-24T11:20:40
  kind: decision
  summary: "Set 1 s cold-start and 1.5 s p95 query budgets; current cold start is 2.42 s, dominated by vector decode."
  source: node scripts/perf-budget.mjs --samples 240 --cold-runs 5
  affects: [worker-performance-budgets]

- time: 2026-11-24T11:21:01
  kind: evidence
  summary: "Measured 2026-11-24: cold start 2,421 ms p50 / 2,579 ms p95; query total 681/1,172 ms, compute 213/297 ms. Vector decode 1,310 ms (56%) is the largest startup contributor; 20,120 backup phases sum to 3,785 ms."
  source: eval/results/perf-9086-2026-11-24.json
  affects: [worker-performance-budgets]

- time: 2026-11-24T11:37:20
  kind: decision
  summary: "Model payloads are lazy assets now: module evaluation is 46 ms, cold start to first answer 1,949 ms (over the 1 s budget), query p95 1,159 ms."
  source: eval/results/perf-9086-assets-2026-11-24.json
  affects: [worker-performance-budgets]

- time: 2026-11-24T13:59:10
  kind: decision
  summary: "Cold start now passes: 938 ms p50 on 20,120 pairs after a lexical-first load and deferred semantic decode; query p95 remains over budget."
  source: eval/results/perf-20120-deferred-semantic-2026-11-24.json
  affects: [worker-performance-budgets]

- time: 2026-11-24T14:00:24
  kind: evidence
  summary: "npm run perf on 20,120 pairs: cold first answer 938 ms p50 (module 52.9 ms + first query 885.1 ms), PASS against 1,000 ms. First-answer contributors: lexical engine 331.4 ms, weights parse 258.7 ms, templates 12.9 ms; deferred semantic load 2,891.1 ms after the answer. Query total p95 1,718.6 ms and compute p95 844.9 ms remain over budget. npm test 393/393 pass."
  source: eval/results/perf-20120-deferred-semantic-2026-11-24.json
  affects: [worker-performance-budgets, answer-path-performance]

- time: 2026-11-24T14:05:16
  kind: evidence
  summary: "Wrangler dev smoke on the 20,120-pair snapshot: assets regenerated from the byte-identical snapshot-20120 backup (weights 7,629.5 KiB, vectors 22,986.5 KiB). Initial /api/status semantic:false; an /api/chat with embedding answered lexically and then /api/status flipped semantic:true with pairs 20120, so the deferred 23 MB vector load and semantic engine rebuild completed. A fresh-isolate unknown query with embedding completed HTTP 200 in 7.43 s total / 6.55 s first byte, mode unknown, done:true; status then semantic:true. No timeout."
  source: "npm run model:assets, npx wrangler dev --ip 127.0.0.1 --port 8787/8788/8789, /tmp/wrangler-dev*.log"
  affects: [worker-performance-budgets]

- time: 2026-11-24T16:51:38
  kind: decision
  summary: All three budgets pass after packing the semantic index and preparing query weights once
  source: eval/results/perf-20120-packed-semantic-index-2026-11-24.json
  affects: [worker-performance-budgets]

- time: 2026-11-24T16:51:49
  kind: reversal
  summary: "Query budgets now pass: compute p95 845 -> 177 ms, total p95 1,719 -> 1,071 ms after packed-vector scanning and per-query weight preparation; cold start also improved to 695 ms."
  source: eval/results/perf-20120-packed-semantic-index-2026-11-24.json
  affects: [worker-performance-budgets]

- time: 2026-11-25T15:40:53
  kind: decision
  summary: "Record workerd-measured isolate memory: 40.5 MiB steady, 107 MiB decode peak, ~21 MiB headroom"
  source: "wrangler dev + CDP heap snapshots, 2026-11-25"
  affects: [worker-performance-budgets]
