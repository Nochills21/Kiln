# Qwen teacher data pipeline — Foundry contract

## Purpose

Kiln Foundry is a randomly initialized first-party language model. Qwen is permitted only to generate candidate training examples. The Foundry model, tokenizer, inference runtime, and checkpoints remain Kiln-owned and are trained independently.

This document defines how Claude should add the offline Qwen generation harness. The validation/import layer already exists in `schemas/teacher_data.py`, `prepare_corpus.py`, and `prepare_sft.py`; the generation harness itself is not yet implemented.

## Separation of responsibilities

| Component | May use Qwen? | Responsibility |
|---|---|---|
| Offline candidate-generation job | Yes | Produce candidate documents/conversations and immutable generation manifests |
| Human-review workflow | May display outputs | Review factuality, source support, quality, privacy, rights, duplicates, and eval contamination |
| Foundry corpus/SFT importers | No model calls | Validate reviewed JSONL and produce train/validation files |
| Tokenizer training | No | Train Kiln's own tokenizer from the approved training split |
| Foundry pretraining/SFT | No | Train only from Kiln's own random-init checkpoint |
| Worker/chat/desktop/local agent inference | No | Run the current runtime/model only; no Qwen fallback or dependency |

A Qwen API key or local Qwen server must never be required to build or run Kiln after training. It must never be accessed by a Worker route.

## Required generation metadata

Every candidate must record:

- Qwen provider and exact model identifier.
- Immutable model revision, local quantization/build identifier, or provider revision.
- Unique generation run ID and generation timestamp.
- SHA-256 of the exact prompt template and a hash/version of generation settings.
- Source/evidence references supplied to Qwen.
- Raw response ID or immutable candidate ID.
- Output-use rights review reference. Do not infer this from the model-weight license.

Every candidate must use the provenance value `qwen_teacher_generated_reviewed` only after it has passed human review. Raw/unreviewed candidates must use a separate staging schema and must never be placed in the approved import file.

## Human approval requirements

A reviewer must explicitly set `human_review.decision = "approved"`, identify the reviewer and timestamp, and set every required check to `true`:

- `factuality`
- `source_support`
- `quality`
- `privacy`
- `rights`
- `deduplication`
- `eval_contamination`

Each candidate must also have at least one evidence reference and a non-empty `license_review_reference`. The training importer requires `license_reviewed: true` and a non-empty `license` identifier. If the actual right to use a generated output is uncertain, the candidate remains rejected.

Automatic scoring, a second Qwen critique, or a pass from another model is not human approval. Keep rejected candidates and rejection reasons in a separate audit file; do not silently erase evidence of filtering.

## Import gates

The Foundry importers deny Qwen-generated rows by default. To import already reviewed rows, the operator must explicitly add:

```bash
--allow-reviewed-qwen-data
```

Pretraining documents use:

```bash
python -m training.scratch.prepare_corpus \
  --input training/data/foundry/qwen-reviewed-candidates.jsonl \
  --output-dir training/data/foundry/curated-qwen \
  --validation-fraction 0.02 --seed 1337 \
  --allow-reviewed-qwen-data
```

SFT conversations use:

```bash
python -m training.scratch.prepare_sft \
  --input training/data/foundry/sft/qwen-reviewed-conversations.jsonl \
  --tokenizer training/outputs/foundry/tokenizer/tokenizer.json \
  --config training/outputs/foundry/tokenizer/model_config.json \
  --output-dir training/data/foundry/sft/qwen-reviewed \
  --allow-reviewed-qwen-data
```

The flag only admits records that satisfy the full metadata and human-review contract. It does not connect to Qwen, call a provider, approve candidates, or bypass license/source validation.

## Generation harness requirements

Claude should implement the generator as a separately invokable tool under `training/`, with:

1. A provider-neutral Qwen client interface, explicit endpoint/model/revision, strict timeouts, bounded concurrency, and bounded retries.
2. Local environment or secret-manager credentials. Never print or persist API keys in logs, manifests, datasets, or source files.
3. Versioned domain-specific prompts and structured JSON outputs. Validate the response schema before writing raw candidates.
4. Evidence-first generation for factual records: Qwen receives approved source excerpts, and every factual candidate links to the exact source/evidence IDs.
5. Task-specific generation and evaluation for coding/building examples. Preserve task statements, executable tests, expected outputs, and test-run artifacts; do not accept code samples merely because they look plausible.
6. Immutable raw output storage, resumable run state, idempotency keys, exact prompt/config hashes, and per-batch accounting.
7. Automatic triage for malformed rows, secrets/PII, refusals, unsupported claims, exact and near duplicates, low-information content, source leakage, and contamination against frozen evaluation splits.
8. A human review/export step that writes the approved schema only after all required checks are recorded.
9. Per-domain and per-language quotas so a large quantity of generic Q&A cannot swamp Arabic, coding, reasoning, math, or builder coverage.
10. Tests for resume, retries, provider errors, schema failures, prompt hash stability, deduplication, contamination, rejected records, and no-secret logging.

Do not make the generation job a long-lived background process without an explicit operator command and a clear stop/cancellation path.

## Split integrity and evaluation

Freeze test/blind prompts and answers before candidate generation. Do not send held-out items to Qwen. Deduplicate at exact, normalized, and near-duplicate levels across all candidate runs. Group related candidates by underlying source, template, task family, and generation run before splitting; paraphrases of one source/task must not be split across train and evaluation.

Report source/provenance distribution, languages, domains, tokens, duplicates, near-duplicates, rejected rows/reasons, reviewer approvals, rights basis, and hashes. A training manifest must make the lineage of every admitted Qwen row auditable.

Synthetic data improves coverage only when it is correct and diverse. More teacher-generated rows do not automatically mean more capability. Keep independent human-authored benchmarks and hidden evaluations, and report their results separately from training-distribution metrics.
