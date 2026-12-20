# Kiln — engineering instructions

## Start here

1. Work on `main`. Do not create feature branches, stacked branches or PR chains
   unless the owner explicitly asks. `main` is the only active branch.
2. Read `README.md`, `docs/ARCHITECTURE.md`, `docs/STATUS.md` and this file.
3. Read the Brain through the CLI when you need prior decisions:
   `npm run brain -- list-pages`, `read-page base-model-qwen3-14b`,
   `read-root architecture`. Never hand-edit `brain/`.

## Non-negotiable strategy

- Kiln is built on the adopted, pinned open-weight base: **Qwen/Qwen3-14B-Base at
  revision `0b0bd3732e2c374d483664439ea334928b65f304`, Apache-2.0**
  (`model/manifest.json`). The previous random-initialisation 6B plan,
  `kiln_model/` and the legacy retrieval model are retired. Do not bring them
  back.
- Keep the upstream licence, notices and model card intact (`model/LICENSE`,
  `model/NOTICE`, `model/QWEN_MODEL_CARD.md`). Never claim Kiln created the
  inherited weights, architecture or tokenizer. Mark modified/derived files as
  changed.
- Do not switch base model, revision or tokenizer without updating
  `model/manifest.json`, `docs/MODEL_SELECTION.md`,
  `docs/MODEL_LICENSE_AUDIT.md`, `training/adapt/configs/` and the Brain.
- Weights are never committed to Git. Use `scripts/model-manager.mjs` for
  pinned downloads, SHA-256 verification, immutable source weights and separate
  working copies. Only `.safetensors`, `.gguf` and plain text/config files may
  be loaded; pickle-style checkpoints are refused.
- No hosted model fallback and no hidden cloud provider. Normal chat and agent
  calls go to the loopback Kiln runtime (`runtime/client.mjs`). Loopback only.
  When the runtime is unavailable, return a clear model-unavailable error.

## Architecture boundaries

- `model/` = checkpoint manifest, licence, notice, card. Nothing else.
- `runtime/` = local inference client, budgets, managed `llama-server`.
- `intelligence/` = personality prompt, conversation shaping, private memory.
- `training/adapt/` = data gates, CPT/SFT/DPO trainers, checkpoints. No
  random-init model code.
- `agent/` = host-owned planning, patching, verification and permissions. The
  model proposes actions; host policy enforces workspace boundaries, tool
  allowlists and approvals. Never weaken that to simplify a feature.
- `worker/` = app surface and deterministic page/app builder. It is not a
  training controller. Never put training, teacher generation or provider keys
  in Worker request handling.
- `eval/` = frozen suites and recorded results. Do not edit a frozen suite after
  its first recorded run; create a new version.

## Privacy and training data

- Private conversations and device memory never enter training or shared data
  by default. Any export needs explicit opt-in (`intelligence/memory.mjs`).
- Training data needs a source entry in `training/adapt/manifests/datasets.json`
  with a licence from the allowlist, provenance, dedup, secret/PII and
  eval-contamination checks (`training/adapt/gates.py`).
- Teacher-generated data needs `provenance: reviewed_teacher`, a recorded human
  review and an output-rights check. Never treat a model-generated score as
  human approval. Preference pairs need human preference or verified test
  outcomes.
- Checkpoints are promoted only with a measured evaluation report that passes
  the gate and does not regress against the frozen baseline; keep rollback.

## Quality bar

- Documentation must match implementation: separate implemented, tested,
  trained and planned. Never claim model quality from unit tests.
- Do not claim performance improvements without before/after measurements.
- Run the smallest relevant check. Report tests that could not run (no GPU, no
  runtime, no browser) explicitly.
- Use the Brain for durable decisions. Do not write pure implementation noise.
