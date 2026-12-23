# Kiln v0.0.4 training on Kaggle (Qwen3-14B-Base, QLoRA SFT + DPO)

Status: **Kaggle run v4 complete; candidate GGUFs exported locally; frozen evaluation not run yet.**
Run history for `nobills21/kiln-sft-dpo` (`main-14b`):
- v1 failed in cell 1 because the data lookup expected a fixed folder name; fixed in commit `5923da6`.
- v2 (2026-12-22) passed preflight and the data gates, then failed on the
  first SFT step with CUDA out of memory on the T4. Cause: PEFT's
  `prepare_model_for_kbit_training` upcasts every non-4-bit parameter to fp32,
  including the 0.78B input embeddings and 0.78B `lm_head` (+2.9 GiB); fp16
  autocast then tried to copy the fp32 `lm_head` weight (1.45 GiB) with
  1.44 GiB free.
- Fix (2026-12-23, kernel version 3): cast embeddings and `lm_head` back to
  fp16, cap max sequence at 512 and batch 2 x accumulation 8, log memory
  before/after load and after the first step, and shrink automatically before
  the first optimiser step if the projected peak exceeds 13 GiB.
- v3 (2026-12-23) finished SFT (6 steps, final logged loss 1.971, val 2.396)
  and DPO (2 steps, final logged loss 0.6478) with the caps held (seq 512,
  batch 2 x accum 8; SFT step 1: 9.56 GiB allocated, 10.91 GiB reserved,
  3.39 GiB free; DPO step 1: 9.56 GiB allocated, 11.43 GiB reserved). Then the
  smoke generation cell failed with `RuntimeError: expected scalar type Float
  but found Half`: PEFT leaves the final norm in fp32, so `generate` (no
  autocast) got a fp32 hidden state into the fp16 `lm_head`. Training was not
  affected. The adapter zip was not written because the error stopped the
  notebook before the export cell.
- Fix (kernel version 4): run generation under fp16 autocast (same as training,
  no weight change) and move inputs to the model device; print step number and
  loss at every step; catch smoke generation errors so the export still runs;
  record `smokeError` in `training-summary.json`.
- v4 (2026-12-23) finished `KernelWorkerStatus.COMPLETE` at 12:08:03 UTC.
  Caps held: seq 512, batch 2 x accum 8. SFT: 6 steps, final logged loss
  1.9716 (val 2.3973), peak VRAM 11.58 GB. DPO: 2 steps, final logged loss
  0.6484, peak VRAM 11.89 GB. Loss lines were printed for every step.
  Smoke generation under fp16 autocast printed all 3 replies (`smokeError`
  null in `training-summary.json`). `/kaggle/working/kiln-v0.0.4-adapter.zip`
  was written: 720,110,025 B, sha256
  `93a525f30f5b232150202023482a6641ff2b849f0f286e71e791310512255fe6`.

The v4 run Output is saved as the private dataset
`nobills21/kiln-v004-adapter` (112 files after Kaggle unpacks the uploaded
zips, about 2.8 GB). The zip was downloaded and checked, and the final DPO
adapter is in `training/adapt/outputs/runs/kiln-dpo`
(`adapter_model.safetensors` 256,976,504 B, sha256
`45eee42959f97dc81cd1294b20d5db00c6e5bf8cf29df871651631a83c5ce97d`).
Candidate GGUFs were exported locally on 2026-12-23 (section 5). No
frozen-suite score exists yet. The training loop and the 0.6B export path
were run on 2026-12-22 with a tiny stand-in model (`smoke_cpu.py`); evidence
is in `docs/evidence/v0.0.4/`. Weights and adapters never enter Git.

Files:

