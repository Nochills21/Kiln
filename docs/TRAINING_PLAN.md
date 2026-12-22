# Kiln training plan

Kiln starts from `Qwen/Qwen3-14B-Base` (Apache-2.0, revision
`0b0bd3732e2c374d483664439ea334928b65f304`), not an instruction-tuned model,
and adapts it in controlled stages. Nothing starts from random weights. Every
dataset and checkpoint is reproducible and traceable. **No Kiln-trained weights
exist yet**: this laptop has no CUDA GPU, so v0.0.4 training is prepared for
Kaggle's free T4 (`training/kaggle/kiln_sft_dpo.ipynb`, not run on Kaggle yet).
The training loop and the 0.6B export path were smoke-tested locally on CPU on
2026-12-22 (`training/kaggle/smoke_cpu.py`; evidence in
`docs/evidence/v0.0.4/`). Merge and export run locally from the user-folder
virtualenv `~/.kiln/venvs/kiln-train`; llama.cpp scripts and a locally built
`llama-export-lora.exe` are in `~/.kiln/tools/llama`.

## Stage 0 — Base integration

1. `npm run model:verify` confirms the pinned safetensors and tokenizer
   (`model/manifest.json`, 18 files with SHA-256).
2. `npm run model:working-copy` creates the separate writable working copy.
3. Keep the original Qwen tokenizer; no vocabulary resizing.
4. Only safetensors/GGUF are loaded; pickle checkpoints are refused.
5. `npm run runtime:doctor`, then `npm run runtime:serve` after
   `npm run model:fetch-gguf`.

## Stage 1 — Baseline evaluation (before training)

`eval/run-baseline.mjs` runs the frozen 24-task `eval/baseline-suite.json`
(English, Arabic, math, reasoning, coding, debugging, building, tools,
uncertainty) against the unmodified base. Save the report as
`eval/baseline-results/base-qwen3-14b.json` and keep it immutable. A separate
12-task `eval/identity-suite.json` measures Kiln identity from `kiln-persona-v2`.

Current records: the measured v0.0.3 base reports are immutable in
`eval/baseline-results/base-qwen3-14b.json` (20/24) and
`eval/identity-results/base-qwen3-14b.json` (7/12); `latest.json` is the last
run (128-token cap, CPU-only). See `docs/BASELINE_FINDINGS.md`. No scores are
invented.

## Stage 2 — Data preparation

- Registry: `training/adapt/manifests/datasets.json` (licence, provenance,
  domains, approval status).
- Gates: `training/adapt/gates.py` enforces licence allow-list, reviewed
  provenance, consent for user data, deduplication, secret/PII scanning and
  evaluation contamination checks.
- Identity datasets (own-authored, `Kiln-Owned-1.0`, `human_authored`):
  - `training/adapt/data/identity/kiln_identity_sft.jsonl` — 50 multi-turn
    conversations (44 train / 6 validation), English and Arabic, covering
    introduction, boundaries, criticism, debugging, ambiguity, uncertainty,
    teaching, web apps, maths, programming and software building. Revision
    `v3-2026-12-22` adds `id-sft-041`..`050` targeting the measured v0.0.3
    weaknesses: fabricated test results, repetition loops, invented Arabic
    persona and Arabic switching to English.
  - `training/adapt/data/identity/kiln_identity_dpo.jsonl` — 28 reviewed
    chosen/rejected preference pairs (English and Arabic) for honesty,
    concision, verification, debugging and Kiln identity, including
    `id-dpo-021`..`028` for the same weaknesses.
- Prep commands:

```bash
npm run data:identity
# writes training/adapt/outputs/identity/{sft,dpo}.jsonl + manifests
```

- Additional domains needed before real training: general conversation,
  instruction following, math/science, multi-language coding, debugging, web
  and app building, architecture, tool use and teaching. All must enter
  through the same registry and gates. No bulk import of retired corpora or
  unreviewed teacher output.

## Stage 3 — Continued pretraining (CPT) decision

