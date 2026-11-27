# Serving a 20,000-pair corpus

**Status: design only. Nothing in this document is implemented.**

The goal is a 20,000-pair corpus whose answer path still runs entirely inside the
Worker: no teacher, no model API, no network dependency beyond reading our own
storage.

## The premise that changed

Two numbers in the earlier plan are out of date.

1. **The compressed upload limit no longer exists.** On 2026-09-04 Cloudflare
   removed the 3 MiB free / 10 MiB paid compressed caps. The only bundle limit is
   **64 MiB uncompressed**, on both plans. `npm run build` currently reports
   `7,877 KiB` uncompressed (4,601 KiB gzip) at 3,712 pairs, so there is roughly
   eight times more headroom than the old ceiling suggested.
2. **The gzip figure is now informational.** `Total Upload` is the number that
   counts.

So the bundle size is not what forces the index out. Two other limits do:

| Limit | Value | Why 20,000 pairs breaks it |
|---|---|---|
| Memory per isolate | 128 MB | `memory-vectors.js` decodes to roughly 92 MB of `Float32Array`s at 20,000 pairs, before docs, caches, or request state |
| Worker startup | 1 second | Every cold isolate would parse 31 MB of base64 vectors and allocate 92 MB before answering anything |

That is the real problem statement: **the vector index must stop being decoded
per isolate**, and the document text should only be loaded for the handful of
pairs a question actually touches.

## Measured baseline

At 3,712 pairs, from `model/weights.js` and `model/memory-vectors.js`:

| Artifact | Size | Content |
|---|---|---|
| `weights.js` | 1,629 KB | prompts 193 KB, answers 541 KB, prompt tokens 245 KB, teacher/model 191 KB, teacher phrasings 242 KB, aliases 69 KB, memory cards 2.6 KB |
| `memory-vectors.js` | 5,845 KB | 3,712 memories, 11,196 vectors (3 per memory), 384d, 1,612 B per memory |
| Worker upload | 7,877 KiB raw / 4,601 KiB gzip | code, both model files, studio preview assets |

Projected linearly to 20,000 pairs:

| Artifact | At 20,000 | Notes |
|---|---|---|
| Document text, tokens, provenance | ~7.8 MB | answers 2.74 MB, tokens 1.32 MB, prompts 1.04 MB, provenance 1.03 MB, phrasings 1.30 MB, aliases 0.37 MB |
| Vectors, base64 in the bundle | ~31 MB | 20,000 × 3 × 384 int8 |
| Vectors, decoded | **~92 MB** | 20,000 × 3 × 384 × 4 bytes of `Float32Array` |

The upload would still fit in 64 MiB. The isolate would not: 92 MB of vectors
plus the JS heap, the document index, and the LRU caches is at or past 128 MB,
and the decode alone is far more than the 1-second startup budget.

## What a routing index costs

A full inverted index is small enough to stay in the bundle. Measured on the
current corpus and scaled to 20,000 pairs:

| Index | Unique keys now | Postings now | Encoded now | At 20,000 |
|---|---|---|---|---|
| Token postings | 2,552 | 32,266 (8.7/doc) | 41 KB | **~218 KB** |
| Bigram postings | 13,162 | 28,554 (7.7/doc) | 58 KB | **~307 KB** |
| Both, delta-varint base64 | | | 100 KB | **~0.51 MB** |

Scoring a question becomes a postings walk instead of a scan over every
document: for each content token in the query, read its posting list, accumulate
the weighted overlap per doc id. That is cheaper than today's 20,000-document
scan and does not grow with corpus size in the same way.

## Architecture

```mermaid
graph TD
  Q[Question] --> B[Worker bundle]
  B --> R[Routing index: token + bigram postings, doc norms]
  R --> S[Shortlist of ~40 doc ids]
  S --> F[R2 shard fetch: 1-3 objects]
  F --> C[Score, coverage, phrase, alias, cards]
  C --> A[Answer]
  Q --> E[Client-side query embedding]
  E --> K[R2 vector clusters: top 3]
  K --> A
  M[Manifest current.json] --> B
```

Three tiers:

- **Tier 0 — bundle, always resident.** Routing index, per-doc norms, exact
  prompt keys, aliases, memory cards, cluster centroids, and the doc-to-shard
  map. Target under 2 MB.
- **Tier 1 — R2, fetched per query.** Document shards: prompt, answer, token
  set, teacher, model. Only shards covering the shortlist are read.
