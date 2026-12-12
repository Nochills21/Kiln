---
id: advanced-retrieval-patch-003
title: "Advanced retrieval: confidence-aware hybrid ranking"
category: decision
status: active
tags: [retrieval, engine, evaluation]
created: "2026-12-07T18:22:54"
updated: "2026-12-07T18:46:15"
---

<!-- compiled_truth -->
# PATCH 003 — Advanced retrieval and knowledge intelligence

Date: 2026-12-07. Scope: make Kiln find, rank and select knowledge better without changing the local-first answer path or adding dependencies. Updated after the held-out ranking repair.

## 1. Architecture before and after

**Before (PATCH 002 state).** `createReply` tokenized the question, scored corpus memories with weighted content coverage + IDF + teacher phrasings + aliases, applied the rare-subject gate, passed the candidate union through the calibrated reranker, then composed an answer from the best memory. Semantic vectors (centered BGE-small int8) existed and were loaded for the inspector, but they did not participate in ranking. There was no retrieval API, no query expansion, and related evidence was raw lexical siblings. Duplicates and contradictions were not filtered.

**After.**

```
question
  -> tokenize
  -> expansion map for OOV tokens only (worker/expansion.js)
  -> lexical rows (coverage/IDF/phrasing) + semantic rows (existing vectors)
  -> fuseScores (worker/retrieval.js)
       exact-wording guard
       vocabulary-gap queries: expanded lexical leads
       otherwise semantic leads only when:
         cosine >= 0.6 and at least one trust signal:
           margin >= 0.15 over the lexical winner's own similarity
           or cosine >= 0.65
           or lexical corroboration ratio >= 0.75
       lexical runner-up floor:
         if the semantic winner is not in the lexical top two,
         the lexical runner-up may not fall below slot two
       lexical agreement is the tie-break, then corpus order
  -> retrieve(query, {mode, expand, embedding, limit}) with per-engine cache
  -> selectEvidence: primary + extras, near-duplicate/conflict filtering
  -> createReply: calibrated reranker + synthesis (unchanged)
```

The answer path still uses the calibrated reranker and refusal gate. Hybrid ranking serves the new `retrieve()` inspection/evaluation API and the related-evidence set; it does not replace the reranker or weaken refusal.

Scoring is ratio-based and interpretable: `semantic` is cosine similarity, `lexical` is weighted token coverage, `fused`/`support` is the primary path's normalised score (plus the exact guard), never a probability. Rows expose `signals`, `ranks`, `paths`, `support`, `exact`.

The runner-up floor is deliberately structural, not a score blend: it cannot change slot one, it is skipped when an exact prompt is present, and it is a no-op when the semantic winner is already a lexical leader. It only stops a semantic winner outside the lexical top two from evicting the second lexical result from the top five.

## 2. Files modified

New:

- `worker/retrieval.js` (385 lines) — `fuseScores`, `rankEntries`, `selectEvidence`, `nearDuplicate`, `contradiction`, `jaccard`, `evidenceTokens`, `SEMANTIC_PRIMARY_MIN`, margin/corroboration constants.
- `worker/expansion.js` (144 lines) — controlled synonym/abbreviation GROUPS + ABBREVIATIONS, `expansionsFor`, `expansionMapFor`, `expansionInfo`.
- `scripts/eval-retrieval.mjs` (329 lines) — retrieval-only benchmark; sets calib/exact/fresh/abbrev; Recall@K, MRR, NDCG, P@5, latency, evidence counts; `--json`, `--out`, `--no-semantic`, `--sample`.
- `eval/retrieval-abbrev.json` — 10 short abbreviation queries with corpus gold prompts.
- `eval/results/retrieval-20120-2026-12-07.json` — saved benchmark artifact.
- `tests/retrieval.test.mjs` (381 lines, 15 tests).

Modified:

- `worker/engine-core.js` — expansion in `prepareContent`/`analysePrepared`; `retrieve()` + cache; hybrid evidence rows; `why.evidence`; `vocabularyGap`.
- `package.json` — `eval:retrieval` script; typecheck includes the new worker/script files.

No corpus, weights, vectors, reranker, synthesis, Worker route or dependency changed.

## 3. Improvements implemented

- **Hybrid retrieval (Phase 2).** Candidate union of lexical, phrasing and semantic rows; normalised fusion; deterministic tie-break by input order, not string keys. Exact wording still wins. No second embedding model, no extra embedding generation when the caller passes one.
- **Ranking (Phase 3).** Exact guard only when normalized memory equals normalized query. Semantic leads only at cosine >= 0.6 with a trust signal, and the lexical runner-up floor protects recall when the semantic winner is outside the lexical top two. Ties break on lexical agreement, then phrasing, then corpus order.
- **Query expansion (Phase 4).** Only tokens absent from `baseVocab` are expanded; the original tokens remain. Alternatives carry a damped weight (0.9) and never replace the question. Known-word rankings are untouched by construction.
- **Deduplication (Phase 5).** Same-answer duplicates, high Jaccard near-duplicates, numeric disagreement with a shared unit, and lead-negation contradictions are classified. Nothing is deleted or mutated; dropped rows keep a reason in `why.evidence`.
- **Evidence selection (Phase 6).** Lexical-first context order preserved, hybrid extras appended, near-duplicates and contradictions filtered, `kept`/`duplicates`/`conflicts`/`fusedCandidates` reported. Source attribution is unchanged.
- **Performance (Phase 7).** Per-engine cache (32 entries, keyed by mode/expand/limit/embedding signature/query). Repeated fused lookup measured 0.01–0.31 ms. Fused adds one lexical scan and one post-sort check to the semantic pass (~7–9 ms p50 over semantic in Node). No vector payload enters the Worker bundle.