CPT is **deferred and not justified yet**. The current curated corpus is small
and targeted at identity/behaviour; SFT plus DPO is the right first step.
Revisit CPT only when there is a large, licensed, reviewed domain corpus and
evaluation shows capability gaps. `training/adapt/train_cpt.py --dry-run`
validates the configuration only.

## Stage 4 — Supervised fine-tuning (QLoRA SFT)

Config: `training/adapt/configs/qwen3-14b-lora.json` (`kilnModel:
kiln-v0.0.2`, base id/revision pinned, QLoRA r=16, alpha=32, assistant-only
loss, 4-bit NF4, bf16, resumable checkpoints).

Dry-run check:

```bash
python -m training.adapt.train_sft --data training/adapt/outputs/identity/sft.jsonl --output training/adapt/outputs/runs/kiln-sft --dry-run
```

Real run, prepared for **Kaggle's free T4** (`training/kaggle/kiln_sft_dpo.ipynb`,
not run yet): one 16 GB T4, 4-bit NF4 QLoRA, fp16 compute (T4 has no bf16),
gradient checkpointing, max sequence 1024, batch 1 x accumulation 8, loss
logged every step, adapter-only checkpoints every few steps under
`/kaggle/working`, automatic resume, then DPO on the SFT adapter in the same
notebook. Tier settings are in `training/kaggle/tiers.json`; exact steps are in
`training/kaggle/README.md`. Estimated on one T4: SFT 15–45 min, DPO 10–30 min,
peak VRAM ~11–14 GB (estimates, not measured).

Smoke proof (2026-12-22, CPU, not a quality result): `smoke_cpu.py` ran the same
helpers, LoRA settings, Trainer/DPOTrainer path, checkpoint save and resume on
`Qwen/Qwen3-0.6B-Base` at sequence length 128. 4-bit NF4 QLoRA worked on CPU,
but the optimizer was `adamw_torch` and compute was float32 (no CUDA paged
optimizer or fp16). SFT step 2→4 resumed with losses 3.7227, 3.4410, 2.9578,
2.7922 (val 3.1533); DPO step 2→4 resumed with losses 0.6129, 0.7725, 0.3454,
0.3848; adapters are safetensors only. The smoke run also caught two script
bugs (a pickle `training_args.bin` in the adapter folder and a missing `gguf/`
output folder), both fixed.

What cannot run on Kaggle: the full 14B merge and quantisation (about 60 GB RAM,
~45 GB disk), runs longer than the 12 h session cap or the ~30 h weekly quota,
and official frozen-suite evaluation. The notebook output is an adapter only.

Fallback on a CUDA machine with the repository trainer (bf16):

```bash
pip install torch transformers peft trl bitsandbytes datasets accelerate
python -m training.adapt.train_sft --data training/adapt/outputs/identity/sft.jsonl --output training/adapt/outputs/runs/kiln-sft
```

## Stage 5 — Preference optimisation (DPO)

`training/adapt/prepare_dpo.py` produces `{"prompt", "chosen", "rejected"}`
pairs; `training/adapt/train_dpo.py` uses the SFT adapter with a DPO beta of
0.1 (config already includes the DPO section).

```bash
python -m training.adapt.train_dpo --data training/adapt/outputs/identity/dpo.jsonl --config training/adapt/configs/qwen3-14b-lora.json --output training/adapt/outputs/runs/kiln-dpo --dry-run
```

## Stage 6 — Merge, export and quantise

For v0.0.4 use `training/kaggle/merge_and_export_local.py` after downloading
the Kaggle adapter (`training/kaggle/README.md`):

```bash
python -m training.kaggle.merge_and_export_local --tier main-14b --adapter training/adapt/outputs/runs/kiln-dpo --dry-run
# main 14B low-RAM path (~12 GB RAM, ~60 GB disk; merges into ONE pinned Q4_K_M base -> F16 -> Q4/Q5/Q6)
python -m training.kaggle.merge_and_export_local --tier main-14b --adapter training/adapt/outputs/runs/kiln-dpo --method gguf-lora --llama-cpp-dir /path/to/llama.cpp
# main 14B high-RAM path (~60 GB RAM, ~45 GB disk) or small tiers 1.7B (~8 GB) / 0.6B (~3 GB)
python -m training.kaggle.merge_and_export_local --tier main-14b --adapter training/adapt/outputs/runs/kiln-dpo --method hf-merge --llama-cpp-dir /path/to/llama.cpp
```

