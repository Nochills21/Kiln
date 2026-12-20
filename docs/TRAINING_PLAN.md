# Kiln training plan

Kiln adopts Qwen3-14B (Apache-2.0, revision `40c0698…`) and adapts it in
controlled stages. Nothing starts from random weights. Every dataset and
checkpoint is reproducible and traceable.

## Stage 0 — Base integration

1. `npm run model:verify` confirms the pinned safetensors files and tokenizer
   (`model/manifest.json`, 18 files, SHA-256 each).
2. `npm run model:working-copy` creates a separate working copy; the source
   directory is immutable.
3. Keep the original tokenizer with the inherited weights. Changing the
   vocabulary requires resizing and retraining the embedding and output layers,
   which is out of scope for v0.0.1.
4. No pickle-style checkpoints are loaded; safetensors/GGUF only.
5. Local load/generation check: `npm run runtime:doctor`, `npm run runtime:serve`,
   then a chat turn or `node eval/run-baseline.mjs`.

## Stage 1 — Baseline evaluation (before any training)

Run `eval/run-baseline.mjs` on the unmodified base and store the report under
`eval/baseline-results/qwen3-14b-base.json`. The suite
(`eval/baseline-suite.json`, 24 tasks) covers chat, multi-turn memory,
instruction following, English and Arabic, math and logic, reasoning, coding,
debugging, website and app creation, tool planning and uncertainty. Every later
checkpoint is compared with these scores using the same suite and hash.

Status: runner and suite implemented; **not measured** (no GPU, model not
downloaded on this machine). No score is recorded or implied.

## Stage 2 — Continued pretraining (CPT)

Goal: strengthen domain knowledge and style while keeping general ability.
- Method: LoRA continued pretraining on curated text (`train_cpt.py`), with a
  held-out validation split evaluated every save interval.
- Data domains: general knowledge, conversational language, programming,
  mathematics and science, reasoning, English/Arabic, web and app development.
- Data must pass `training/adapt/gates.py` (licence allowlist, provenance,
  duplicate and near-duplicate removal, secret/PII scan, eval contamination
  check) and come from approved entries in
  `training/adapt/manifests/datasets.json`.
- The retired 20,120-pair retrieval corpus is excluded: it was mostly
  model-generated and unreviewed. Do not bulk-import it.
- Original training data cannot be extracted from model weights, and fine-tuning
  does not erase upstream knowledge. Targeted knowledge removal, if ever
  required, is a separate unlearning project with its own evaluation.

## Stage 3 — Supervised fine-tuning (SFT)

Goal: teach Kiln to behave as a capable, honest assistant and builder.
- Method: QLoRA SFT (`train_sft.py`, TRL `SFTTrainer`, `assistant_only_loss`).
- Data: complete multi-turn conversations, follow-ups and contextual references,
  clear explanations, instruction following, coding and debugging, complex
  problem solving, website/app building, tool use, error recovery, appropriate
  uncertainty and refusal.
- Preparation: `prepare_sft.py` validates roles, final assistant turn and marks
  `train_on: ["assistant"]`. Quality matters more than size.
- Builder/tool trajectories: validated action schemas, observations masked from
  loss, recovery links to failed steps. Host-side guards in
  `training/adapt/guards/` validate trajectories and runtime policy.

## Stage 4 — Personality and identity

Personality is implemented twice: a runtime system prompt
(`intelligence/personality.mjs`, specified in `docs/KILN_PERSONALITY.md`) and
curated SFT/DPO examples that demonstrate the voice. Personality must not
undermine accuracy, reasoning or honesty.

## Stage 5 — Preference optimisation (DPO)

- Method: `train_dpo.py` (`DPOTrainer`, LoRA/QLoRA) on prepared pairs from
  `prepare_dpo.py`.
- Accepted evidence: recorded human preference, or a verified executable outcome
  (`verified_test`) that records the task, repository context, proposed change,
  test results and final outcome. A model-generated score is never accepted as
  approval.
- Never reward code because it looks plausible.

## Stage 6 — Evaluation, promotion and rollback

- Evaluate every candidate on the frozen baseline suite and regression sets.
- Register with `python -m training.adapt.checkpoints register`.
- Approve only with `approve_checkpoint`: measured report, gate passed, overall
  within the regression tolerance of the baseline. `rollback` restores the
  previous active checkpoint.
- Self-improvement loop (planned, not automatic): identify weakness → propose
  correction → curated dataset/training change → independent evaluation →
  regression tests → approval → checkpoint with rollback. Kiln never modifies
  production weights or approves its own data.

## Stage 7 — Distillation and smaller models (later)

Apache-2.0 permits using Qwen3-14B outputs as a teacher for a smaller Kiln
model; the distilled model still carries Apache-2.0 notices. Target: a smaller
model for 8 GB laptops (candidate Qwen3.5-4B class or a distilled model). Not
started in v0.0.1.

## Hardware and status

Trainers default to QLoRA on a CUDA GPU (roughly 8.5–12 GB VRAM for
Qwen3-14B). This machine has no GPU: pipeline tests, gates and `--dry-run`
plans are verified; real training runs and their metrics are **not run**.
