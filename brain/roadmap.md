---
slug: roadmap
title: Roadmap
role: milestones
updated: "2026-12-22T18:41:28"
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

## v0.0.4 — first adapted checkpoint (Kaggle GPU plan prepared and CPU smoke-tested 2026-12-22; not trained yet)
- Decision: train on **Kaggle's free GPU** because this laptop has no CUDA GPU (Radeon 840M iGPU). Free GPU as of 2026-12-22 is **T4 x2** (16 GB each, 29 GB RAM); P100 retired 2026-09-15; about 30 GPU hours/week; 12 h session cap; 20 GB saved working disk. Owner decisions: adapter dataset stays private; DPO uses the adapter-disabled base as reference; main 14B low-RAM export uses `gguf-lora`; no run without the owner's yes. See [[kaggle-v004-training]].
- Data done: 50 SFT (44 train / 6 val) and 28 DPO in `kiln-identity-v1` v3, targeting fabricated test results, repetition loops, invented Arabic persona and Arabic switching to English; gates 50/50 and 28/28.
- Prepared: `training/kaggle/kiln_sft_dpo.ipynb` (pinned `Qwen/Qwen3-14B-Base`, 4-bit NF4 QLoRA, fp16 compute, gradient checkpointing, max sequence 1024, batch 1 x accumulation 8, loss per step, resumable adapter checkpoints, SFT then DPO, adapter zip), `training/kaggle/KAGGLE_SETUP.md` owner steps (single upload zip built by `prepare_kaggle_data.py`, ~113 KB, private), and local `merge_and_export_local.py` (main 14B `gguf-lora` merges into one pinned Q4_K_M base -> merged F16 -> Q4_K_M/Q5_K_M/Q6_K, or `hf-merge`; small 0.6B/1.7B separate adapters via `hf-merge`).
- Local proof 2026-12-22 (CPU, `smoke_cpu.py`, Qwen3-0.6B-Base, sequence 128, 4-bit NF4 QLoRA with `adamw_torch`): SFT losses 3.7227, 3.4410 then resumed `checkpoint-2` step 2→4 with 2.9578, 2.7922 (val 3.1533); DPO losses 0.6129, 0.7725 then resumed `checkpoint-2` step 2→4 with 0.3454, 0.3848; safetensors adapters only, peak RSS 3.09 GB. Two bugs fixed: pickle `training_args.bin` in adapter folder; missing `gguf/` output dir.
- Export proof 2026-12-22 on the smoke adapter: real `hf-merge` export produced Q4_K_M 396,710,304 B, Q5_K_M 444,420,512 B, Q6_K 495,112,608 B, F16 1,198,182,080 B; `llama-export-lora.exe` was built locally from llama.cpp b13549 (official release zips omit it) and merged the smoke LoRA into a Q4_K_M base; merged Q4_K_M ran in `llama-cli.exe`. Smoke files are not Kiln models; no eval scores. Evidence: `docs/evidence/v0.0.4/`.
- Low-RAM tiers for AetherOS: 14B cannot run inside AetherOS on this laptop. Plan: Kaggle-trained 0.6B and 1.7B adapters exported here; 0.6B smoke sizes 0.40–0.50 GB per quant and about 1–1.5 GB run RAM; 1.7B estimates 1.1–1.4 GB per quant and 2.5–3.5 GB run RAM; no tier adapter trained yet, no distillation.
- Cannot run on Kaggle: full 14B merge/quantisation (~60 GB RAM and ~45 GB disk for hf-merge; gguf-lora needs ~12 GB RAM and ~60 GB local disk), runs longer than 12 h or the weekly quota, official frozen-suite evaluation, persistent base-model cache.
- Not done yet: Kaggle notebook run (needs owner yes), real adapter, 14B merge/quantisation, quant comparison and evaluation scores. Next: owner creates Kaggle account and uploads `kiln-v004-data.zip`, notebook runs, adapter downloaded, local merge/export and frozen-suite evaluation, approve only with measured non-regressing report.

## Later
- Smaller distilled Kiln tier for 8 GB machines after an accepted Kiln checkpoint exists; stronger builder on real repositories; adaptive-computation benchmarks; optional desktop packaging; re-evaluate newer Apache-2.0 bases once runtime support is verified.