A 14B LoRA cannot be applied to 1.7B / 0.6B bases; those tiers train their own
adapters with `KILN_TIER=small-1.7b` / `minimal-0.6b` and export with
`--tier small-1.7b --method hf-merge` / `--tier minimal-0.6b --method hf-merge`.

Export smoke proof (2026-12-22): the 0.6B `hf-merge` path ran end-to-end on
the smoke adapter and produced Q4_K_M 396,710,304 B, Q5_K_M 444,420,512 B,
Q6_K 495,112,608 B and F16 1,198,182,080 B. `convert_lora_to_gguf.py`,
`llama-export-lora` (built locally from llama.cpp b13549; release zips omit it)
and `llama-quantize.exe` also merged the smoke adapter into a Q4_K_M base and
requantised it; the merged file loaded in `llama-cli.exe`. Evidence:
`docs/evidence/v0.0.4/export-smoke.json`. These are smoke files, not releases.

- `training/adapt/merge_adapter.py` merges the PEFT adapter into the pinned
  base with `merge_and_unload`, saves safetensors and writes `provenance.json`.
- `training/adapt/export_gguf.py` converts the merged checkpoint to GGUF F16
  with llama.cpp `convert_hf_to_gguf.py`, then produces Q4_K_M, Q5_K_M and
  Q6_K with `llama-quantize` and writes `export-provenance.json`.

Dry-run plans (work without weights or GPU; exit 0 and print blockers):

```bash
python -m training.adapt.merge_adapter --adapter training/adapt/outputs/runs/kiln-sft --output training/adapt/outputs/runs/kiln-merged --dry-run
python -m training.adapt.export_gguf --merged training/adapt/outputs/runs/kiln-merged --output training/adapt/outputs/runs/kiln-gguf --dry-run
```

Real handoff (requires a CUDA machine, the merged checkpoint, and llama.cpp
with `convert_hf_to_gguf.py` and `llama-quantize`; `KILN_LLAMA_CPP_DIR` may point at a checkout):

```bash
python -m training.adapt.merge_adapter --adapter runs/kiln-dpo --output runs/kiln-merged
python -m training.adapt.export_gguf --merged runs/kiln-merged --output runs/kiln-gguf --quants Q4_K_M,Q5_K_M,Q6_K
```

## Stage 7 — Evaluation, approval and rollback

- Compare every candidate against the immutable base baseline and the previous
  accepted checkpoint using `eval/run-baseline.mjs` (same suites and hashes).
- Register with `training/adapt/checkpoints.py`; approval requires a measured,
  passing report with no regression beyond 2%. Rollback restores the previous
  active checkpoint.
- Never accept a checkpoint because training completed. Never store weights in Git.

## Stage 8 — Smaller tiers (planned)

No smaller tier has been trained, merged or measured yet. `tiers.json` pins
candidate Apache-2.0 bases (`Qwen/Qwen3-1.7B-Base` rev `ea980cb0…` for Kiln
Small, `Qwen/Qwen3-0.6B-Base` rev `da87bfb6…` for Kiln Minimal); the notebook
trains a separate adapter per tier on the same data, and local `hf-merge` export
fits this laptop (~8 GB / ~3 GB RAM). Distillation from an accepted 14B Kiln
checkpoint remains a later step after those weights exist and are evaluated.
For AetherOS the plan is to train both small adapters on Kaggle from the same
50 SFT / 28 DPO data and export them here: 0.6B smoke-export sizes are
396,710,304 B (Q4_K_M), 444,420,512 B (Q5_K_M) and 495,112,608 B (Q6_K) with
about 1–1.5 GB run RAM; 1.7B is estimated at ~1.1–1.4 GB per quant with about
2.5–3.5 GB run RAM (measure on export). No tier adapter is trained yet.