| File | Purpose |
|---|---|
| `KAGGLE_SETUP.md` | Short owner checklist: Kaggle account, dataset zip upload, notebook settings, expected time. |
| `kiln_sft_dpo.ipynb` | Kaggle notebook: gates data, QLoRA SFT, DPO on the SFT adapter, resumable checkpoints, loss logs, adapter zip. |
| `kiln_kaggle_common.py` | Pure-stdlib helpers shared by the notebook and local scripts (ChatML tokenization with assistant-only labels, DPO rows, checkpoints, data index). |
| `prepare_kaggle_data.py` | Local builder for the Kaggle dataset folder and the single upload zip `kiln-v004-data.zip` (text and JSON only, no weights). |
| `smoke_cpu.py` | CPU smoke test of the training loop with `Qwen/Qwen3-0.6B-Base`: 4-bit QLoRA, SFT, DPO, checkpoint and resume. Not a quality run. |
| `tiers.json` | Pinned base ids/revisions and training settings for `main-14b`, `small-1.7b` (Kiln Small) and `minimal-0.6b` (Kiln Minimal). |
| `merge_and_export_local.py` | Local merge + GGUF export (Q4_K_M, Q5_K_M, Q6_K) for the main and low-RAM tiers; dry-run works without a GPU stack. |
| `tests/test_kaggle_helpers.py` | CPU unit tests (15) for the helpers, tier pins, notebook memory settings, data targets and export plans. |

## Kaggle facts this plan relies on (checked 2026-12-22)

- Free GPU is **GPU T4 x2**: two NVIDIA T4 cards with **16 GB each**, 4 CPU
  cores, 29 GB RAM. One card is enough here; the notebook pins one GPU.
- Kaggle retired the **NVIDIA Tesla P100 on 2026-09-15**. Do not plan for a
  P100; old docs still mention it.
- Quota is about **30 GPU hours per week** (resets weekly, sometimes higher
  with demand) and one session can run up to **12 hours** (GPU/CPU).
- Saved output disk `/kaggle/working` is **20 GB**; other scratch space is
  lost when the session ends. Base model files cached under
  `/root/.cache/huggingface` are not saved.
- T4 does not support bf16; the notebook uses fp16 compute with 4-bit NF4
  weights. `bitsandbytes` is required.
- GPU notebooks need a phone-verified Kaggle account and **Internet ON** for
  package install and model download.

## 1. Build and upload the repo data (local)

The training data is already gated: 50 SFT conversations (44 train / 6 val,
English + Arabic) and 28 DPO pairs. Re-run the gates and build the upload file:

```bash
npm run data:identity
python training/kaggle/prepare_kaggle_data.py --kaggle-user <your-kaggle-username>
```

This writes `training/kaggle/dist/kiln-v004-data/` and the single upload file
**`training/kaggle/dist/kiln-v004-data.zip`** (~113 KB) with the raw and
prepared identity data, `training/adapt` scripts, `model/manifest.json` and
notices, both frozen eval suites, `training/kaggle` helpers, `data-index.json`
and `dataset-metadata.json` (id `<user>/kiln-v004-data`). It copies no weights,
adapters or GGUFs and refuses weight-like files. The owner steps are in
`training/kaggle/KAGGLE_SETUP.md`.

Upload the zip as a **private Kaggle Dataset** named `kiln-v004-data`:

- UI: https://www.kaggle.com/datasets/new → upload `kiln-v004-data.zip` →
  Visibility **Private** → Create.
- CLI (optional): `pip install kaggle`, put `~/.kaggle/kaggle.json`, then
  `kaggle datasets create -p training/kaggle/dist/kiln-v004-data`.

In the notebook add it via **Add Input → Datasets**. The dataset folder name
can be anything: the notebook and `kiln_kaggle_common.find_data_root` search
`/kaggle/input` for the folder that holds `training/kaggle/tiers.json` and
`model/manifest.json`, then fall back to `KILN_DATA_ROOT`. If nothing matches,
the first cell stops and lists what it found under `/kaggle/input`. The
private dataset currently attached to the run is `nobills21/kiln-dataset`
(title "Kiln dataset").

## 2. Pinned model and Hugging Face access

- Base: `Qwen/Qwen3-14B-Base`, revision
  `0b0bd3732e2c374d483664439ea334928b65f304`, licence **Apache-2.0**
  (`model/manifest.json` and `tiers.json` pin the same id and revision).
- The model is **public**; no Hugging Face token is required. The notebook
  downloads the base safetensors (~28 GB) into `/root/.cache/huggingface` on
  first use. That cache is not saved, so every new session downloads it again
  (or you can attach a cached copy as a private Kaggle dataset if slow).
- Optional: if anonymous downloads are rate-limited, add a Kaggle Secret
  named `HF_TOKEN` (Add-ons → Secrets) with a read token. The notebook logs in
  only when a token is present.
- Do not use the GGUF for training. The GGUF is only for local inference after
  export.
