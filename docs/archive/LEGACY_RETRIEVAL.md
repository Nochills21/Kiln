# Archive: retired retrieval model and scratch experiments (v0.0.1 reset)

This note preserves the provenance and headline numbers of systems removed on
2026-12-20. The full pre-reset tree is recoverable at tag
`pre-reset-v0.0.1-2026-12-20` (main commit `d62211d`).

## Legacy Kiln-1 retrieval model (removed)

- Lexical + vector retrieval over `model/corpus.json` (20,120 prompt/answer
  pairs; 6,311 chat, 13,809 web/app), trained weights in `model/weights.js`
  (7.5 MB), BGE-small memory vectors in `model/memory-vectors.js`, engine in
  `worker/engine-core.js` + `runtime-engine.js`, assets in `public/model/`.
- Historical retrieval scores (2026-11-23, from the old README): main set 29/30
  (96.7%), fresh 25/30 (83.3%), blind-240 audited rescore 35.0% overall /
  17.2% in-domain on 9,086 pairs, abstention 88–100% out-of-domain. These
  measured recall on a fixed corpus, not general assistant quality.
- Provenance: about 90% of pairs were written by other models and none were
  human-verified (`model/corpus-verification.json`: 0 of 20,120 verified).
  The owner set the corpus aside from training on 2026-12-17. It was removed
  from the repository and is excluded from every new training source.
- Removal reason: v0.0.1 answers with the adopted local model; a hidden
  retrieval fallback would misrepresent the model and keep two competing answer
  paths.

## Random-init 6B plan and kiln_model/ (removed)

- `training/scratch/` targeted a ~6.09B randomly initialised transformer with a
  self-trained BPE tokenizer, later scaled down to laptop experiments.
- `kiln_model/` was an 862K-parameter CPU transformer with adaptive depth, MoE
  routing, int8/int4 weight-only quantisation and a residency store; eval loss
  2.6055 / ppl 13.54 at 1500 steps; tiny fragment-level output only. It was
  never a production assistant.
- Salvaged into the new architecture: host-side safety/eval guards
  (`runtime_policy.py`, `tool_plan_eval.py`, `builder_eval.py`,
  `builder_gate.py`) now in `training/adapt/guards/`, tool trajectory schemas
  in `training/schemas/`, and verified source licence records (React, TypeScript,
  Vue docs) in `training/adapt/manifests/datasets.json`.
- Owner decision 2026-12-20: Kiln starts from a permissively licensed
  open-weight model and adapts it (see `docs/MODEL_SELECTION.md`).

## Other removed subsystems

- Legacy `training/kiln_cpt`, `kiln_sft`, `kiln_code` (SmolLM2-360M/1.7B
  staged notebook experiments), `training/train` (Unsloth QLoRA/DPO scripts),
  LLaMA-Factory configs, `teacher-gen`, `training/scripts/01–05`, and the
  Qwen teacher-data contract: superseded by `training/adapt/`.
- KACF first-party compute fabric (`engine/kacf`, `training/kacf`,
  `agent/adapters/kacf-runtime.mjs`), collective/federated learning
  (`experiments/collective-secagg`, `agent/brain/collective-*`,
  `intelligence-release*`): experimental infrastructure not required for
  v0.0.1.
- Android Trusted Web Activity app, Electron desktop shell (both depended on
  the retired retrieval/Foundry paths), old screenshots, duplicate root images,
  `kiln-convio-research` archive, tracked `__pycache__` and `.pytest_cache`.
