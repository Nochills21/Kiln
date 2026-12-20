---
id: base-model-qwen3-14b
title: "Kiln base model: Qwen3-14B (Apache-2.0, pinned)"
category: decision
status: active
tags: [model, licence, strategy]
created: "2026-12-20T16:24:12"
updated: "2026-12-20T16:24:49"
---

<!-- compiled_truth -->
Kiln v0.0.1 adopts **Qwen/Qwen3-14B** at revision `40c069824f4251a91eefaf281ebe4c544efd3e18` (Apache-2.0) as its base checkpoint, instead of randomly initialised weights. The owner's 2026-12-20 decision replaced the from-scratch 6B plan, the `kiln_model/` tiny transformer and the legacy retrieval model; those were removed (`docs/archive/LEGACY_RETRIEVAL.md`).

Why Qwen3-14B: Apache-2.0 allows modification, training, commercial use and closed derivatives with notice retention only (no UI branding); strong English and Arabic; native tool calling and thinking mode; official GGUF Q4_K_M (9.0 GB, pinned SHA-256) and QLoRA/llama.cpp support. gpt-oss-20b (Apache-2.0 + usage policy) is the runner-up but Arabic is not listed and it needs ~15 GB runtime / ~42 GB BF16 to train with TRL. Llama 3.x and Gemma 3 fail the licence gate (mandatory UI attribution/naming; Gemma Terms with incorporated prohibited-use policy). Gemma 4 12B and Qwen3.8-27B are Apache-2.0 future options; Ministral 3 8B has an extra card clause and unverified runtime support.

Kiln keeps Apache-2.0 notices (`model/LICENSE`, `model/NOTICE`, `model/QWEN_MODEL_CARD.md`) and never claims it created the inherited weights, architecture or tokenizer. Weights stay outside Git (`scripts/model-manager.mjs`, immutable source + working copy). Local inference goes through llama.cpp `llama-server` on loopback (`runtime/`); no hosted fallback. Adaptation runs through `training/adapt/` (gates -> CPT -> SFT -> DPO -> checkpoints) after a measured baseline (`eval/baseline-suite.json`). No adapted Kiln weights exist yet and no GPU was available for training in v0.0.1.

Details: `docs/MODEL_SELECTION.md`, `docs/MODEL_LICENSE_AUDIT.md`, `model/manifest.json`.


## Timeline

- time: 2026-12-20T16:24:12
  kind: decision
  summary: "Created this page: Kiln base model: Qwen3-14B (Apache-2.0, pinned)"
  source: "owner decision 2026-12-20 + licence audit"
  affects: [base-model-qwen3-14b]

- time: 2026-12-20T16:24:49
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: brain update-truth
  affects: [base-model-qwen3-14b]