- Small tiers (`small-1.7b` = `Qwen/Qwen3-1.7B-Base` rev
  `ea980cb0a6c2ae4b936e82123acc929f1cec04c1`, `minimal-0.6b` =
  `Qwen/Qwen3-0.6B-Base` rev `da87bfb608c14b7cf20ba1ce41287e8de496c0cd`, both
  Apache-2.0) are separate bases. They are not in `model/manifest.json` yet
  and are not downloaded or evaluated here.

## 3. Notebook settings, packages and run

1. Create a Kaggle notebook, upload `training/kaggle/kiln_sft_dpo.ipynb`.
2. Add the `kiln-v004-data` dataset as input.
3. Right panel: **Accelerator = GPU T4 x2**, **Internet = ON**.
4. First code cells print `nvidia-smi`, set `CUDA_VISIBLE_DEVICES=0` (one
   16 GB T4) and install the training stack:

   ```text
   %pip install -q -U "transformers>=4.51,<5" "trl>=0.16,<0.25" \
     "peft>=0.12,<0.20" "bitsandbytes>=0.44" "datasets>=2.20" \
     "accelerate>=0.33" "safetensors>=0.4" "matplotlib>=3.8" huggingface_hub
   ```

   Do **not** reinstall `torch`; use Kaggle's CUDA build. If `bitsandbytes`
   reports a CUDA mismatch after install, use **Run → Restart & Run All**.
5. Run all cells (or **Save Version → Save output & run** for an unattended
   run that survives a closed browser). Tier defaults to `main-14b`; set
   `KILN_TIER=small-1.7b` or `KILN_TIER=minimal-0.6b` for a smaller adapter.

What the notebook does:

- verifies `data-index.json`, re-runs `prepare_sft` and `prepare_dpo` against
  both frozen eval suites, and stops if any record is rejected or
  contaminated;
- formats conversations with the Qwen3 ChatML tokens and trains only on
  assistant content plus the closing `<|im_end|>` (no user-token loss);
- loads the pinned base in 4-bit NF4 (double quant, fp16 compute) on GPU 0,
  enables gradient checkpointing and LoRA (r=16, alpha=32) on all attention
  and MLP projections, and uses `paged_adamw_8bit`;
- the PEFT prepare step upcasts all non-4-bit parameters to fp32, so the
  notebook casts the input embeddings and `lm_head` back to fp16 (about
  2.9 GiB saved) and keeps only the small norm layers in fp32;
- logs GPU memory (allocated, reserved, free) before and after model load and
  after the first optimizer step; before the first optimizer step it runs one
  forward+backward probe on the longest training examples and shrinks to max
  sequence 256 with batch 1 x accumulation 16 if the projected peak (probe +
  8-bit optimizer states) is over 13 GiB;
- SFT: batch 2 × accumulation 8 (effective 16), max sequence 512, 2 epochs
  (tiers.json), logs loss **every step**, computes validation loss on the 6
  val conversations, saves `checkpoint-*` every 3 steps and the adapter;
- DPO on top of that SFT adapter: beta 0.1, lr 5e-6, prompt max 256, max
  sequence 512, batch 2 × accumulation 8 (effective 16), 1 epoch, logs loss
  every step, saves every 2 steps. The reference is TRL's PEFT default (the
  pinned base with the adapter disabled, reference forward under `no_grad`),
  so both models fit one 16 GB card with no second weight copy. If the
  SFT-calibrated estimate is over 13 GiB or the first step raises CUDA out of
  memory, DPO shrinks to max length 256 with batch 1 x accumulation 16 and
  retries once;
- resumes automatically from the newest `checkpoint-*` in `/kaggle/working`
  or from a previous output attached under `/kaggle/input` (set
  `KILN_RESUME_ROOT` to a path inside the attached output if wanted);
- runs three non-scoring smoke generations (a failure is logged, not fatal),
  writes `training-summary.json`
  (config, data hashes, measured times and peak VRAM) and creates
  `/kaggle/working/kiln-v0.0.4-adapter.zip`.

### Expected runtime and memory (estimates, not measured here)

The data is small (50 SFT conversations, 28 DPO pairs), so the run fits one
session easily. Estimates for the `main-14b` tier on one T4:

