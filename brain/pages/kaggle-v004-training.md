---
id: kaggle-v004-training
title: v0.0.4 training on Kaggle free GPU
category: decision
status: active
tags: [training, kaggle, v0.0.4, qlora]
created: "2026-12-22T17:51:42"
updated: "2026-12-22T17:51:43"
---

<!-- compiled_truth -->
Kiln v0.0.4 trains on Kaggle's free GPU because this laptop has no CUDA GPU (Radeon 840M iGPU). The notebook and local export plan are prepared (2026-12-22) but not run: no adapter, merge or evaluation score exists yet.

- **Data done (2026-12-22):** identity set grown to 50 SFT (44 train / 6 val, English + Arabic) and 28 DPO pairs; revision `v3-2026-12-22` adds `id-sft-041`..`050` and `id-dpo-021`..`028` targeting measured v0.0.3 weaknesses: fabricated test results, repetition loops, invented Arabic persona, Arabic switching to English. Authored to `kiln-persona-v2`; `npm run data:identity` accepts 50/50 SFT and 28/28 DPO; `tests/identity.test.mjs` 4/4.
- **Decision — Kaggle free GPU:** notebook `training/kaggle/kiln_sft_dpo.ipynb` with helpers (`kiln_kaggle_common.py`, `tiers.json`, `prepare_kaggle_data.py`): pinned `Qwen/Qwen3-14B-Base` rev `0b0bd3732e2c374d483664439ea334928b65f304` (Apache-2.0, public, optional `HF_TOKEN` Kaggle secret), 4-bit NF4 QLoRA r16/alpha32, fp16 compute (T4 has no bf16), gradient checkpointing, max sequence 1024, batch 1 x accumulation 8, loss logged every step, adapter-only resumable checkpoints under `/kaggle/working`, auto-resume from attached output, SFT then DPO on the SFT adapter with adapter-disabled base reference, adapter zip output. Tier-parameterized for separate Kiln Small 1.7B (`ea980cb0…`) and Kiln Minimal 0.6B (`da87bfb6…`) adapters trained from the same data.
- **Kaggle limits (2026-12-22):** free GPU is T4 x2 (16 GB each, 29 GB RAM); P100 retired 2026-09-15; about 30 GPU hours/week; 12 h session cap; 20 GB saved working disk. Estimated main run: base download 10–30 min, SFT 15–45 min, DPO 10–30 min on one T4, peak VRAM about 11–14 GB (estimates, not measured).
- **Local merge/export prepared:** `training/kaggle/merge_and_export_local.py` writes Q4_K_M/Q5_K_M/Q6_K outside Git. Main 14B prefers low-RAM `gguf-lora` (~12 GB RAM; needs `convert_lora_to_gguf.py`, `llama-export-lora` and pinned base GGUFs; currently blockers) or `hf-merge` on a 64 GB machine; small tiers export via `hf-merge` (~8 GB / ~3 GB RAM). Dry-run exits 0 with blockers; 12 unit tests pass.
- **Cannot run on Kaggle:** full 14B merge/quantisation (~60 GB RAM, ~45 GB disk), runs longer than 12 h or the weekly quota, official frozen-suite evaluation (needs local llama.cpp plus merged GGUF), persistent base-model cache. The Kaggle output is a candidate until local evaluation passes the measured gate with no regression beyond 2 percentage points against `base-qwen3-14b.json`.
- **Needs from user:** phone-verified Kaggle account with GPU enabled and Internet ON; optional HF token secret; whether to keep the adapter dataset private; approval before the first real training run.
- Evidence: `training/kaggle/README.md`, `training/kaggle/kiln_sft_dpo.ipynb`, `docs/ROADMAP.md`, `docs/NEXT_STEPS.md`, `docs/STATUS.md`, `docs/TRAINING_PLAN.md`.


## Timeline

- time: 2026-12-22T17:51:42
  kind: decision
  summary: "Created this page: v0.0.4 training on Kaggle free GPU"
  source: docs/ROADMAP.md
  affects: [kaggle-v004-training]

- time: 2026-12-22T17:51:42
  kind: decision
  summary: "v0.0.4 training prepared for Kaggle free T4: pinned Qwen3-14B-Base 4-bit QLoRA SFT then DPO, resumable checkpoints, loss per step, local merge/export script; not run yet"
  source: "training/kaggle/README.md; docs/ROADMAP.md"
  affects: [kaggle-v004-training]

- time: 2026-12-22T17:51:43
  kind: decision
  summary: "Prepare v0.0.4 Kaggle training: 50 SFT / 28 DPO weakness-targeted data, notebook and local merge/export plan; notebook not run and no adapter exists"
  source: "docs/ROADMAP.md; training/kaggle/README.md"
  affects: [kaggle-v004-training]
