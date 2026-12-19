---
id: kiln-model-base-strategy
title: "Kiln model: open-weight base plus continued pretraining on a laptop iGPU"
category: decision
status: active
tags: [model, training, hardware]
created: "2026-12-17T14:28:59"
updated: "2026-12-17T14:28:59"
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