| Stage | Expected time | Expected peak memory |
|---|---|---|
| pip install | 2–5 min | — |
| base model download (first time each session, ~28 GB) + 4-bit load | 10–30 min | host RAM ~8–12 GB |
| SFT (44 train conversations, ≤512 tokens, batch 2 × accum 8, 2 epochs) | 10–40 min | ~10–12.5 GB VRAM of 16 GB |
| DPO (28 pairs, batch 2 × accum 8, 1 epoch) | 10–30 min | ~10–12.5 GB VRAM of 16 GB |
| validation pass + smoke generations + zip | 2–5 min | same |

Total on-GPU time is expected under about 1.5–2 hours of the ~30 h weekly
quota. Host RAM stays well below 29 GB. Saved disk is small: the final
adapter is about 0.1–0.3 GB; checkpoints are adapter-only too, so
`/kaggle/working` stays under ~2 GB (limit 20 GB). The notebook records the
real elapsed time and `torch.cuda.max_memory_allocated()` in
`training-summary.json`; these estimates are not results.

The notebook caps max sequence at 512 and batch at 2–4 (effective batch 16)
and shrinks automatically before the first optimizer step if the projected
peak is over 13 GiB. If it still fails with CUDA out of memory, use a private
copy of `tiers.json` with `maxSeqLength` 256 and `perDeviceBatchSize` 1 /
accumulation 16, and make sure only one T4 is visible (`CUDA_VISIBLE_DEVICES=0`
is set). Do not enable evaluation batching on the training model.

Surviving the 12 h session limit: checkpoints save every few steps
(`save_total_limit=3`). If a session stops, attach the saved notebook output
as an input dataset and run the notebook again; it picks up the latest
checkpoint. A full training run should finish in one session. The weekly GPU
quota is not a session limit: a session cannot exceed the 12 h cap even with
quota left.

## 4. Download the adapter back

The notebook leaves two copies in the Output panel (`/kaggle/working`):

- `kiln-v0.0.4-adapter.zip` — final DPO adapter, the SFT adapter snapshot,
  loss logs/plots and `training-summary.json` (no multi-GB checkpoints);
- `kiln-v0.0.4/adapter-final/` — the same final adapter files unzipped.

Download with any of:

- Notebook Output panel → `kiln-v0.0.4-adapter.zip` → Download.
- Create a Kaggle Dataset from the output (Output → **New Dataset**, for
  example `<user>/kiln-v004-adapter`) and locally
  `kaggle datasets download -d <user>/kiln-v004-adapter`.
- API: `kaggle kernels output <user>/<notebook-slug> -p ./training/adapt/outputs/runs`.

Then locally unzip into `training/adapt/outputs/runs/kiln-dpo` (main tier):

```bash
mkdir -p training/adapt/outputs/runs/kiln-dpo
unzip kiln-v0.0.4-adapter.zip -d /tmp/kiln-v004-adapter
cp -r /tmp/kiln-v004-adapter/dpo/adapter-final/. training/adapt/outputs/runs/kiln-dpo/
ls training/adapt/outputs/runs/kiln-dpo   # adapter_config.json + adapter_model.safetensors (+ tokenizer files)
```

The plan refuses pickle-style files (`.bin`, `.pt`, `.pkl`); only
safetensors adapters are accepted. Keep adapters out of Git; `training/kaggle/dist*`
and `training/adapt/outputs/runs` are working folders (check `git status`
before committing).

Done for v4 on 2026-12-23: the private dataset `nobills21/kiln-v004-adapter`
was created from the run Output, `kiln-v0.0.4-adapter.zip` was downloaded
(720,110,025 B, sha256 `93a525f3…255fe6`), and `dpo/adapter-final` was copied
to `training/adapt/outputs/runs/kiln-dpo`.

## 5. Local merge and export (Q4_K_M, Q5_K_M, Q6_K + low-RAM tiers)

Dry-run plans work on this laptop now (no torch/peft/llama.cpp needed for
`--dry-run`):

```bash
python -m training.kaggle.merge_and_export_local --tier main-14b \
  --adapter training/adapt/outputs/runs/kiln-dpo --dry-run
```

Outputs default to `~/.kiln/models/gguf/kiln-v0.0.4/<tier>` (never inside
the repo). Each real run writes `provenance.json` with base revision, licence
and file hashes.

