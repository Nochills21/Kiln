# Kiln v0.0.4 training on Kaggle (Qwen3-14B-Base, QLoRA SFT + DPO)

Status: **prepared, not run yet.** There is no Kaggle account or GPU in this
environment, so no notebook run, adapter or score exists. Everything below is
a runnable plan and the exact commands. Weights and adapters never enter Git.

Files:

| File | Purpose |
|---|---|
| `kiln_sft_dpo.ipynb` | Kaggle notebook: gates data, QLoRA SFT, DPO on the SFT adapter, resumable checkpoints, loss logs, adapter zip. |
| `kiln_kaggle_common.py` | Pure-stdlib helpers shared by the notebook and local scripts (ChatML tokenization with assistant-only labels, DPO rows, checkpoints, data index). |
| `prepare_kaggle_data.py` | Local builder for the Kaggle dataset folder (text and JSON only, no weights). |
| `tiers.json` | Pinned base ids/revisions and training settings for `main-14b`, `small-1.7b` (Kiln Small) and `minimal-0.6b` (Kiln Minimal). |
| `merge_and_export_local.py` | Local merge + GGUF export (Q4_K_M, Q5_K_M, Q6_K) for the main and low-RAM tiers; dry-run works without a GPU stack. |
| `tests/test_kaggle_helpers.py` | CPU unit tests for the helpers, tier pins, data targets and export plans. |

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
English + Arabic) and 28 DPO pairs. Re-run the gates and build the Kaggle
dataset folder:

```bash
npm run data:identity
python training/kaggle/prepare_kaggle_data.py --kaggle-user <your-kaggle-username>
```

This writes `training/kaggle/dist/kiln-v004-data/` with the raw and prepared
identity data, `training/adapt` scripts, `model/manifest.json` and notices,
both frozen eval suites, `training/kaggle` helpers, `data-index.json` and a
`dataset-metadata.json` (id `<user>/kiln-v004-data`). It copies no weights,
adapters or GGUFs and refuses weight-like files.

Upload it as a **Kaggle Dataset** named `kiln-v004-data`:

- UI: Kaggle → Datasets → New Dataset → upload the folder (or a zip of it).
- CLI (optional): `pip install kaggle`, put `~/.kaggle/kaggle.json`, then
  `kaggle datasets create -p training/kaggle/dist/kiln-v004-data`.

Keep the dataset **private** if you add anything else; this revision only has
repo text and data. In the notebook add it via **Add Input → Datasets**. The
notebook finds it under `/kaggle/input/kiln-v004-data` or any
`/kaggle/input/*/training/kaggle/tiers.json`; you can also set
`KILN_DATA_ROOT`.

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
- SFT: batch 1 × accumulation 8, max sequence 1024, 2 epochs (tiers.json),
  logs loss **every step**, computes validation loss on the 6 val
  conversations, saves `checkpoint-*` every 3 steps and the adapter;
- DPO on top of that SFT adapter: beta 0.1, lr 5e-6, prompt max 512, max
  sequence 1024, 1 epoch, logs loss every step, saves every 2 steps. The
  reference is TRL's PEFT default (the pinned base with the adapter disabled),
  so both models fit one 16 GB card with no second weight copy;
- resumes automatically from the newest `checkpoint-*` in `/kaggle/working`
  or from a previous output attached under `/kaggle/input` (set
  `KILN_RESUME_ROOT` to a path inside the attached output if wanted);
- runs three non-scoring smoke generations, writes `training-summary.json`
  (config, data hashes, measured times and peak VRAM) and creates
  `/kaggle/working/kiln-v0.0.4-adapter.zip`.

### Expected runtime and memory (estimates, not measured here)

The data is small (50 SFT conversations, 28 DPO pairs), so the run fits one
session easily. Estimates for the `main-14b` tier on one T4:

| Stage | Expected time | Expected peak memory |
|---|---|---|
| pip install | 2–5 min | — |
| base model download (first time each session, ~28 GB) + 4-bit load | 10–30 min | host RAM ~8–12 GB |
| SFT (44 train conversations, ≤1024 tokens, batch 1 × accum 8, 2 epochs) | 15–45 min | ~11–14 GB VRAM of 16 GB |
| DPO (28 pairs, batch 1 × accum 8, 1 epoch) | 10–30 min | ~11–14 GB VRAM of 16 GB |
| validation pass + smoke generations + zip | 2–5 min | same |

