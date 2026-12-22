# Kiln next steps (handoff)

Updated: 2026-12-22. Every command below is run from the repository root.
Status after v0.0.3: **step 1 (base runtime and measured evals) and step 4
(real whisper.cpp + Piper voice, Arabic included, virtual microphone only) are
done on this machine**; step 2–3 (training, merge, export) are still blocked
because there is no CUDA GPU. Step 4's physical-microphone check stays open.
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

## 2. Train Kiln adapters (needs a CUDA GPU)

```bash
pip install torch transformers peft trl bitsandbytes datasets accelerate
npm run data:identity
python -m training.adapt.train_sft --data training/adapt/outputs/identity/sft.jsonl --output training/adapt/outputs/runs/kiln-sft
python -m training.adapt.train_dpo --data training/adapt/outputs/identity/dpo.jsonl --config training/adapt/configs/qwen3-14b-lora.json --output training/adapt/outputs/runs/kiln-dpo
```

Only accept an adapter after comparing it with the base baseline using the
same suite hashes (`training/adapt/checkpoints.py` approval gate).

## 3. Merge, export and quantise

```bash
export KILN_LLAMA_CPP_DIR=/path/to/llama.cpp
python -m training.adapt.merge_adapter --adapter training/adapt/outputs/runs/kiln-dpo --output training/adapt/outputs/runs/kiln-merged --dry-run
python -m training.adapt.merge_adapter --adapter training/adapt/outputs/runs/kiln-dpo --output training/adapt/outputs/runs/kiln-merged
python -m training.adapt.export_gguf --merged training/adapt/outputs/runs/kiln-merged --output training/adapt/outputs/runs/kiln-gguf --quants Q4_K_M,Q5_K_M,Q6_K
```

Point `KILN_MODEL_PATH` / `KILN_LLAMA_MODEL_PATH` at the chosen Kiln GGUF,
re-run both eval suites on every quantised variant, and record measured
loading time, time to first token, tokens/second, peak RAM/VRAM and quality in
`docs/PERFORMANCE.md`. Never commit weights.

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