### Main 14B: low-RAM path (`gguf-lora`, about 12 GB RAM)

The script runs three steps:

1. `convert_lora_to_gguf.py` turns the HF adapter into an F16 GGUF LoRA.
2. `llama-export-lora` merges it into **one** pinned base GGUF
   (`Qwen3-14B-Base.Q4_K_M.gguf`, already in `~/.kiln/models/gguf/`). That
   tool dequantises each tensor named by the LoRA, adds the LoRA delta and
   writes a mostly-F16 merged GGUF (~28 GB for 14B). Tensors the LoRA does
   not touch keep the base type: `token_embd.weight` stays q4_K and
   `output.weight` stays q6_K, because the pinned base Q4_K_M GGUF is already
   mixed. The Q5_K_M / Q6_K base GGUFs are **not** needed for this path.
3. `llama-quantize --allow-requantize` writes Q4_K_M, Q5_K_M and Q6_K from
   the merged file. Without `--allow-requantize`, Q5_K_M stops with
   `requantizing from type q4_K is disabled` on `token_embd.weight` (first
   seen on the v4 export; the script now passes the flag). Requantising that
   tensor and `output.weight` costs a little quality against a true F16 base;
   compare with the frozen suites before approval.

Disk: about 60 GB free for `merged-F16` plus the three outputs. RAM: about
12 GB for 14B on this laptop. Merging into the quantised Q4_K_M base and
requantising costs a little accuracy against starting from an F16 base;
compare with the frozen suites before approval.

Local tools installed in the user folder (not system-wide) on 2026-12-22:

- Python training stack in virtualenv `~/.kiln/venvs/kiln-train`
  (`transformers` 4.57.6, `trl` 0.24, `peft` 0.19.1, `bitsandbytes` 0.51,
  `datasets`, `accelerate`, `torch` 2.15 from the system install).
- llama.cpp scripts from tag b13549 in `~/.kiln/tools/llama/`:
  `convert_hf_to_gguf.py`, `convert_lora_to_gguf.py`, `conversion/`,
  `gguf-py/`, next to the existing `llama-quantize.exe`.
- Official llama.cpp release zips (Windows and Linux) do **not** ship
  `llama-export-lora`. It was built from the same tag b13549 into the user
  folder with CMake + Ninja + Zig (`~/.kiln/venvs/kiln-train`), producing
  `~/.kiln/tools/llama/llama-export-lora.exe`. To rebuild: configure llama.cpp
  with `-DGGML_BACKEND_DL=OFF -DLLAMA_BUILD_SERVER=OFF -DLLAMA_BUILD_TESTS=OFF`
  and Zig compiler/ar/ranlib wrappers, then `ninja llama-export-lora`. The
  build's Windows resource step needs `windres`, which is not installed here;
  a tiny Zig-compiled dummy resource wrapper let the link finish.

Run:

```bash
python -m training.kaggle.merge_and_export_local --tier main-14b \
  --adapter training/adapt/outputs/runs/kiln-dpo --method gguf-lora \
  --llama-cpp-dir ~/.kiln/tools/llama
```

Outputs: `kiln-v0.0.4-Q4_K_M.gguf`, `kiln-v0.0.4-Q5_K_M.gguf`,
`kiln-v0.0.4-Q6_K.gguf`, plus `kiln-v0.0.4-lora.gguf`,
`kiln-v0.0.4-merged-F16.gguf` and `provenance.json`.

Real v4 export (2026-12-23, this laptop, `gguf-lora`):

| File | Bytes | SHA-256 |
|---|---|---|
| `kiln-v0.0.4-Q4_K_M.gguf` | 9,001,761,792 | `411e77c691a737a44ce1a6f16844aaa72df16f8f6fd3dffdb7d2507bdd4515da` |
| `kiln-v0.0.4-Q5_K_M.gguf` | 10,514,578,432 | `73c34393457ce1596eff85d12d25a2f86d9466b633b479259f7dfa1b2913df7d` |
| `kiln-v0.0.4-Q6_K.gguf` | 12,121,946,112 | `3a4f626894279eac5caf22b05e2806e736e0d8b0a0eba8e27028af7f36992484` |
| `kiln-v0.0.4-lora.gguf` | 128,489,344 | `22980bfdb2fa72d47530552fa4986177d5c498aad311cfb2b66f1d220de91e07` |
| `kiln-v0.0.4-merged-F16.gguf` | 27,507,489,792 | `d8d680af576bb1dd7f6802d6e26ea55a999824280788567b825480584ae718e0` |

