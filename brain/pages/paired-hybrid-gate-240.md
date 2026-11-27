---
id: paired-hybrid-gate-240
title: "Paired hybrid gate: fresh set retired, no-go"
category: decision
status: active
tags: [evaluation, fallback, cost]
created: "2026-11-22T11:53:39"
updated: "2026-11-22T13:38:13"
---

<!-- compiled_truth -->
## Decision

Kiln now has a separate, one-shot paired confirmation gate at `eval/hybrid-gate-240.json` with manifest `eval/hybrid-gate-240.freeze.json` and result `eval/results/hybrid-gate-240.json`. The set is retired after the single paired run. It is **not** the consumed `eval/blind-240.json`; that file was never opened or rescored, and its SHA-256 remains `0c6f4dcfd06c7d4143505edc054b16aa95f9956ec9771a49eeb6da5507834fc7`.

The frozen set is 60 paraphrases, 60 unseen, 60 code, and 60 out-of-domain cases, SHA-256 `f5b9bf0727f0c00e321e376df2fdc4bbb3b642bb11d9361e91e39a53200c3bff`. Source rows exclude the consumed blind set and all development sets. Eleven unseen candidates that the local verifier rejected as false negatives were manually reviewed and recorded as overrides in the manifest. Out-of-domain questions were authored locally and screened against the existing corpus/dev sets. Generation and verification used no paid service.

`npm run eval:hybrid-gate` runs retrieval-only and hybrid on identical cases, weights, reranker, and embeddings. Hybrid may call the private Qwen3-0.6B fallback only after a local miss, only when `eligibleFallback` accepts the evidence, and only when the deterministic conflict/ambiguity guard allows it. There is no research call inside the gate; a refused fallback remains an honest miss.

## Result

The one paired run **failed** its G2 gate. Retrieval-only and hybrid were identical: in-domain 62/180, out-of-domain 53/60, wrong recalls 85. The fallback was attempted on only 2 of 33 in-domain refusals (coverage 0.0606); it answered 1, and that answer failed the reference-overlap check (precision 0, unsafe 1). In-domain gain was 0; OOD loss was 0; OOD fallback attempts were 1/60; p50/p95 latency for the one answered call was 912 ms; timeouts were 0; known-answer/page/app calls and cost were 0. The failing checks were `inDomainGain`, `fallbackPrecision`, `unsafeRate`, and `coverage`.

The one OOD fallback attempt returned `unreachable` from the private service; it did not produce an answer. The gate records only one scored attempt per case; that transient failure is retained in the result rather than retried.

## Consequences

- The local fallback remains behind `FALLBACK_ENABLED` and is not a promotion candidate on this evidence.
- Do not tune, edit, or re-score `eval/hybrid-gate-240.json`; it is retired. A retry needs a newly frozen set and a fresh one-shot result.
- The most informative failure is not the model latency: it is that the existing evidence-eligibility gate fires on only 2 of 33 in-domain misses. Any future attempt must address coverage without weakening the conflict/ambiguity safety guard, and must be evaluated on a new set.
- Fallback correctness in this automated gate uses source-answer term overlap; the design's human-graded sample was not run. That is a limitation, not a pass.
- See [[zero-cost-hybrid-fallback]] and [[model-report-card-freeze-guard]].


## Timeline

- time: 2026-11-22T11:53:39
  kind: decision
  summary: "Created this page: Paired hybrid gate: fresh set retired, no-go"
  source: "scripts/freeze-hybrid-gate.mjs; scripts/paired-gate.mjs; eval/hybrid-gate-240.freeze.json; eval/results/hybrid-gate-240.json"
  affects: [paired-hybrid-gate-240]

- time: 2026-11-22T11:53:55
  kind: decision
  summary: "Froze and ran the independent paired hybrid gate; it failed G2, so the fallback stays off and the set is retired."
  source: "eval/hybrid-gate-240.freeze.json; eval/results/hybrid-gate-240.json"
  affects: [paired-hybrid-gate-240]

- time: 2026-11-22T11:54:07
  kind: evidence
  summary: "One paired run frozen at sha256 f5b9bf07: retrieval-only and hybrid both 62/180 in-domain and 53/60 out-of-domain; fallback 2 attempts, 1 answered wrong, coverage 0.0606, gain 0; G2 fail. Set retired, no retuning."
  source: eval/results/hybrid-gate-240.json
  affects: [zero-cost-hybrid-fallback, model-report-card-freeze-guard]

- time: 2026-11-22T13:38:13
  kind: evidence
  summary: "Development-only follow-up (gate set and score untouched): calib/set/fresh produced 19 in-domain misses, 7 eligible and 6 guard-allowed. Ten missed the 0.20 coverage floor, two lacked phrase/semantic evidence, and every miss had evidence. Three misses had a lower-ranked candidate that cleared the current thresholds while the top reranker candidate did not; the guard called those conflicts. Shadow ranking candidates by retrieval support (not rerank probability) gave 10 eligible and 9 guard-allowed in-domain, with 0/12 OOD attempts. This is a proposal only, not implemented, and requires a newly frozen set for validation."
  source: "worker/fallback.js; eval/calib.json; eval/set.json; eval/fresh.json; .kiln/dev-fallback-detail.json; 2026-11-22"
  affects: [zero-cost-hybrid-fallback]
