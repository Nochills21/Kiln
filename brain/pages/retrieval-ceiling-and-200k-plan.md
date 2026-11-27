---
id: retrieval-ceiling-and-200k-plan
title: "Retrieval ceiling: 200k pairs cannot live in a Worker isolate"
category: decision
status: active
tags: [retrieval, scale, memory, performance, architecture]
created: "2026-11-24T17:03:28"
updated: "2026-11-25T15:47:44"
---

<!-- compiled_truth -->
# Retrieval ceiling: 200k pairs cannot live in a Worker isolate

Measured against `public/model/` (20,120 pairs, 44,012 vectors, dim 384), the
shipped int8 index, and the documented Cloudflare limits: **128 MB per isolate
including JS heap and WebAssembly, shared by concurrent requests**; 1 s
global-scope startup; 30 s CPU per request by default on Workers Paid.

## Measured footprint at 20,120 pairs (workerd, int8 index)

Taken from a single `wrangler dev` isolate over the V8 inspector
(`HeapProfiler.takeHeapSnapshot`, which forces a full GC), 2026-11-25.

| Stage | Live footprint |
|---|---:|
| Module evaluated, no model | 1.6 MiB |
| After a lexical answer (weights + engine) | 24.1 MiB |
| After a semantic query, steady | 40.5 MiB (23.9 heap + 16.6 backing) |
| Peak while decoding the index | **107 MiB (84% of the cap)** |

Steady state is 2.06 KiB/pair. The int8 index is one 16.1 MiB
`JSArrayBufferData`; the decode peak is the fetched asset text (~22 MiB), the
index, and parse garbage V8 has not collected yet — not a duplicate index.

An earlier Node V8 measurement reported 100.9 MiB steady and a 332.5 MiB decode
peak; both are superseded. Node over-reported the steady state and, because it
sampled after explicit `gc()`, under-reported the transient that actually
governs the limit.

## 200k projection (linear in pairs, same 2.19 vectors/memory)

| Layout | Steady state | vs 128 MB |
|---|---:|---:|
| lexical index only | 246 MiB | 1.9x |
| lexical + int8 vectors | 402 MiB | 3.1x |
| lexical + float32 vectors | 1,003 MiB | 7.8x |

The **lexical index alone is over the cap before a single vector is stored**,
and the 20k decode transient already uses 84% of the cap, so no amount of
vector quantization rescues an in-isolate 200k index.

## Cold start at 200k

| Work | Per-pair cost | 200k total | Budget |
|---|---:|---:|---:|
| `weights.json` parse | 2.6 µs | 0.52 s | — |
| lexical engine build | 12.2 µs | 2.44 s | — |
| lexical cold path | — | **2.96 s** | 1.0 s |
| int8 decode + centering | 36 µs/pair | **7.2 s** | 30 s CPU/request |

int8 decode is 722 ms at 20k versus 2,142 ms for float32, but centering the rows
is a mandatory per-row pass, so the saving is 3x, not 40x.

Query compute would also break: scanning 200k at current per-query rates gives
~0.23 s float32 / ~0.29 s int8 for the semantic pass alone, on top of ~0.85 s
of lexical scoring, against a 400 ms p95 budget.

## Tier 2 prototype: local D1 FTS5 (measured 2026-11-25)

Throwaway prototype in `.kiln/tier2/` (not shipped): all 20,120 corpus pairs in
a local D1 `fts5(prompt, answer, tokenize='porter unicode61')` table, a Worker
route that builds `"term" OR "term" ...` from up to 16 stemmed, stopword-free
query terms and orders by `bm25()`, and a bench that fires the frozen 240
prompts sequentially after five warmups.

| top-k | round trip p50 | p95 | D1 execute p95 | gold prompt recalled |
|---:|---:|---:|---:|---:|
| 12 | 19 ms | 31 ms | 14 ms | 69/180 (38%) |
| 50 | 17 ms | 29 ms | 13 ms | 97/180 (54%) |
| 200 | 27 ms | 78 ms | 17 ms | 129/180 (72%) |

One k=12 run showed a 551 ms outlier (p99 199 ms); repeat runs stayed at 29-31 ms
p95, so treat the tail as local GC noise rather than a stable cost.