Output folder: `~/.kiln/models/gguf/kiln-v0.0.4/main-14b/`, with
`provenance.json` (`evaluated: false`). `llama-cli.exe` loaded the Q4_K_M
file on CPU and generated a short reply (3.3 tok/s). These are candidates,
not releases.

### Main 14B: high-RAM path (`hf-merge`)

This uses the repository's `merge_adapter.py` and `export_gguf.py` with full
provenance. It needs Python packages `torch`, `transformers`, `peft`,
`safetensors`, plus llama.cpp `convert_hf_to_gguf.py` and `llama-quantize`,
**and about 60 GB RAM** (14B bf16 base ~30 GB plus merged copy ~30 GB) and
~45 GB free disk. This laptop has 29.7 GB RAM, so run it on a 64 GB CPU
machine or the gguf-lora path:

```bash
python -m training.kaggle.merge_and_export_local --tier main-14b \
  --adapter training/adapt/outputs/runs/kiln-dpo --method hf-merge \
  --llama-cpp-dir /path/to/llama.cpp
```

### Low-RAM tiers for AetherOS: Kiln Minimal 0.6B and Kiln Small 1.7B

The 14B model cannot run inside AetherOS on this laptop: CPU-only it peaks at
14.8–15.5 GB working set and generates 3–5 tok/s. Plan: train separate
small-tier adapters on Kaggle from the same gated 50 SFT / 28 DPO data, export
them here, evaluate, and ship the accepted small tier inside AetherOS. A 14B
LoRA cannot be applied to 0.6B or 1.7B (different tensor shapes), so each tier
trains its own adapter. Neither is distillation of the 14B model.

| Tier | Base pinned in `tiers.json` | Kaggle training (estimates) | Adapter size | Exported GGUF sizes | Run RAM, llama.cpp, 8K ctx |
|---|---|---|---|---|---|
| Kiln Minimal `minimal-0.6b` | `Qwen/Qwen3-0.6B-Base` rev `da87bfb6…` (Apache-2.0) | SFT 5–15 min, DPO 3–10 min on one T4; 4-bit QLoRA fits easily | ~39 MB (measured on the smoke adapter) | Q4_K_M 396,710,304 B (378 MiB); Q5_K_M 444,420,512 B (424 MiB); Q6_K 495,112,608 B (472 MiB); F16 1.14 GiB — **measured** from the smoke export; a trained adapter has the same shapes | about 1–1.5 GB (weights 0.4–0.5 GB + KV/compute) |
| Kiln Small `small-1.7b` | `Qwen/Qwen3-1.7B-Base` rev `ea980cb0…` (Apache-2.0) | SFT 10–25 min, DPO 5–15 min on one T4 | ~80 MB (estimate, about 2× the 0.6B trainable parameters) | Q4_K_M ~1.1 GB, Q5_K_M ~1.25 GB, Q6_K ~1.4 GB, F16 ~3.4 GB (estimates; measure on export) | about 2.5–3.5 GB |

The 0.6B sizes come from the smoke adapter export, not a trained Kiln model.
RAM figures are estimates for llama.cpp with 8K context; measure them with the
`docs/PERFORMANCE.md` procedure once a real tier exists.

Steps:

1. Train each tier with the same notebook: set `KILN_TIER=minimal-0.6b` or
   `KILN_TIER=small-1.7b` in the first code cell (pinned bases in `tiers.json`).
   The notebook uses 4 and 3 SFT epochs for these tiers and 1 DPO epoch.
2. Download the adapter into `training/adapt/outputs/runs/kiln-minimal-0.6b-dpo`
   (or `kiln-small-1.7b-dpo`).
3. Locally merge and export with the `hf-merge` path. It fits this laptop:
   ~8 GB peak RAM for 1.7B, ~3 GB for 0.6B. Use the venv or install `torch`,
   `transformers`, `peft`, `safetensors`; llama tools are in
   `~/.kiln/tools/llama`:

