---
id: kiln-model-stack
title: "Kiln model stack: first-party adaptive-depth MoE transformer in kiln_model/"
category: decision
status: active
tags: [model, architecture, local-first]
created: "2026-12-18T17:48:59"
updated: "2026-12-18T18:15:47"
status: archived
updated: "2026-12-20T16:24:50"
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
- **Runtime bridge (2026-12-18, later):** `KILN_LOCAL_MODEL=1` (also `true`/`yes`/`on`; off by default) makes `/api/chat` answer normal question turns with `kiln_model` through `worker/local-model.js` → `python -X utf8 -m kiln_model.bridge` (stdin JSON, argument array, `shell: false`, timeout 45 s, prompt 2000 chars, 48 tokens default / 128 cap). 100% local, no network. Any failure returns the Kiln-1 retrieval reply with structured `meta.localModel: { enabled: true, used: false, reason, fallback: "kiln-1-retrieval" }`; reasons include `python_missing`, `torch_missing`, `checkpoint_missing`, `platform_unsupported`, `timeout`. A hosted Worker cannot spawn processes and reports `platform_unsupported`.

## Evidence (2026-12-18)

- Eval (1500-step tiny): loss 2.6055, perplexity 13.54, token accuracy 0.3965.
- Adaptive depth: 3.619/4 layers (90.5%), ppl 13.54 vs 13.77 off, generation p50 285.2 ms vs 313.6 ms (−9.1%).
- Quantisation: int8 3.30× smaller (no quality loss), int4 4.85× smaller (+1.9% ppl).
- Residency: budget 0.69 MB, peak 0.6897 MB, 120 evictions.
- Tests after runtime integration: 56 model tests pass (51 + 5 bridge); Node suite 612/612 pass (603 + 9 local-model); `npm run model:eval` passed true; Worker dry-run build passes.
- Real runtime generation (`KILN_LOCAL_MODEL=1`, loopback `/api/chat`): status 200, `via: local-model`, 862,180 params, 48 tokens, mean layers 3.542, latency 14.56 s (cold Python/PyTorch start), text `How do I ask for a meeting to a service jobs? Use a client-side, a serpology`.
- gitleaks clean for new files; npm audit 0; all `torch.load` use `weights_only=True`.

## Limits

Tiny model output is fragment-level, not fluent. Local model is opt-in and Node-only: not the default answer path, and unavailable on a hosted Cloudflare Worker (`platform_unsupported`). Per-request cold start is ~14 s on the dev machine. Dependency scanners (`osv-scanner`, `semgrep`, `pip-audit`) were not installed. `Kiln_Production_Master_Plan.md` was never found in the repo.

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

- time: 2026-12-18T18:15:46
  kind: decision
  summary: "Runtime integration: opt-in KILN_LOCAL_MODEL bridge reaches kiln_model from the Node runtime with structured Kiln-1 fallback"
  source: runtime integration 2026-12-18
  affects: [kiln-model-stack]

- time: 2026-12-18T18:15:47
  kind: note
  summary: "Runtime integration: KILN_LOCAL_MODEL=1 opt-in bridge calls kiln_model.bridge from the Node runtime; structured fallback to Kiln-1 retrieval with reasons; tests 612 Node / 56 model."
  source: runtime integration 2026-12-18
  affects: [kiln-model-stack]

- time: 2026-12-20T16:24:50
  kind: reversal
  summary: "kiln_model/ tiny transformer and its bridge retired; replaced by adopted Qwen3-14B base and runtime/ llama.cpp path (see base-model-qwen3-14b)"
  source: brain archive-page
  affects: [kiln-model-stack]