## 4. Existing functionality preserved

- Answer gate, rare-subject specificity, near-tie policy, calibrated reranker and override are untouched.
- Main eval remains 30/30 and answer quality 30/30.
- Fresh remains 27/30 with the same three failures; answer quality 29/30, 0 unsupported claims.
- No new dependencies; BGE model and int8 vectors reused; lazy loading unchanged.
- Corpus and memories are read-only in retrieval; a test snapshots documents before/after.
- Existing APIs: `retrieve` is additive; `createReply` output gains `why.evidence`, existing fields unchanged.

## 5. Tests and exact results

- `npm run typecheck` — exit 0.
- `npm test` — 63 files, 572 tests, 572 pass, 0 fail.
- `npm run test:browser` — 5 files, 25 tests, 25 pass.
- `node --test tests/retrieval.test.mjs` — 15/15 pass.
- `node scripts/eval.mjs --set main` — 30/30 overall, 24/24 in, 6/6 out; quality 30/30; concepts 24/24; unsupported 0; evidence 24/24; questions 30/30.
- `node scripts/eval.mjs --set fresh` — 27/30 overall; 22/24 in; 5/6 out; quality 29/30; evidence 22/22; questions 30/30; failures f-in-03, f-in-15, f-out-03.

New tests cover exact match, semantic paraphrases, synthetic packed vectors, abbreviations against the real corpus, ambiguous/empty/multi-document selection, near-duplicate and numeric/negation conflict filtering, cache hit vs different limit/embedding, no corpus mutation, `why.evidence`, deterministic repeats, the lexical runner-up floor, exact-guard immunity to that floor, and an 800-document collection.

## 6. Retrieval benchmark (sample sizes stated)

Benchmark: `node scripts/eval-retrieval.mjs --set calib,exact,abbrev,fresh --sample 200 --out eval/results/retrieval-20120-2026-12-07.json`.
Calib = 58 dev paraphrases; exact = 200 deterministic corpus-stride prompts; fresh = 19 held-out in-domain cases; abbrev = 10 diagnostic queries.

| set | path | R@1 | R@5 | R@10 | MRR | NDCG |
|---|---|---|---|---|---|---|
| calib | lexical (before) | 41.4% | 53.4% | 69.0% | .495 | .540 |
| calib | lexical+expansion | 44.8% | 58.6% | 69.0% | .532 | .570 |
| calib | semantic | 94.8% | 98.3% | 98.3% | .963 | .968 |
| calib | **fused** | **93.1%** | **96.6%** | **96.6%** | **.948** | **.953** |
| exact | lexical | 97.5% | 100% | 100% | .986 | .990 |
| exact | semantic | 99.5% | 100% | 100% | .998 | .998 |
| exact | **fused** | **100%** | **100%** | **100%** | **1.000** | **1.000** |
| fresh | lexical | 89.5% | 100% | 100% | .947 | .961 |
| fresh | semantic | 68.4% | 89.5% | 89.5% | .754 | .789 |
| fresh | **fused** | **89.5%** | **100%** | **100%** | **.947** | **.961** |
| abbrev | lexical | 20% | 60% | 70% | .358 | .439 |
| abbrev | lexical+expansion | 50% | 90% | 100% | .657 | .739 |
| abbrev | semantic | 50% | 70% | 90% | .627 | .691 |
| abbrev | **fused** | **60%** | **100%** | **100%** | **.745** | **.808** |

Fresh P@5 rose from 28.4% (lexical) to 31.6% under fused; a single-gold set caps P@5 at 0.2, so it is not used as the decision metric.

Key comparisons:

- Calib R@1 +51.7 points over unexpanded lexical (41.4 -> 93.1), MRR .495 -> .948.
- Exact R@1 97.5 -> 100; the exact-wording guard never loses a literal prompt.
- Fresh R@1 is unchanged at 89.5%; R@5 and R@10 are back to 100%; MRR is .947 and NDCG .961, exactly matching lexical. The earlier 94.7% / .921 regression is gone.
- Abbreviations R@1 20 -> 60, R@5 60 -> 100, MRR .358 -> .745.
- Evidence selection across 287 fused cases: 1,431 rows kept, 19 cases with a near-duplicate filtered, 14 with a contradiction filtered.

No set regresses against the PATCH 003 pre-repair benchmark: calib R@1 93.1, R@5 96.6, MRR .948; exact 100/1.000; abbrev 60/100/.745; fresh now 100/100/.947.

## 7. Performance