- **Tier 2 — R2, fetched only on a lexical miss.** Vector clusters, addressed by
  the centroids in Tier 0.

The client already computes the query embedding locally and sends it in the
request body; `worker/embedding.js` only normalises it and takes dot products.
Nothing about this design adds a model to the request path.

## Bundle contents at 20,000

| Item | Size | Note |
|---|---|---|
| Routing index (tokens + bigrams) | 0.51 MB | delta-varint, base64 |
| Per-doc norms, teacher, model, shard id | ~0.9 MB | fixed-width records |
| Exact prompt keys | ~0.16 MB | 64-bit hash per doc |
| Aliases | 0.37 MB | unchanged format |
| Cluster centroids (256 × 384 int8) + assignments | ~0.2 MB | one byte per doc |
| Code, personality, templates, apps | ~0.2 MB | unchanged |
| Static assets | ~1.3 MB | unchanged |
| **Total** | **~3.6 MB** | startup measured, not just parsed |

## R2 layout

```
kiln-index/current.json                 pointer: { version, created, counts, shardSize }
kiln-index/v7/manifest.json             sizes, checksums, cluster map
kiln-index/v7/routing.bin               optional mirror of the bundle index
kiln-index/v7/docs/0000.json            docs 0-511: p, a, tokens, t, m
kiln-index/v7/docs/0001.json            ...
kiln-index/v7/vectors/c000.bin          384d int8, ~78 memories per cluster
kiln-index/v7/vectors/c001.bin
```

- **Versioned prefixes.** Shard keys never change in place. A new corpus is
  published as `v8/…` and `current.json` is flipped once. Isolates that cached
  the old manifest keep reading `v7/…` until their TTL expires, so a deploy never
  produces a half-old, half-new index.
- **Shard size 512 docs.** At 20,000 that is 41 shards, each about 72 KB of
  answers plus ~50 KB of tokens and provenance.
- **Cluster count 256.** ~78 memories and ~126 KB per cluster. A miss fetches the
  top 3 by centroid similarity: roughly 375 KB and ~1,200 dot products over 3
  variants each.
- **Rollback** is flipping the pointer back to `v7`; the last two versions are
  retained.

## Query path

1. Read the manifest from the isolate cache, else one R2 GET (`current.json`,
   cached 60 s).
2. Tokenise and normalise the question exactly as `engine.js` does today.
3. Walk the routing index to build per-doc overlap, coverage, and phrase flags.
   Apply the existing `MEMORY_COVERAGE`, `MEMORY_SUFFICIENT`, bigram, alias, and
   card rules without changing their thresholds.
4. Take the top ~40 candidates, map them to shard ids, and fetch the distinct
   shards (usually 1-3, worst case 40 but capped at 8 with a hard limit) in
   parallel.
5. Score the shortlist with the fetched text, run synthesis, return the reply.

**Latency budget**

| Step | Cold isolate | Warm isolate |
|---|---|---|
| Manifest | 1 R2 GET, 20-40 ms | 0 |
| Routing walk | 1-3 ms | 1-3 ms |
| Shard fetch (1-3, parallel) | 25-60 ms | 0 (LRU) |
| Semantic fallback, on miss only | +25-70 ms | 0 (LRU) |
| **Added vs today** | **~50-100 ms** | **~0** |

Waiting on R2 counts as wall time, not CPU time, so the 30-second CPU budget is
untouched. The lookup itself is cheaper than today's full scan.

**Caches.** Two isolates-level LRUs: 8 MB of document shards and 2 MB of vector
clusters, keyed by `version + shard`. Both are dropped when the manifest version
changes.

## Failure and degradation

- **No manifest** (first deploy, R2 unavailable): `/api/status` reports
  `index: false` and `semantic: false`. Chat still serves behaviour replies,
  templates, apps, shared learning, and persona examples. Corpus questions
  return the existing "not trained" answer rather than a 500.
- **Shard fetch fails or times out at 150 ms**: retry once, then use any cached
  copy. If there is none, drop that candidate and answer from the rest; if no
  candidates remain, return the normal miss. A storage outage must never produce
  a 500 or a wrong answer attributed to the wrong memory.
- **Vector cluster fails**: skip the semantic path for that request. Lexical
  answers are unaffected, which is exactly today's behaviour when the client
  sends no embedding.
- **Partial publish** (shards uploaded, pointer not flipped): old version keeps
  serving. The pointer write is the only commit step.

