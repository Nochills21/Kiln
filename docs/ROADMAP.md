# Kiln roadmap

## v0.0.1 — repository reset and local foundation (done)

Delivered in the reset:
- One active branch (`main`), pre-reset tag `pre-reset-v0.0.1-2026-12-20`.
- Adopted open-weight base, pinned manifest, licence audit, model manager with
  resumable verified downloads and source/working separation.
- Local runtime client, adaptive budgets, managed llama-server launcher and
  doctor; Worker chat cut over to the local runtime with a clear
  model-unavailable state and no hidden fallback.
- Kiln personality prompt, conversation shaping, opt-in memory rules.
- Adaptation pipeline (gates, CPT/SFT/DPO, checkpoints) with dry-run support.
- Frozen baseline suite and runner; legacy systems removed.

## v0.0.2 — base correction, identity, chat and voice code (done in code; model runs not yet done)

Delivered and committed:
- Base corrected to `Qwen/Qwen3-14B-Base` (Apache-2.0, revision pinned,
  18 file hashes, pinned base GGUF variants).
- Identity v2 prompt and spec, 14 own-authored SFT conversations and 10 DPO
  pairs (English + Arabic), 12-task identity suite.
- Chat UI controls (rename/delete, regenerate, edit/resend, code copy, mode
  selector, setup card, avatar), voice controls and text-only fallback.
- Local audio service (whisper.cpp + Piper on loopback), Worker audio proxy
  with auth and limits, Settings Voice section.
- Adapter merge and GGUF export scripts with dry runs.
- Security review, test report and launch checklist recorded.
- Still not run: real model chat, real baseline/identity scores, training,
  merge, quantisation, real voice, hardware benchmarks.

## v0.0.3 — first real runtime and measured baseline (done 2026-12-22; resolution gate passed)

Full plan: `docs/MILESTONE_v0.0.3.md`. Results: `docs/BASELINE_FINDINGS.md`,
`docs/PERFORMANCE.md`, `docs/TEST_REPORT.md`.

- **Track A:** identity data grown to 40 SFT conversations and 20 DPO pairs;
  two Windows test failures fixed; `usb` Permissions-Policy token removed and
  Worker redeployed; measured-results gate added; docs gate restored.
- **Track B:** pinned Q4_K_M GGUF fetched and hash-verified; llama.cpp build
  13549 installed; real browser journeys 22/22 with the live runtime; base
  model fixed a deliberately broken HTML example (3/3 fixture tests pass);
  baseline and identity suites measured and saved as immutable reports;
  runtime measured at 4K/8K/16K context; real whisper.cpp + Piper voice run
  passed 16/16 with a virtual microphone.
- **Not done:** training, merge, quantisation, physical-microphone voice
  check, GPU/VRAM figures (no CUDA GPU). CPU-only 14B needs ~15 GB RAM and is
  slow; a 16 GB machine is not comfortable.
- **Track C:** STATUS, IMPLEMENTATION_MAP, GATES, ROADMAP, README and brain
  updated with measured evidence.

## v0.0.4 — first adapted checkpoint (Kaggle GPU plan prepared and CPU smoke-tested 2026-12-22; not trained yet)

Training moves to **Kaggle's free GPU** because this laptop has no CUDA GPU
(AMD Radeon 840M iGPU; CPU-only runtime). No training run has started.

- **Data done (2026-12-22):** 10 SFT conversations and 8 DPO pairs added to the
  identity set (50 SFT = 44 train / 6 val, 28 DPO), matching
  `kiln-persona-v2` and targeting the measured v0.0.3 weaknesses: fabricated
  test results, repetition loops, invented Arabic persona, Arabic switching
  to English. Gates pass 50/50 SFT and 28/28 DPO.
- **Notebook prepared:** `training/kaggle/kiln_sft_dpo.ipynb` with helpers
  (`kiln_kaggle_common.py`, `tiers.json`, `prepare_kaggle_data.py`) trains on
  pinned `Qwen/Qwen3-14B-Base` rev `0b0bd372…` with 4-bit NF4 QLoRA, fp16
  compute (T4 has no bf16), gradient checkpointing, max sequence 1024, batch 1
  x accumulation 8, loss logged every step, adapter-only checkpoints under
  `/kaggle/working`, auto-resume, SFT then DPO on the SFT adapter, and an
  adapter zip output. Exact steps: `training/kaggle/README.md`; owner steps:
  `training/kaggle/KAGGLE_SETUP.md`.
