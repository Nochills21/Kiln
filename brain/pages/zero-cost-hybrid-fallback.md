---
id: zero-cost-hybrid-fallback
title: "Zero-cost hybrid fallback: local CPU only"
category: decision
status: active
tags: [cost, architecture, models]
created: "2026-11-22T10:41:24"
updated: "2026-11-22T11:54:09"
---

<!-- compiled_truth -->
## Decision

The hybrid fallback has a hard **$0 incremental-cost ceiling**. It may run only as a private local CPU sidecar on hardware Kiln already owns. There is no paid GPU, rented CPU host, hosted model API, paid artifact registry, or always-on inference service.

If the existing machine cannot spare roughly 1 GB of RAM and enough CPU headroom to meet p50 ≤ 2.5 s and p95 ≤ 6 s, the correct result is **no-go**. Do not rent capacity to make the fallback fit.

## What changed

The paid serving options were removed from the design, not deferred:

- Modal L4 and other scale-to-zero GPU hosts;
- always-on L4/T4 GPU instances;
- rented CPU hosts;
- Cloudflare Workers AI or any third-party model API;
- any paid artifact registry for weights.

The selected model is Qwen3-0.6B Q4_K_M under Apache 2.0. The model file and `llama.cpp` runtime live locally. The grounded-30 probe ran entirely on the existing CPU at no incremental service cost.

## Consequences

- Cost is a hard promotion gate: **exactly $0 incremental**, not a $40/month target.
- No paid resource was created by the probe or the design work. Existing Freebuff Sites projects are unrelated and were left untouched.
- A larger model is not a funded escalation path. If Qwen3-0.6B fails quality, record no-go and keep retrieval-only.
- The design document and the probe README now state the local-only rule.

See [[grounded-30-probe]], [[local-first-answer-path]], and [[grounded-synthesis-and-web-fallback]].


## Timeline

- time: 2026-11-22T10:41:24
  kind: decision
  summary: "Created this page: Zero-cost hybrid fallback: local CPU only"
  source: "hybrid design artifact 01a1fe83-866d-7c98-937f-d64f8e03ab84; probe/grounded-30/results/report.md"
  affects: [zero-cost-hybrid-fallback]

- time: 2026-11-22T10:41:26
  kind: decision
  summary: "Hard /usr/bin/bash incremental-cost constraint: the fallback runs only on existing local CPU hardware; all paid GPU, hosted-inference, and rental paths are cancelled."
  source: "user requirement, 2026-11-22; hybrid design artifact 01a1fe83-866d-7c98-937f-d64f8e03ab84"
  affects: [zero-cost-hybrid-fallback]

- time: 2026-11-22T10:42:03
  kind: note
  summary: "Correction: the previous decision summary displayed /usr/bin/bash because the zero-dollar token was shell-expanded; the actual constraint is zero incremental dollars."
  source: "correction, 2026-11-22"
  affects: [zero-cost-hybrid-fallback]

- time: 2026-11-22T11:54:09
  kind: evidence
  summary: "Fresh paired gate failed G2: hybrid gain 0, fallback precision 0, coverage 6.06%, one unsafe answer. The Qwen3-0.6B fallback remains off; no paid or incremental service was used. See paired-hybrid-gate-240."
  source: eval/results/hybrid-gate-240.json
  affects: [paired-hybrid-gate-240]