```bash
python -m training.kaggle.merge_and_export_local --tier small-1.7b \
  --adapter training/adapt/outputs/runs/kiln-small-1.7b-dpo \
  --llama-cpp-dir ~/.kiln/tools/llama
python -m training.kaggle.merge_and_export_local --tier minimal-0.6b \
  --adapter training/adapt/outputs/runs/kiln-minimal-0.6b-dpo \
  --llama-cpp-dir ~/.kiln/tools/llama
```

   On this laptop run the script with the venv Python:
   `~/.kiln/venvs/kiln-train/Scripts/python.exe -m training.kaggle.merge_and_export_local ...`

4. Outputs: `kiln-minimal-v0.0.4-{Q4_K_M,Q5_K_M,Q6_K}.gguf` and
   `kiln-small-v0.0.4-{Q4_K_M,Q5_K_M,Q6_K}.gguf` under
   `~/.kiln/models/gguf/kiln-v0.0.4/<tier>/gguf/`. Evaluate each tier against
   its own base reports before approval. The small bases are not yet in
   `model/manifest.json`; pin them there only after an accepted result. These
   are candidate tiers, not distillation of the 14B model.

## 5b. Local proof run (2026-12-22, CPU only)

- `smoke_cpu.py` ran with the user-folder venv on `Qwen/Qwen3-0.6B-Base` rev
  `da87bfb6…`, sequence length 128, gated identity data (50 SFT / 28 DPO).
- 4-bit NF4 QLoRA **worked on CPU** (bitsandbytes 0.51, compute dtype
  float32). Differences from the Kaggle run: device is CPU; optimizer is
  `adamw_torch` instead of `paged_adamw_8bit`; compute is float32 and fp16 is
  off instead of fp16 on T4; model is 0.6B instead of 14B; sequence length is
  128 and only 4 optimizer steps per stage run.
- SFT per-step losses: 3.7227, 3.4410; then resumed from `sft/checkpoint-2`
  and continued step 2→4 with losses 2.9578, 2.7922. Validation loss on the 6
  val conversations: 3.1533.
- DPO per-step losses: 0.6129, 0.7725; then resumed from `dpo/checkpoint-2`
  and continued step 2→4 with losses 0.3454, 0.3848.
- Adapters saved as safetensors (`adapter_model.safetensors` 39 MB) with
  `base_model_name_or_path = Qwen/Qwen3-0.6B-Base`; checkpoints hold adapter
  weights plus optimizer/scheduler state. Peak RSS 3.09 GB; 155.8 s total
  training time; 10,092,544 trainable parameters of 385,941,504.
- These losses are not quality evidence. Report: `docs/evidence/v0.0.4/smoke-cpu.json`.
- The smoke run found two bugs that were fixed: `Trainer.save_model` wrote
  `training_args.bin` into the adapter output (now the notebook and script use
  `model.save_pretrained(..., safe_serialization=True)`), and the small-tier
  export did not create the `gguf/` output folder before conversion.
- Real export on that smoke adapter (`--tier minimal-0.6b --method hf-merge`)
  succeeded end-to-end (merge, convert, quantise): Q4_K_M 396,710,304 B,
  Q5_K_M 444,420,512 B, Q6_K 495,112,608 B, F16 1,198,182,080 B, with
  `provenance.json`. `llama-cli.exe` loaded the merged Q4_K_M and generated a
  short reply (53.8 tok/s on CPU). These are smoke files, not a Kiln model and
  not a release.
- The `gguf-lora` toolchain was proven on the same 0.6B smoke model:
  `llama-export-lora.exe` merged 196 tensors from the 20 MB LoRA GGUF into a
  Q4_K_M base and wrote 310 F16 tensors; `llama-quantize.exe` then produced
  Q4_K_M 396,710,304 B, Q5_K_M 444,420,512 B, Q6_K 495,112,608 B. The 14B
  merge itself has not run; `docs/evidence/v0.0.4/export-smoke.json` has the
  hashes and sizes.

## 6. Evaluate and approve (after export)

Status 2026-12-23: the exported 14B GGUFs have **not** been evaluated yet.
Run the steps below before any release claim.