Total on-GPU time is expected under about 1.5–2 hours of the ~30 h weekly
quota. Host RAM stays well below 29 GB. Saved disk is small: the final
adapter is about 0.1–0.3 GB; checkpoints are adapter-only too, so
`/kaggle/working` stays under ~2 GB (limit 20 GB). The notebook records the
real elapsed time and `torch.cuda.max_memory_allocated()` in
`training-summary.json`; these estimates are not results.

If you hit CUDA out-of-memory: lower `maxSeqLength` for both stages to 768 or
512 in a private copy of `tiers.json`, keep batch size 1, and make sure only
one T4 is visible (`CUDA_VISIBLE_DEVICES=0` is set). Do not enable evaluation
batching on the training model.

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

This converts the adapter to GGUF LoRA and merges it into each pinned base
GGUF variant (the same weights family as `model/manifest.json`):

1. You need llama.cpp tools that ship `convert_lora_to_gguf.py`,
   `llama-export-lora` and `llama-quantize`. The minimal local runtime folder
   has `llama-quantize.exe` only; install a llama.cpp release that includes
   `llama-export-lora`, and point `--llama-cpp-dir` (or `KILN_LLAMA_CPP_DIR`)
   at a llama.cpp checkout with `convert_lora_to_gguf.py`.
2. Pinned base GGUFs in `~/.kiln/models/gguf/`:
   - `Qwen3-14B-Base.Q4_K_M.gguf` already present (sha256 `30d27f52…`);
   - `Qwen3-14B-Base.Q5_K_M.gguf` (10,514,570,048 bytes, sha256
     `c9143fd81a523df7462e28363be0c29d3a7cbc6c0efca2677a59b89f8810820d`) and
     `Qwen3-14B-Base.Q6_K.gguf` (12,121,937,728 bytes, sha256
     `5fea42ca9c8e83273e34744efb9a1eb121e212e125acf8565243d838fcd9bacf`):
     download these from `mradermacher/Qwen3-14B-Base-GGUF` at revision
     `7c835dd1a0c22634be5569f4d583279c7eb9cae0` and verify the sha256.
3. Run:

```bash
python -m training.kaggle.merge_and_export_local --tier main-14b \
  --adapter training/adapt/outputs/runs/kiln-dpo --method gguf-lora \
  --llama-cpp-dir /path/to/llama.cpp
```

Outputs: `kiln-v0.0.4-Q4_K_M.gguf`, `kiln-v0.0.4-Q5_K_M.gguf`,
`kiln-v0.0.4-Q6_K.gguf`. Merging into a quantised base costs a little
accuracy against merging F16 then quantising; compare with the frozen suites
before approval.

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

### Low-RAM tiers: Kiln Small 1.7B and Kiln Minimal 0.6B

A 14B LoRA cannot be applied to 1.7B or 0.6B: the tensor shapes are
different. These are separate adapters trained from the same gated data.

1. Train each tier with the same notebook: set `KILN_TIER=small-1.7b` or
   `KILN_TIER=minimal-0.6b` (pinned bases in `tiers.json`). These runs are
   much faster and smaller; they fit a T4 easily (and may fit CPU QLoRA only
   very slowly).
2. Download the adapter into
   `training/adapt/outputs/runs/kiln-small-1.7b-dpo` (or
   `kiln-minimal-0.6b-dpo`).
3. Locally merge and export with the `hf-merge` path. It fits this laptop:
   ~8 GB peak RAM for 1.7B, ~3 GB for 0.6B. It needs `pip install torch
   transformers peft safetensors` and a llama.cpp checkout with
   `convert_hf_to_gguf.py` plus `llama-quantize`:

```bash
python -m training.kaggle.merge_and_export_local --tier small-1.7b \
  --adapter training/adapt/outputs/runs/kiln-small-1.7b-dpo \
  --llama-cpp-dir /path/to/llama.cpp
python -m training.kaggle.merge_and_export_local --tier minimal-0.6b \
  --adapter training/adapt/outputs/runs/kiln-minimal-0.6b-dpo \
  --llama-cpp-dir /path/to/llama.cpp
```

Outputs: `kiln-small-v0.0.4-Q4_K_M.gguf` / `kiln-minimal-v0.0.4-Q4_K_M.gguf`
and the Q5_K_M / Q6_K variants. These are candidate tiers until evaluated and
approved; they are not distillation of the 14B model.

## 6. Evaluate and approve (after export)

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