- **Local proof done (2026-12-22, CPU only):** `training/kaggle/smoke_cpu.py` ran
  the notebook code path with `Qwen/Qwen3-0.6B-Base` at sequence length 128:
  4-bit NF4 QLoRA worked on CPU (compute float32, `adamw_torch` because
  `paged_adamw_8bit` needs CUDA). SFT losses 3.7227, 3.4410, resumed from
  `checkpoint-2` step 2→4 with 2.9578, 2.7922; validation loss 3.1533. DPO
  losses 0.6129, 0.7725, resumed from `checkpoint-2` step 2→4 with 0.3454,
  0.3848. Adapters are safetensors only (39 MB); peak RSS 3.09 GB.
- **Export proof done (2026-12-22):** real `hf-merge` export of the smoke
  adapter produced `kiln-minimal-v0.0.4-smoke` Q4_K_M (396,710,304 B), Q5_K_M
  (444,420,512 B), Q6_K (495,112,608 B) and F16 (1,198,182,080 B) with a
  0.6B llama.cpp runtime load check. The 14B low-RAM toolchain was proven on
  the same smoke model: `convert_lora_to_gguf.py` (20 MB LoRA GGUF),
  `llama-export-lora` built from llama.cpp b13549 into `~/.kiln/tools/llama`
  (official release zips omit it), and `llama-quantize.exe`. `gguf-lora` now
  merges into ONE pinned Q4_K_M base, writes merged F16, then quantises.
  Evidence: `docs/evidence/v0.0.4/smoke-cpu.json`,
  `docs/evidence/v0.0.4/export-smoke.json`. Smoke files are not Kiln models.
- **Local merge/export prepared:** `training/kaggle/merge_and_export_local.py`
  plans and runs low-RAM `gguf-lora` for 14B (about 12 GB RAM; needs
  `llama-export-lora` and `convert_lora_to_gguf.py`) or `hf-merge` on a 64 GB
  machine, and `hf-merge` for the separate Kiln Small 1.7B / Kiln Minimal 0.6B
  tiers (about 8 GB / 3 GB RAM).
- **Kaggle limits recorded (2026-12-22):** free GPU is T4 x2 (16 GB each,
  29 GB RAM); P100 retired 2026-09-15; about 30 GPU h/week; 12 h session cap;
  20 GB saved working disk. **Cannot run on Kaggle:** full 14B merge and
  quantisation (about 60 GB RAM, ~45 GB disk), runs longer than 12 h or the
  weekly quota, official frozen-suite evaluation (needs local llama.cpp and
  the merged GGUF), or persistent base-model cache. The notebook output is a
  candidate adapter until evaluated.
- **Not done yet:** Kaggle notebook run, real training, 14B merge/quantisation,
  Q4_K_M/Q5_K_M/Q6_K comparison of a trained model and eval scores. Needs the
  owner's yes and a phone-verified Kaggle account with GPU enabled and
  Internet ON (`training/kaggle/KAGGLE_SETUP.md`).
- **Next once the adapter is back:** merge locally, export Q4_K_M/Q5_K_M/Q6_K,
  evaluate both frozen suites (bare and a new versioned prompt-applied suite;
  never edit the frozen suites), approve only with a measured non-regressing
  report, keep rollback and Apache-2.0 notices.

## v0.1 — small local tier and stronger builder

- Distil a smaller Kiln model (Qwen3.5-4B class or smaller) from the 14B model
  for 8 GB machines; keep Apache-2.0 notices.
- Dogfood the coding agent through the Kiln runtime on real repositories;
  improve verification and error recovery; add tool-use preference data from
  verified runs.
- Adaptive computation benchmarks: budget classes vs quality/latency.

## Later

- Optional desktop packaging for the Worker + local runtime.
- Evaluate whether Android or another shell is worth returning to; it is out of
  scope for v0.0.1.
- Re-evaluate newer Apache-2.0 bases (Gemma 4 12B, Qwen3.8-27B) once their
  runtime and fine-tuning support is verified.

## Principles

- No hosted model fallback. No cloud dependency for core inference.
- Weights, datasets and private conversations never enter Git or shared
  training by default.
- Claims follow measurements. Update `docs/STATUS.md` with every release.
