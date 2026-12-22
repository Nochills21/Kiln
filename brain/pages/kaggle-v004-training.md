---
id: kaggle-v004-training
title: v0.0.4 training on Kaggle free GPU
category: decision
status: active
tags: [training, kaggle, v0.0.4, qlora]
created: "2026-12-22T17:51:42"
updated: "2026-12-22T18:41:28"
---

<!-- compiled_truth -->
Kiln v0.0.4 trains on Kaggle's free GPU because this laptop has no CUDA GPU (Radeon 840M iGPU). The notebook and local export plan are prepared (2026-12-22) and the code path was smoke-tested locally on CPU, but no Kaggle run, real adapter, 14B merge or evaluation score exists yet.

- **Data done (2026-12-22):** identity set grown to 50 SFT (44 train / 6 val, English + Arabic) and 28 DPO pairs; revision `v3-2026-12-22` adds `id-sft-041`..`050` and `id-dpo-021`..`028` targeting measured v0.0.3 weaknesses: fabricated test results, repetition loops, invented Arabic persona, Arabic switching to English. Authored to `kiln-persona-v2`; `npm run data:identity` accepts 50/50 SFT and 28/28 DPO; `tests/identity.test.mjs` 4/4.
- **Owner decisions:** adapter output dataset stays private; DPO on the SFT adapter with the adapter-disabled base as reference is accepted; main 14B low-RAM export uses `gguf-lora` on the laptop. No training run starts without the owner's yes.
- **Notebook:** `training/kaggle/kiln_sft_dpo.ipynb` with helpers (`kiln_kaggle_common.py`, `tiers.json`, `prepare_kaggle_data.py`): pinned `Qwen/Qwen3-14B-Base` rev `0b0bd3732e2c374d483664439ea334928b65f304` (Apache-2.0, public, optional `HF_TOKEN` secret), 4-bit NF4 QLoRA r16/alpha32, fp16 compute on T4, gradient checkpointing, max sequence 1024, batch 1 x accumulation 8, loss per step, adapter-only resumable checkpoints, SFT then DPO, adapter zip. Tier-parameterized for separate Kiln Minimal 0.6B (`da87bfb6…`) and Kiln Small 1.7B (`ea980cb0…`) adapters.
- **Kaggle setup made foolproof:** `KAGGLE_SETUP.md` gives the owner's plain steps (phone-verified Kaggle account with GPU and Internet, upload the single zip `training/kaggle/dist/kiln-v004-data.zip` which `prepare_kaggle_data.py` now builds, notebook settings GPU T4 x2 + Internet ON + private dataset input, expected run time 40 min–2 h main tier, private output dataset). Dataset folder + zip hold 33 text/JSON files (~113 KB) and refuse weights.
- **Local proof (2026-12-22, CPU only):** `training/kaggle/smoke_cpu.py` ran with user-folder venv `~/.kiln/venvs/kiln-train` on `Qwen/Qwen3-0.6B-Base` rev `da87bfb6…`, sequence length 128, gated 50 SFT / 28 DPO data. 4-bit NF4 QLoRA worked on CPU (compute float32; optimizer `adamw_torch` because `paged_adamw_8bit` needs CUDA; base 0.6B instead of 14B; 4 optimizer steps per stage). SFT losses 3.7227, 3.4410, then resumed `sft/checkpoint-2` step 2→4 with 2.9578, 2.7922 (val 3.1533). DPO losses 0.6129, 0.7725, then resumed `dpo/checkpoint-2` step 2→4 with 0.3454, 0.3848. Peak RSS 3.09 GB; 155.8 s training. Adapters are safetensors only (39 MB); training checkpoints are adapter + optimizer state. Smoke found and fixed two bugs: `Trainer.save_model` wrote `training_args.bin` into the adapter folder (now `model.save_pretrained(..., safe_serialization=True)` in notebook and smoke script) and small-tier export missed creating `gguf/`.
- **Export proof (2026-12-22):** `merge_and_export_local.py --tier minimal-0.6b --method hf-merge` ran end-to-end on the smoke adapter: Q4_K_M 396,710,304 B (378 MiB), Q5_K_M 444,420,512 B (424 MiB), Q6_K 495,112,608 B (472 MiB), F16 1,198,182,080 B, provenance written. `llama-export-lora` is not in official llama.cpp release zips; built from tag b13549 into `~/.kiln/tools/llama/llama-export-lora.exe` with CMake + Ninja + Zig in the user folder. `convert_lora_to_gguf.py` produced a 20 MB LoRA GGUF; `llama-export-lora` merged 196 tensors into a Q4_K_M base and wrote 310 F16 tensors; `llama-quantize.exe` produced the three quants and the merged Q4_K_M generated a reply in `llama-cli.exe` (53.8 tok/s). Plan corrected: `gguf-lora` merges into ONE pinned Q4_K_M base, writes merged F16 (~28 GB for 14B), then quantises; ~12 GB RAM and ~60 GB free disk. Evidence: `docs/evidence/v0.0.4/smoke-cpu.json`, `docs/evidence/v0.0.4/export-smoke.json`. Smoke files are not Kiln models or releases and have no eval scores.
- **Kaggle limits (2026-12-22):** free GPU T4 x2 (16 GB each, 29 GB RAM); P100 retired 2026-09-15; about 30 GPU hours/week; 12 h session cap; 20 GB saved working disk. Cannot run on Kaggle: full 14B merge/quantisation (~60 GB RAM and ~45 GB disk for hf-merge), runs longer than 12 h or weekly quota, official frozen-suite evaluation, persistent base-model cache.
- **Low-RAM tiers for AetherOS:** 14B cannot run inside AetherOS on this laptop. Plan: train separate Kiln Minimal 0.6B and Kiln Small 1.7B adapters on Kaggle from the same 50/28 data and export here with `hf-merge` (measured 0.6B smoke sizes above, estimated run RAM ~1–1.5 GB; 1.7B estimates ~1.1–1.4 GB per quant and ~2.5–3.5 GB RAM, ~80 MB adapter; training estimates 5–15 / 3–10 min for 0.6B and 10–25 / 5–15 min for 1.7B SFT/DPO on T4). No tier adapter is trained yet; neither tier is distillation of 14B.
- **Still not done:** no Kaggle notebook run (needs the owner's yes and account), no real Kiln adapter, no 14B merge/quantisation, no Q4/Q5/Q6 comparison of a trained model, no eval scores.
- Evidence: `training/kaggle/README.md`, `training/kaggle/KAGGLE_SETUP.md`, `training/kaggle/kiln_sft_dpo.ipynb`, `docs/evidence/v0.0.4/`, `docs/ROADMAP.md`, `docs/NEXT_STEPS.md`, `docs/STATUS.md`, `docs/TRAINING_PLAN.md`.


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

- time: 2026-12-22T18:41:27
  kind: decision
  summary: "v0.0.4 Kaggle plan prepared, CPU smoke test and 0.6B export proof passed; notebook not run on Kaggle, no real Kiln adapter yet"
  source: "docs/evidence/v0.0.4/smoke-cpu.json; docs/evidence/v0.0.4/export-smoke.json; docs/ROADMAP.md"
  affects: [kaggle-v004-training]

- time: 2026-12-22T18:41:28
  kind: evidence
  summary: "CPU smoke test passed: 4-bit QLoRA 0.6B SFT/DPO resume from checkpoint-2, safetensors adapters, peak RSS 3.09 GB; 0.6B export measured Q4/Q5/Q6 and llama-export-lora built locally; KAGGLE_SETUP.md and upload zip added"
  source: "docs/evidence/v0.0.4/smoke-cpu.json; docs/evidence/v0.0.4/export-smoke.json"
  affects: [kaggle-v004-training]