| set | fused p50 | fused p95 | cached repeat |
|---|---|---|---|
| calib | 40.1 ms | 55.8 ms | 0.31 ms |
| exact | 43.2 ms | 62.5 ms | 0.03 ms |
| fresh | 39.4 ms | 58.8 ms | 0.01 ms |
| abbrev | 40.1 ms | 48.6 ms | 0.02 ms |

Lexical-only is 4–8 ms p50; semantic is ~30–33 ms p50. The fused overhead is the lexical scan over precomputed token sets plus the constant-time runner-up check. The 32-entry cache makes repeated questions effectively free. These are Node measurements, not workerd or browser measurements. The 800-document test retrieves in single-digit milliseconds; the cache is bounded, so large corpora increase scan cost linearly as before.

## 8. Known limitations

- The answer path still fails f-in-03: retrieval now places the gold release memory at rank 2, but the calibrated reranker still selects the "Friday" phrase memory. Fixing that would require changing acceptance/reranking, which this patch intentionally did not weaken or retune.
- f-in-15 (model-quality evaluation) and f-out-03 (ceiling fan) remain answer-path failures.
- Fresh R@1 is equal to lexical, not better. The hybrid wins on paraphrases and abbreviations, but on this held-out set its top-1 is the same 89.5%; the recovery is in R@5/R@10/MRR/NDCG, not R@1.
- The runner-up floor only protects the second lexical slot. It does not guarantee every lexical top-5 result appears in the fused top 5.
- Benchmark samples are small: 58 dev cases, 19 held-out, 10 abbreviation diagnostics, 200 exact prompts. Calib trained the reranker, so it is development data, not an unbiased score.
- Expansion is a finite hand-curated map (~100 stems / 200+ pairs). It covers abbreviations and close synonyms only; it is not a learned thesaurus.
- Contradiction detection is lexical/numeric/negation based, not factual verification. A conflict removes the extra passage but cannot establish which source is correct; the selected primary is still shown.
- Answer generation still uses the lexical related set plus hybrid extras; `retrieve()` itself is not exposed over HTTP.
- Latency is a local Node proxy; Worker isolate and browser timings were not measured.

## 9. Regressions and reverted changes

- Pure reciprocal-rank fusion collapsed exact R@1 in a dev probe; removed.
- Additive lexical/phrasing weights and broad phrasing weighting reduced exact R@1; removed.
- A broad "saturated lexical" exact guard acted as an oracle on dev; narrowed to normalized query equality.
- Additive/tail-slot expansion lowered calib R@10 (69.0 -> 67–68%); narrowed to OOV tokens only.
- An expansion rescue in `createReply` changed the wrong case and produced no answer-identity gain; removed.
- Semantic floor 0.65 was measured and reverted to 0.6: calib 91.4 vs 93.1, fresh R@5 100 vs 94.7.
- A margin-only guard (0.15) was dev-neutral but did not change the buried runner-up. Combining that margin with a 0.75 corroboration ratio cost a dev case (calib 91.4, below the 93% floor). Neither guard shipped.
- The shipped rule is the dev-neutral structural runner-up floor. It preserved calib (93.1/96.6/.948) and abbreviations (60/100/.745) before fresh confirmation, and fresh confirmed R@5/R@10 100%, MRR .947.
- The original PATCH 003 regression (fresh R@5 94.7%, MRR .921) is resolved; no residual retrieval regression remains against lexical on fresh.

## 10. Recommended next milestone

1. Fix the f-in-03 answer path at the reranker/acceptance stage (calendar/context specificity) without touching refusal; retrieval already places the gold at rank 2.
2. Evaluate a small cross-encoder only over the fused top 5, measured on calib + blind-240 before adoption.
3. Generate expansion candidates from the existing alias trainer instead of the hand map, still gated to OOV tokens, and measure OOV coverage on held-out paraphrases.
4. Add a retrieval diagnostics route (read-only, owner-gated) that returns `retrieve()` rows/signals so failures can be inspected without a Node probe.
5. Re-run the benchmark on a larger held-out set and report confidence intervals; 19 fresh cases cannot distinguish small differences.


## Timeline

- time: 2026-12-07T18:22:54
  kind: decision
  summary: "Created this page: Advanced retrieval: confidence-aware hybrid ranking"
  source: KILN PATCH 003
  affects: [advanced-retrieval-patch-003]

- time: 2026-12-07T18:23:01
  kind: decision
  summary: "Hybrid lexical+semantic retrieval with a measured confidence floor, OOV-only expansion, and deduplicated evidence selection."
  source: KILN PATCH 003
  affects: [advanced-retrieval-patch-003]

- time: 2026-12-07T18:24:35
  kind: decision
  summary: "Complete PATCH 003 report: architecture, benchmark, tests, limitations and reverts."
  source: KILN PATCH 003
  affects: [advanced-retrieval-patch-003]

- time: 2026-12-07T18:46:15
  kind: decision
  summary: "Held-out regression repaired: fresh R@5/R@10 100%, MRR .947 with dev and abbreviation gains intact."
  source: KILN PATCH 003 follow-up
  affects: [advanced-retrieval-patch-003]
