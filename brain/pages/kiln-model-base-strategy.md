---
id: kiln-model-base-strategy
title: "Kiln model: open-weight base plus continued pretraining on a laptop iGPU"
category: decision
status: active
tags: [model, training, hardware]
created: "2026-12-17T14:28:59"
updated: "2026-12-17T20:56:17"
updated: "2026-12-20T16:24:50"
status: archived
---


<!-- compiled_truth -->
Kiln's model will start from a permissive (Apache 2.0), well-documented open-weight base and be adapted with continued pretraining and fine-tuning on Kiln's own domain data. Training from scratch is not the plan.

- Compute is local: a Ryzen AI 7 laptop (Radeon 860M integrated GPU, gfx1152, 32 GB DDR5 shared with the GPU), Windows. ROCm PyTorch and Unsloth support gfx1152; the NPU is for inference later, not training.
- Practical first target is 1-2B parameters. Rough budget at ~3 TFLOP/s sustained: 360M full continued pretraining on 100M tokens ~20 h; 1.7B LoRA on 20M tokens ~13 h. Full fine-tuning of 1.7B does not fit. The 6B target is deferred until rented or new compute exists.
- Base choice: SmolLM2 (open data and recipe; 360M to prove the pipeline, 1.7B as the primary candidate). OLMo-2-1B and Qwen3-1.7B-Base are the comparison candidates; the Phase 1 eval decides between them.
- Kiln inherits the base's architecture and tokenizer; Kiln owns the domain data, adaptation, evals, runtime and product.
- The `training/` configs still target Qwen2.5-Coder-7B on a CUDA GPU and must be retargeted.


## Timeline

- time: 2026-12-17T14:28:59
  kind: decision
  summary: "Created this page: Kiln model: open-weight base plus continued pretraining on a laptop iGPU"
  source: owner decision 2026-12-17
  affects: [kiln-model-base-strategy]

- time: 2026-12-17T14:28:59
  kind: decision
  summary: "Start from a permissive open-weight base (SmolLM2 first) and adapt it on a Ryzen AI 7 laptop; 6B is deferred"
  source: owner decision 2026-12-17
  affects: [kiln-model-base-strategy]

- time: 2026-12-17T14:56:42
  kind: decision
  summary: "Stage 1 kit: owner trains on the laptop (cloud GPU offer declined). training/kiln_cpt builds a pinned, licence-checked web-dev corpus (~3.5M tokens: React/TS/Vue docs CC-BY-4.0, Vue/Svelte MIT, WHATWG HTML CC-BY-4.0) and runs full CPT of SmolLM2-360M with 40% FineWeb-Edu replay, WSD LR, resumable checkpoints and an accept rule (domain ppl -2%, general ppl +5% max). Training stages after this: SFT for chat and building, then verified-attempt training on Kiln's own plan-build-test loop."
  source: owner 2026-12-17
  affects: [kiln-model-base-strategy]

- time: 2026-12-17T16:38:41
  kind: decision
  summary: "Training moved to free cloud notebooks (Colab now, Kaggle once the account is old enough): the laptop GPU is a Radeon 840M (half an 860M) and its first ROCm check crashed. Stage 3 learns from verified code: MBPP (google-research, Apache-2.0) translated to JavaScript with Node tests; tasks 11-510 are held-out eval, 511-974 learning. MultiPL-E is NOT usable for training (its licence adds a no-ML-training clause), so it is at most an eval set."
  source: 2026-12-17
  affects: [kiln-model-base-strategy]

- time: 2026-12-17T17:05:13
  kind: decision
  summary: "The coding agent gained --adapter local: every role runs on Kiln's own model through an OpenAI-compatible server on this computer (llama-server), loopback-only by default, no API keys. DeepSeek/Nemotron remain available as --adapter live for development comparison, not as a runtime dependency."
  source: 2026-12-17
  affects: [kiln-model-base-strategy]

- time: 2026-12-17T20:56:17
  kind: decision
  summary: "Default training target is now SmolLM2-1.7B with LoRA rank 64 (frozen 16-bit base, adapters merged at save) on Kaggle's free T4; 360M stays as the fast option. Kiln is also trained to use looked-up docs: ~28% of stage 2 rows carry 3 retrieved passages (the right one plus distractors) and cite the right one, matching the desktop app's offline BM25 lookup over 9,160 licensed passages."
  source: 2026-12-17
  affects: [kiln-model-base-strategy]

- time: 2026-12-20T16:24:50
  kind: reversal
  summary: "Owner decision 2026-12-20: adopt Qwen3-14B (Apache-2.0) as base; retire SmolLM2 plan, random-init scratch track and retrieval model"
  source: owner request 2026-12-20
  affects: [base-model-qwen3-14b]

- time: 2026-12-20T16:24:50
  kind: reversal
  summary: "Superseded by base-model-qwen3-14b: Qwen3-14B adopted 2026-12-20"
  source: brain archive-page
  affects: [kiln-model-base-strategy]
