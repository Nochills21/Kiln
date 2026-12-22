# Kiln training plan

Kiln starts from `Qwen/Qwen3-14B-Base` (Apache-2.0, revision
`0b0bd3732e2c374d483664439ea334928b65f304`), not an instruction-tuned model,
and adapts it in controlled stages. Nothing starts from random weights. Every
dataset and checkpoint is reproducible and traceable. **No Kiln-trained weights
exist yet**: training, merging and export are blocked by missing CUDA hardware
and missing llama.cpp tools on the current machine.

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

Current records: `eval/baseline-results/latest.json` and
`eval/identity-results/latest.json` are both `status: "not_run"` with reason
`runtime_unreachable` (model/runtime absent). No scores are invented.

## Stage 2 — Data preparation

- Registry: `training/adapt/manifests/datasets.json` (licence, provenance,
  domains, approval status).
- Gates: `training/adapt/gates.py` enforces licence allow-list, reviewed
  provenance, consent for user data, deduplication, secret/PII scanning and
  evaluation contamination checks.
- Identity datasets (own-authored, `Kiln-Owned-1.0`, `human_authored`):
  - `training/adapt/data/identity/kiln_identity_sft.jsonl` — 40 multi-turn
    conversations (36 train / 4 validation), English and Arabic, covering
    introduction, boundaries, criticism, debugging, ambiguity, uncertainty,
    teaching, web apps, maths, programming and software building.
  - `training/adapt/data/identity/kiln_identity_dpo.jsonl` — 20 reviewed
    chosen/rejected preference pairs (English and Arabic) for honesty,
    concision, verification, debugging and Kiln identity.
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

Real run (CUDA GPU required; ~10–16 GB VRAM for QLoRA 14B, not measured here):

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

## Stage 6 — Merge, export and quantise (new)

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

After an accepted Kiln checkpoint exists, distil into smaller Qwen3 dense
models (Kiln Small, Kiln Minimal) and evaluate identity plus capability suites.
No smaller tier has been trained or measured yet.
