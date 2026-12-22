# Kiln next steps (handoff)

Updated: 2026-12-22. Every command below is run from the repository root.
Status after v0.0.3 and the v0.0.4 Kaggle preparation: **step 1 (base runtime
and measured evals), the local CPU training smoke test and the 0.6B smoke
export are done on this machine**; step 4 (real whisper.cpp + Piper voice,
Arabic included) is done with a virtual microphone only. Steps 2–3 (real
training on Kaggle's free GPU, then the real 14B merge/export) are prepared and
smoke-tested but not run: this laptop has no CUDA GPU (Radeon 840M iGPU).
Step 4's physical-microphone check stays open.
Results: `docs/BASELINE_FINDINGS.md`, `docs/PERFORMANCE.md`,
`docs/TEST_REPORT.md`, `GATES.md` (v0.0.3 ledger).

## 1. Set up a local base runtime (done in v0.0.3; needs ~10 GB disk, Node 22+)

Executed on 2026-12-22: GGUF downloaded to `~/.kiln/models/gguf/` and verified
against the manifest, llama.cpp build 13549 installed in `~/.kiln/tools/llama/`,
`runtime:doctor` READY, `llama-server --host 127.0.0.1 --port 18080 --alias
kiln-local --ctx-size 8192 --threads 6 --n-gpu-layers 0 --parallel 1` served
real chat and both evaluation suites (use `KILN_RUNTIME_MAX_TOKENS=128
KILN_RUNTIME_TIMEOUT_MS=900000` on CPU to bound time; record the cap).

```bash
npm install
npm run model:status
npm run model:fetch-gguf          # downloads Qwen3-14B-Base.Q4_K_M.gguf (~9 GB) + SHA-256 check
# install llama.cpp (llama-server, llama-quantize, convert_hf_to_gguf.py) first
export KILN_LLAMA_SERVER_PATH=/path/to/llama-server
export KILN_MODEL_DIR="$HOME/.kiln/models"
npm run runtime:doctor
npm run runtime:serve             # loopback 127.0.0.1:18080
```

Then record the immutable baseline:

```bash
npm run eval:baseline             # writes eval/baseline-results/latest.json
cp eval/baseline-results/latest.json eval/baseline-results/base-qwen3-14b.json
npm run eval:identity             # writes eval/identity-results/latest.json
```

## 2. Train Kiln adapters on Kaggle's free GPU (prepared 2026-12-22; not run yet)

Decision: training uses Kaggle's free GPU because this laptop has no CUDA GPU.
As of 2026-12-22 the free GPU is **GPU T4 x2** (two 16 GB T4 cards, 29 GB RAM);
the P100 was retired 2026-09-15. Quota is about **30 GPU hours/week**, a session
is capped at **12 hours**, and saved `/kaggle/working` is 20 GB. Full steps are
in `training/kaggle/README.md`; the owner steps are in
`training/kaggle/KAGGLE_SETUP.md`. The code path was smoke-tested on CPU with
`Qwen/Qwen3-0.6B-Base` on 2026-12-22 (`training/kaggle/smoke_cpu.py`, evidence
`docs/evidence/v0.0.4/smoke-cpu.json`): 4-bit NF4 QLoRA worked on CPU; the
optimizer was `adamw_torch` (paged needs CUDA) and compute was float32, not
fp16. SFT resumed from `checkpoint-2` (step 2→4, losses 3.7227, 3.4410,
2.9578, 2.7922, val 3.1533); DPO resumed from `checkpoint-2` (step 2→4, losses
0.6129, 0.7725, 0.3454, 0.3848). No Kaggle run has started; it needs the
owner's yes.

1. Build and upload the repo dataset (text/data only, no weights); it needs a
   phone-verified Kaggle account with GPU enabled and Internet ON.

```bash
npm run data:identity
python training/kaggle/prepare_kaggle_data.py --kaggle-user <your-kaggle-username>
# upload training/kaggle/dist/kiln-v004-data as Kaggle dataset kiln-v004-data
```

2. Open `training/kaggle/kiln_sft_dpo.ipynb` on Kaggle, add `kiln-v004-data` as
   input, set **Accelerator = GPU T4 x2** and **Internet = ON**. The notebook
   installs `transformers`, `trl`, `peft`, `bitsandbytes`, `datasets`,
   `accelerate`, `safetensors` and `matplotlib`; it pins
   `Qwen/Qwen3-14B-Base` rev `0b0bd372…` (public Apache-2.0, no token needed;
   optional Kaggle Secret `HF_TOKEN`), uses 4-bit NF4 QLoRA with fp16 compute,
   gradient checkpointing, batch 1 x accumulation 8, max sequence 1024, logs
   loss every step, saves resumable checkpoints and resumes automatically, and
   runs DPO on the SFT adapter. Set `KILN_TIER=small-1.7b` or
   `KILN_TIER=minimal-0.6b` to train a separate low-RAM tier adapter.
3. Download `kiln-v0.0.4-adapter.zip` from the output (or save the output as a
   Kaggle dataset) and unzip the final adapter into
   `training/adapt/outputs/runs/kiln-dpo`.

Expected (estimates, not measured): install 2–5 min, base download 10–30 min,
SFT 15–45 min, DPO 10–30 min on one T4; peak VRAM about 11–14 GB; total under
about 2 GPU hours. The notebook records measured time and peak VRAM in
`training-summary.json`.

What cannot run on Kaggle: the full 14B merge and quantisation (about 60 GB
RAM, ~45 GB disk), runs longer than 12 hours or the weekly quota (resume from
attached output checkpoints instead), and official frozen-suite evaluation
(needs the merged GGUF on the local llama.cpp runtime). The base model cache
is not saved between sessions.

Fallback on a CUDA machine (repo scripts, bf16 config in
`training/adapt/configs/qwen3-14b-lora.json`):

```bash
python -m training.adapt.train_sft --data training/adapt/outputs/identity/sft.jsonl --output training/adapt/outputs/runs/kiln-sft
python -m training.adapt.train_dpo --data training/adapt/outputs/identity/dpo.jsonl --config training/adapt/configs/qwen3-14b-lora.json --output training/adapt/outputs/runs/kiln-dpo
```

Only accept an adapter after comparing it with the base baseline using the
same suite hashes (`training/adapt/checkpoints.py` approval gate).

## 3. Merge, export and quantise locally

Dry-run the local export plan now (works without torch/peft/llama.cpp):

```bash
python -m training.kaggle.merge_and_export_local --tier main-14b \
  --adapter training/adapt/outputs/runs/kiln-dpo --dry-run
```

Main 14B, low-RAM path (`gguf-lora`, about 12 GB RAM; needs ONE pinned base
GGUF, the existing `Qwen3-14B-Base.Q4_K_M.gguf`, plus `convert_lora_to_gguf.py`,
`llama-export-lora` and `llama-quantize` in `~/.kiln/tools/llama`).
`llama-export-lora.exe` was built locally from llama.cpp b13549 because
official release zips omit it. The script writes a merged F16 intermediate
(~28 GB) and then quantises Q4_K_M/Q5_K_M/Q6_K; allow about 60 GB free disk:

```bash
python -m training.kaggle.merge_and_export_local --tier main-14b \
  --adapter training/adapt/outputs/runs/kiln-dpo --method gguf-lora \
  --llama-cpp-dir /path/to/llama.cpp
```

Main 14B, high-RAM path (`hf-merge`, about 60 GB RAM and ~45 GB disk; use a
64 GB machine, not this 29.7 GB laptop) or repo scripts:

```bash
python -m training.kaggle.merge_and_export_local --tier main-14b \
  --adapter training/adapt/outputs/runs/kiln-dpo --method hf-merge \
  --llama-cpp-dir /path/to/llama.cpp
export KILN_LLAMA_CPP_DIR=/path/to/llama.cpp
python -m training.adapt.merge_adapter --adapter training/adapt/outputs/runs/kiln-dpo --output training/adapt/outputs/runs/kiln-merged
python -m training.adapt.export_gguf --merged training/adapt/outputs/runs/kiln-merged --output training/adapt/outputs/runs/kiln-gguf --quants Q4_K_M,Q5_K_M,Q6_K
```

Low-RAM tiers (separate adapters trained from the same data; a 14B LoRA does
not fit these bases). Small 1.7B needs ~8 GB RAM, Minimal 0.6B ~3 GB RAM;
install `torch transformers peft safetensors` and point at a llama.cpp checkout
with `convert_hf_to_gguf.py` and `llama-quantize`:

```bash
python -m training.kaggle.merge_and_export_local --tier small-1.7b \
  --adapter training/adapt/outputs/runs/kiln-small-1.7b-dpo \
  --llama-cpp-dir /path/to/llama.cpp
python -m training.kaggle.merge_and_export_local --tier minimal-0.6b \
  --adapter training/adapt/outputs/runs/kiln-minimal-0.6b-dpo \
  --llama-cpp-dir /path/to/llama.cpp
```

Smoke export proof on 2026-12-22 (not a Kiln model): the `minimal-0.6b`
`hf-merge` path produced Q4_K_M 396,710,304 B, Q5_K_M 444,420,512 B, Q6_K
495,112,608 B and F16 1,198,182,080 B from the smoke adapter; the `gguf-lora`
tools (`convert_lora_to_gguf.py`, locally built `llama-export-lora.exe`,
`llama-quantize.exe`) also merged and quantised that smoke model on CPU, and
the merged Q4_K_M loaded in `llama-cli.exe`. Evidence:
`docs/evidence/v0.0.4/export-smoke.json`. Low-RAM tier plan (AetherOS): train
separate 0.6B and 1.7B adapters on Kaggle, export here with the same script;
0.6B files are about 0.4–0.5 GB and need about 1–1.5 GB RAM, 1.7B files are
estimated 1.1–1.4 GB and need about 2.5–3.5 GB RAM (table in
`training/kaggle/README.md`).

Outputs default to `~/.kiln/models/gguf/kiln-v0.0.4/<tier>` and never enter
Git. Point `KILN_MODEL_PATH` / `KILN_LLAMA_MODEL_PATH` at the chosen Kiln GGUF,
re-run both eval suites on every quantised variant (document the output cap;
consider 512 tokens), and record measured loading time, time to first token,
tokens/second, peak RAM/VRAM and quality in `docs/PERFORMANCE.md`. Never commit
weights.

## 4. Local voice (done in v0.0.3 with a virtual microphone; physical mic open)

Executed on 2026-12-22 with whisper.cpp b5907 + `ggml-small.bin` and Piper
2023.11.14-2 + `piper-voices` v1.0.0 (`en_US-amy-medium`, `ar_JO-kareem-medium`).
`npm run audio:doctor` READY; `node scripts/verify-v0.0.3-voice.mjs` 16/16 with
Chromium fake audio capture as the microphone. Still open: repeat with a real
physical microphone, and pin the whisper model to an upstream commit.

```bash
# install whisper.cpp and Piper, plus a licensed multilingual ggml model and Piper voice(s)
export KILN_WHISPER_BIN=/path/to/whisper-cli
export KILN_WHISPER_MODEL=/path/to/ggml-small.bin
export KILN_PIPER_BIN=/path/to/piper
export KILN_PIPER_VOICE=/path/to/en_US-voice.onnx
export KILN_PIPER_VOICE_AR=/path/to/ar-voice.onnx   # optional; Arabic TTS stays text-only without it
npm run audio:doctor
npm run audio:serve                # loopback 127.0.0.1:18081
```

Set `KILN_AUDIO_TOKEN` in both the audio service and Worker env if you want
service auth. Test microphone, transcription, Listen/pause/stop, Arabic and
English separately, and measure latency/memory. A distinctive trained Kiln
voice needs a consented, licensed voice dataset and a Piper training run; none
is included.

## 5. Add more training data before real training

The identity set is small on purpose (curated, own-authored). Add general
conversation, instruction following, math/science, multi-language coding,
debugging, building, architecture, tool use and teaching data through
`training/adapt/manifests/datasets.json` and `training/adapt/gates.py`. Keep
evaluation data isolated and do not import retired corpora or private user
data without per-record consent.

## 6. Hardening still open

- Verify real browser journeys with the runtime running: rename/delete chat,
  regenerate, edit/resend, stop, code copy, voice controls, offline and
  error states.
- Run builder/agent journeys with a real local Kiln checkpoint and verify
  generated projects run and pass browser QA.
- Investigate Kiln Small / Kiln Minimal distillation once an accepted Kiln
  checkpoint exists.
- Re-run security review, accessibility audit, browser tests and clean-machine
  install checks after training and before any release.

## 7. Honest defaults

Never report planned work as complete. Keep `eval/*/latest.json` at
`not_run` until a real runtime produces results. Keep `docs/STATUS.md` in sync
with the evidence.
