---
slug: roadmap
title: Roadmap
role: milestones
updated: "2026-12-22T17:51:43"
---

# Roadmap

## v0.0.1 — reset and local foundation (done)
- One branch `main`; pre-reset tag `pre-reset-v0.0.1-2026-12-20`.
- Adopted open-weight base, pinned manifest, model manager, loopback runtime client/launcher, Worker chat cut-over with 503 model_unavailable, adaptation pipeline with gates, frozen baseline suite, legacy cleanup.

## v0.0.2 — base correction, identity, chat and voice code (done in code; model runs not done)
- Base corrected to `Qwen/Qwen3-14B-Base` (Apache-2.0, revision `0b0bd37…`), pinned Q4/Q5/Q6 base GGUF.
- Identity v2 prompt, 14 own-authored SFT conversations, 10 DPO pairs (EN+AR), 12-task identity suite.
- Chat controls, voice UI and loopback audio service, Worker audio proxy, merge/export dry runs.
- Security review, test report and launch checklist recorded. Real runtime, real scores, training and voice remain `not_run`.

## v0.0.3 — first real runtime and measured baseline (done 2026-12-22)
- Track A: identity data to 40 SFT / 20 DPO; Windows test fixes; `usb` Permissions-Policy fix; measured-results gate.
- Track B: pinned Q4_K_M GGUF verified, llama.cpp build 13549, runtime API 11/11, real browser 22/22 + offline 8/8, builder debug 3/3, runtime 4K/8K/16K measured CPU-only (peak 14.8–15.5 GB, not comfortable on 16 GB RAM, no VRAM), voice 16/16 with virtual microphone only, eval baseline 20/24 and identity 7/12, immutable base reports `eval/*/base-qwen3-14b.json`.
- Blocked: G9 physical microphone, training/merge/quantisation (no CUDA GPU), GPU/VRAM figures. See [[milestone-v003-real-runtime]].

## v0.0.4 — first adapted checkpoint (Kaggle GPU plan prepared 2026-12-22; not trained yet)
- Decision: train on **Kaggle's free GPU** because this laptop has no CUDA GPU (Radeon 840M iGPU). Free GPU as of 2026-12-22 is **T4 x2** (16 GB each, 29 GB RAM); P100 retired 2026-09-15; about 30 GPU hours/week; 12 h session cap; 20 GB saved working disk. See [[kaggle-v004-training]].
- Data done: 50 SFT (44 train / 6 val) and 28 DPO in `kiln-identity-v1` v3, targeting fabricated test results, repetition loops, invented Arabic persona and Arabic switching to English; gates 50/50 and 28/28.
- Prepared: `training/kaggle/kiln_sft_dpo.ipynb` (pinned `Qwen/Qwen3-14B-Base`, 4-bit NF4 QLoRA, fp16 compute, gradient checkpointing, max sequence 1024, batch 1 x accumulation 8, loss per step, resumable adapter checkpoints, SFT then DPO, adapter zip) and local `training/kaggle/merge_and_export_local.py` (main 14B `gguf-lora` low-RAM or `hf-merge`; separate 1.7B / 0.6B tier adapters via `hf-merge` for Q4_K_M/Q5_K_M/Q6_K). Steps in `training/kaggle/README.md`.
- Cannot run on Kaggle: full 14B merge/quantisation (~60 GB RAM, ~45 GB disk), runs longer than 12 h or the weekly quota, official frozen-suite evaluation, persistent base-model cache.
- Not done yet: notebook run, adapter, merged GGUF, quant comparisons, evaluation scores. Next: run Kaggle notebook, download adapter, merge/export locally, evaluate frozen suites (bare and a new versioned prompt-applied suite), approve only with a measured non-regressing report.

## Later
- Smaller distilled Kiln tier for 8 GB machines after an accepted Kiln checkpoint exists; stronger builder on real repositories; adaptive-computation benchmarks; optional desktop packaging; re-evaluate newer Apache-2.0 bases once runtime support is verified.
