---
id: grounded-30-probe
title: "Grounded-30 probe: Qwen3-0.6B is the fallback candidate"
category: decision
status: active
tags: [models, grounding, evaluation]
created: "2026-11-22T10:37:07"
updated: "2026-11-22T10:37:09"
---

<!-- compiled_truth -->
## Decision

Carry **Qwen3-0.6B Q4_K_M** into the full hybrid gate as the only small-model candidate. Do **not** carry Qwen2.5-0.5B-Instruct forward. Neither result authorizes production: the 30-case probe is a directional development check, not the 240-case paired gate.

## Probe design

30 synthetic, grounded cases under `probe/grounded-30/`: 20 answerable (extraction, numeric, multi-hop, code, synthesis, policy update) and 10 insufficient/ambiguous/conflicting. The model is given gold evidence, so this measures grounded answering and abstention, not retrieval recall. Both models used Q4_K_M, a 4K context, six CPU threads, temperature 0, and a 120-token cap.

## Results

| Model | Overall | Answerable | Insufficient | False refusals | p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| Qwen2.5-0.5B | 16/30 (53.3%) | 9/20 | 7/10 | 2/20 | 864 ms | 1,601 ms |
| Qwen3-0.6B | 24/30 (80.0%) | 17/20 | 7/10 | 0/20 | 1,160 ms | 2,060 ms |

Qwen3 led on code (6/7 vs 2/7), extraction (5/5 vs 4/5), and negation-sensitive questions, and made no false refusals. Both scored 7/10 on the insufficient slice.

## Failure profile

Both models failed the same three insufficient cases: a requested Python implementation that was not in evidence (G24), conflicting retention policies (G25), and an ambiguous Atlas product (G26). Qwen3 also made a 90-minute arithmetic error (G03), omitted the context manager in a file-loading answer (G07), and ignored a 20% discount (G11). Qwen2.5 additionally produced a negation reversal (said Azure Entra SCIM works, then quoted "only Okta"), an optional/required reversal, an invented "Plan A", and two false refusals.

Prompt-only abstention is not enough. Conflict and ambiguity detection should happen in the router or a deterministic guard before the model answer is trusted.

## Limits

- 30 cases; small differences are noise. The 8-case overall gap and code/extraction pattern are directional.
- String-based required-claim scoring; two scoring artifacts were corrected before the final run.
- Gold evidence, no retrieval, no concurrency, one local Windows CPU. Warm latency excludes startup; startup was 2.16 s and 2.58 s.
- Qwen3 emitted empty `think` tags even with `/no_think`; no reasoning text was present.
- The frozen `eval/blind-240.json` remained untouched (SHA-256 `0c6f4dcfd06c7d4143505edc054b16aa95f9956ec9771a49eeb6da5507834fc7`). The probe is not registered in `package.json`, `scripts/frozen.mjs`, `eval/`, or the Worker.

Raw evidence is in `probe/grounded-30/results/` and the human report is `probe/grounded-30/results/report.md`. See [[local-first-answer-path]], [[grounded-synthesis-and-web-fallback]], and [[retrieval-reranker-override-prototype]].


## Timeline

- time: 2026-11-22T10:37:07
  kind: decision
  summary: "Created this page: Grounded-30 probe: Qwen3-0.6B is the fallback candidate"
  source: probe/grounded-30/results/summary.json
  affects: [grounded-30-probe]

- time: 2026-11-22T10:37:09
  kind: decision
  summary: "Probe result: Qwen3-0.6B 24/30 vs Qwen2.5-0.5B 16/30; Qwen3 becomes the sole model candidate for the full gate and Qwen2.5 is dropped."
  source: "probe/grounded-30/results/summary.json, 2026-11-21"
  affects: [grounded-30-probe]