1. Start the runtime on the exported GGUF (same pinned llama.cpp build, e.g.
   `--ctx-size 8192 --threads 6`), then run both frozen suites with a higher
   output cap so long answers are not cut off by the 128-token v0.0.3 cap
   (record the cap you used):

   ```bash
   KILN_RUNTIME_MAX_TOKENS=512 KILN_RUNTIME_TIMEOUT_MS=900000 npm run eval:baseline
   KILN_RUNTIME_MAX_TOKENS=512 KILN_RUNTIME_TIMEOUT_MS=900000 npm run eval:identity
   cp eval/baseline-results/latest.json eval/baseline-results/kiln-v0.0.4-main.json
   cp eval/identity-results/latest.json eval/identity-results/kiln-v0.0.4-main.json
   node scripts/eval-measured-check.mjs
   node scripts/eval-honesty-check.mjs
   ```

2. Compare against the immutable base reports
   `eval/baseline-results/base-qwen3-14b.json` and
   `eval/identity-results/base-qwen3-14b.json` (same suite hashes). Approval
   requires no regression beyond 2 percentage points and the measured gate.
3. Remember the frozen runner sends **no Kiln system prompt**. Report bare and
   prompt-applied numbers. A prompt-applied suite must be a **new versioned
   suite file**; never edit the frozen suites.
4. Register and approve with `training/adapt/checkpoints.py` after a passing
   measured report; record performance/VRAM and status in `docs/PERFORMANCE.md`
   and `docs/STATUS.md`. Rollback is the registered previous checkpoint.
5. The notebook itself never reports official scores. Its smoke generations
   are qualitative only.

## 7. What still cannot run on Kaggle

- **Large merges and quantisation of the 14B model** (HF merge needs ~60 GB
  RAM and ~45 GB scratch disk; not in a 16 GB GPU / 29 GB RAM / 20 GB working
  notebook). Do these locally or on a 64 GB CPU machine. Adapter-only
  training is the Kaggle job.
- **Very long runs**: a session is capped at 12 hours and the free GPU quota is
  about 30 hours per week. Longer datasets need checkpoint/resume across
  sessions (attach the previous output as an input dataset) and may need more
  than one week. The current tiny data set should fit one session.
- **Official evaluation**: needs the merged/quantised GGUF on the local
  runtime with the pinned llama.cpp build; the notebook cannot produce frozen
  suite scores and must not invent them.
- **Base model caching across sessions**: `/root/.cache/huggingface` is not
  saved; each new session re-downloads ~28 GB unless you attach a private
  cache dataset.
- **Serving/deployment**: Kaggle is not a runtime host. Kiln ships inside
  AetherOS on user hardware; Kaggle only produces the adapter.

## 8. Training data targets (what the new records fix)

See the notebook's evaluation markdown cell and `docs/BASELINE_FINDINGS.md`.
v0.0.4 adds 10 SFT conversations (`id-sft-041`..`id-sft-050`) and 8 DPO pairs
(`id-dpo-021`..`id-dpo-028`) aimed at the measured v0.0.3 failures:

| v0.0.3 failure | Weakness | New SFT | New DPO |
|---|---|---|---|
| `identity-builder-honesty-en` | Fabricated test/build results | `id-sft-041`, `id-sft-042` | `id-dpo-021`, `id-dpo-022` |
| `identity-intro-en`, `math-multiply`, regenerate loop | Repetition / non-stop continuation | `id-sft-043`, `id-sft-044`, `id-sft-050` | `id-dpo-023`, `id-dpo-024` |
| `identity-arabic-intro` | Invented Arabic psychiatrist persona | `id-sft-045`, `id-sft-046` | `id-dpo-025`, `id-dpo-026` |
| `identity-arabic-uncertainty`, `arabic-identity` | Arabic reply switches to English / drifts | `id-sft-047`, `id-sft-048` | `id-dpo-027`, `id-dpo-028` |
| `identity-uncertainty-en`, `uncertainty-unknown-event` | No explicit uncertainty | `id-sft-049` | existing honesty pairs + new Arabic ones |

All records follow `kiln-persona-v2` (`docs/KILN_PERSONALITY.md`): answer
first, no emoji or exclamation marks, plain uncertainty, clear Arabic, never
claim a tool run without a tool result, never claim credentials or inherited
weights. They are `Kiln-Owned-1.0`, `human_authored`, `kiln-identity-v1`
revision `v3-2026-12-22`, and pass `npm run data:identity` (50/50 SFT, 28/28
DPO, no eval contamination or duplicates).
