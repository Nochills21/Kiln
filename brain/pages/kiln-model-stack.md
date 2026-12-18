---
id: kiln-model-stack
title: "Kiln model stack: first-party adaptive-depth MoE transformer in kiln_model/"
category: decision
status: active
tags: [model, architecture, local-first]
created: "2026-12-18T17:48:59"
updated: "2026-12-18T17:49:15"
---

<!-- compiled_truth -->
# Kiln model stack

Kiln's first-party local model stack lives in `kiln_model/` (Python 3.12 + PyTorch CPU). It is separate from the live Kiln-1 retrieval model in `model/`, which stays the default runtime.

## Decisions

- **Tokenizer:** own byte-level BPE (`kiln-bpe-v1`), 256 bytes + 4 specials + learned merges; 512 tokens trained on 1,500 corpus items.
- **Architecture:** own decoder-only transformer (RMSNorm, RoPE, causal attention, SwiGLU) with **adaptive-depth exit gates** and **top-k MoE specialist routing** (shared expert + routed experts, load-balance aux loss).
- **Efficiency:** per-row int8 and group-wise packed int4 weight-only quantisation; `ResidentWeightStore` LRU memory-aware residency; KV-cached generation that skips deeper-layer compute for halted tokens.
- **Training:** local CPU loop (AdamW, cosine LR, clipping, gate BCE + MoE aux losses) with `kiln-checkpoint-v1` checkpoints; deterministic for a fixed seed.
- **Evaluation bar:** `kiln_model/eval.py` runs the 60-item held-out set and requires loss ≤ 3.0, token accuracy ≥ 0.30, adaptive not worse, ≥ 1000 tokens.
- **Scale:** `tiny` (862,180 params) is the trained validation checkpoint; `kiln-6b` is a config only: 6,054,365,978 params total, 3,930,999,578 active per token. No GPU on this machine, so `small`/`kiln-6b` are not trained.

## Evidence (2026-12-18)

- Eval (1500-step tiny): loss 2.6055, perplexity 13.54, token accuracy 0.3965.
- Adaptive depth: 3.619/4 layers (90.5%), ppl 13.54 vs 13.77 off, generation p50 285.2 ms vs 313.6 ms (−9.1%).
- Quantisation: int8 3.30× smaller (no quality loss), int4 4.85× smaller (+1.9% ppl).
- Residency: budget 0.69 MB, peak 0.6897 MB, 120 evictions.
- Tests: 51 model tests pass; existing Node suite 603/603 pass.
- gitleaks clean; npm audit 0; all `torch.load` use `weights_only=True`.

## Limits

Tiny model output is fragment-level, not fluent. Not wired into the Worker/agent runtime. Dependency scanners (`osv-scanner`, `semgrep`, `pip-audit`) were not installed. `Kiln_Production_Master_Plan.md` was never found in the repo.

References: `kiln_model/README.md`, `docs/kiln-model-implementation-log.md`, `SECURITY-REVIEW.md`, `TEST-REPORT.md`, `LAUNCH-CHECKLIST.md`, `PLAN.md`.


## Timeline

- time: 2026-12-18T17:48:59
  kind: decision
  summary: "Created this page: Kiln model stack: first-party adaptive-depth MoE transformer in kiln_model/"
  source: kiln_model implementation 2026-12-18
  affects: [kiln-model-stack]

- time: 2026-12-18T17:49:15
  kind: decision
  summary: "Kiln's first-party local model stack in kiln_model/: own BPE tokenizer, adaptive-depth MoE transformer, quantisation, residency, CPU trainer, inference and benchmarks."
  source: kiln_model implementation 2026-12-18
  affects: [kiln-model-stack]