**Latency is not the Tier 2 risk.** At 78 ms p95 for 200 candidates the overflow
lookup is 5% of the 1.5 s total budget and fits with room for the reranker.
**Recall is the risk.** 60 of the 240 blind cases are out-of-domain by
construction, so 180 is the ceiling; a naive OR+bm25 query reaches only 72% of
those even at k=200. Tier 2 must therefore feed a wide candidate set into the
existing union and reranker (or add alias/synonym expansion) instead of
expecting a top-12 FTS hit to answer.

Caveats: local miniflare D1 with no network round trip, and the query builder is
deliberately naive — no IDF, aliases, synonyms or phrase handling. Production D1
adds RTT; the recall figure is a floor for a properly tuned Tier 2 query.

## Why sharding does not fix it

- Hash shards of 10k: an exact top-k still scores every shard. Twenty shards
  means either 20 sequential fetches (~1.5-3.5 s) or four waves at the
  6-concurrent-connection limit, plus ~160 MB transferred per query. Fails the
  1.5 s p95 total budget and the 400 ms compute budget.
- IVF/centroid routing changes this: 4,096 centroids x 384 int8 is ~1.5 MB,
  and probing 16 lists scores ~1,760 vectors instead of 437,000 — but the lists
  must live outside the isolate, which means the lexical path has to move out
  too.

## Recommendation

**Do not build a 200k in-isolate index. Use two tiers.**

1. **Tier 1, in-Worker, capped at ~20k memories.** At 40.5 MiB steady and
   107 MiB peak it already spends most of the headroom at 20k, so this is the
   ceiling for the exact, zero-network path.
2. **Tier 2, the 200k lake, outside the isolate**: D1 FTS5 for lexical recall
   (measured above: p95 78 ms for 200 candidates) plus IVF candidate lists in
   R2, or Cloudflare Vectorize (20M vectors, 1536 dims, 168M stored dimensions
   for 200k x 2.19 x 384, cents per month after the free tier). Fetch a wide
   top-k and feed the existing candidate union and reranker.
3. **Steer the fine-tuned fallback to synthesis, not storage.** A 0.6B-class
   sidecar does not "hold" 200k memories better than an index; it costs GPU
   time and loses provenance. Use it for answers retrieval cannot ground.

**Decision boundary:** the remaining Tier 2 question is recall, not latency. If
a tuned FTS5 + vector overflow cannot surface the right memory for the
out-of-isolate tail, promote the fine-tuned fallback to primary.

## Prerequisite work, in order

1. ~~Store vectors as int8 and decode straight into the packed buffer.~~ Done
   2026-11-25: 16.1 MiB index, 40.5 MiB steady, 107 MiB peak in workerd.
2. Add the Tier 2 schema (D1 FTS5 + list objects) and a build script.
3. ~~Measure Tier 2 p95 on the frozen 240 prompts.~~ Done 2026-11-25; latency
   fits, recall does not yet. Next: measure recall with alias/synonym expansion
   and with the reranker over 200 candidates before importing 180k pairs.


## Timeline

- time: 2026-11-24T17:03:28
  kind: decision
  summary: "Created this page: Retrieval ceiling: 200k pairs cannot live in a Worker isolate"
  source: "measured 2026-11-24 on public/model assets; CF Workers limits docs"
  affects: [retrieval-ceiling-and-200k-plan]

- time: 2026-11-24T17:03:30
  kind: decision
  summary: "Measured isolate footprint and cold-start cost; 200k needs a two-tier index with D1 FTS5 + IVF overflow, not an in-Worker scan"
  source: measure-scale/measure-steady/bench-quant runs 2026-11-24
  affects: [retrieval-ceiling-and-200k-plan]

- time: 2026-11-25T15:41:17
  kind: evidence
  summary: "workerd isolate at 20k pairs: 40.5 MiB steady, 107 MiB peak during semantic decode (84% of the 128 MB limit); the decode transient, not the steady index, is what rules out 200k in-isolate"
  source: "wrangler dev + CDP heap snapshots, 2026-11-25"
  affects: [retrieval-ceiling-and-200k-plan]

- time: 2026-11-25T15:47:44
  kind: decision
  summary: "Correct footprints to workerd int8 and record the Tier 2 FTS5 prototype: retrieval p95 31-78 ms at k=12-200, gold recall 38-72%, so latency is not the Tier 2 risk"
  source: "workerd heap snapshots + local D1 FTS5 prototype, 2026-11-25"
  affects: [retrieval-ceiling-and-200k-plan]