## What stays bundled, and why

- **Aliases and memory cards.** The alias lookup is an exact phrase match that
  must run before ranking, and the cards are tiny (2.6 KB at 3,712). Round-
  tripping to R2 for either would add latency to the common path for no
  meaningful size win.
- **Centroids and assignments.** They are what make the semantic path a bounded
  read instead of a full scan.
- **Exact prompt keys.** A hash set is the cheapest way to keep the deliberate
  "the teacher wrote this exact question" behaviour without fetching anything.

## Sizing at 20,000

| Concern | Value | Limit | Headroom |
|---|---|---|---|
| Worker upload | ~11 MB with assets | 64 MiB | 5.8× |
| Isolate memory after load | ~35-45 MB | 128 MB | ~3× |
| Startup parse | ~0.3-0.5 s | 1 s | ~2× |
| R2 storage | ~40 MB | 10 GB free | large |
| R2 reads | 1-4 per cold query | 1M Class B/month free | large |

The memory estimate assumes: 0.5 MB routing index, ~1 MB doc records, 31 MB of
vectors **not** resident, an 8 MB shard LRU, and request state. Even with both
caches full it stays well below half the isolate limit.

## Migration phases

**Phase 1 — vectors leave first.** Split `memory-vectors.js` into cluster files
in R2 plus in-bundle centroids and assignments. Keep document text in the
bundle. This alone removes the 92 MB decode and the biggest startup cost, and is
enough for 20,000 pairs under the 64 MiB upload limit. Smallest possible change,
and it can ship before the rest exists.

**Phase 2 — document shards.** Replace the bundled `docs` array with the routing
index and R2 shards. This is where startup and memory stop growing with corpus
size, and where the 1-second startup limit stops being a risk.

**Phase 3 — optional ANN.** If cluster routing measurably loses recall against a
full scan on the eval sets, move Tier 2 to Vectorize and keep the same doc ids.
Verify its current limits and pricing before committing; cluster routing is the
default because it adds no service and no per-query cost.

Each phase must leave `npm run eval` at 24/24 in-domain and 6/6 out-of-domain,
and keep the local `wrangler dev` flow working with an R2 binding.

## Acceptance tests

1. **Parity.** For a 2,000-question sample, the top-1 answer from the R2 path
   matches a full in-memory build of the same corpus, except where the intentional
   shard cap changes the candidate set.
2. **Cold start.** Measured isolate startup under 600 ms at 20,000 pairs, with
   the index and centroids loaded.
3. **Memory.** Peak isolate memory under 80 MB after ten mixed queries,
   including one semantic miss.
4. **Failure injection.** Missing manifest, 404 shard, and a 500 ms R2 stall each
   produce a clean degraded answer, never a 500.
5. **Publish safety.** Uploading `v8` without flipping the pointer changes
   nothing; flipping it switches every new manifest read; flipping back restores
   `v7` exactly.
6. **Existing gate.** Chat, persona, shared learning, `/api/knowledge`,
   `/api/memories`, and the sync/streaming shape all behave as today.

## Alternatives considered

| Option | Why not |
|---|---|
| Split the corpus into many JS modules in the bundle | Every module still loads into the isolate; it moves the limit but does not fix memory or startup |
| Keep vectors but store them as int8 and decode lazily per doc | A semantic miss still needs every memory's vector to find the winner; 31 MB per request is not viable |
| Put documents in D1 | Row reads are slower than an object GET, and D1's row size limit adds a failure mode for long answers; R2 is the right shape for blobs. D1 stays plausible for the manifest pointer |
| Drop the semantic path entirely | It is the calibrated fallback for paraphrases the lexical index misses, and the holdout depends on it; keep it, but make it a bounded read |
| Vectorize for everything | Adds a second index to keep in sync and a per-query external call; better as a measured Phase 3 than as the default |

## Open questions

- Whether 256 clusters is right for 20,000 memories, or whether recall needs
  512 with smaller payloads. This needs measurement on the eval and holdout
  sets, not a guess.
- Whether the routing index should be built from prompt tokens only or also
  from answer tokens. Prompt-only matches today's scoring; answer tokens would
  widen recall but change document frequencies.
- Whether `/api/memories` (owner inspector) should read all shards on demand or
  keep a separate compact listing. It is owner-only and rarely called, so
  on-demand is acceptable, but it needs a cap.
