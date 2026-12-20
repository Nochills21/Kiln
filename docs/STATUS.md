# Kiln implementation status

Updated: 2026-12-20 (v0.0.1 reset). This file separates what is implemented,
what is tested, what was measured and what is planned.

## Selected model and licence

- **Base:** Qwen/Qwen3-14B, revision `40c069824f4251a91eefaf281ebe4c544efd3e18`,
  Apache-2.0 (`model/manifest.json`, `docs/MODEL_LICENSE_AUDIT.md`).
- **Running checkpoint:** none adapted yet. v0.0.1 runs the unmodified pinned
  base through llama.cpp. No Kiln-trained weights exist yet.

## Implemented and tested

- **Model manager** (`scripts/model-manager.mjs`): pinned manifest validation,
  resumable download with size+SHA-256 verification, immutable source dir,
  separate working copy, GGUF fetch, unsafe format refusal (`tests/model-manager.test.mjs`).
- **Runtime** (`runtime/`): loopback-only client with SSE streaming, non-stream
  completion, health check, structured error codes; adaptive task budgets;
  managed `llama-server` launcher, doctor and serve commands
  (`tests/runtime.test.mjs`, `tests/managed-local-inference.test.mjs`).
- **Intelligence** (`intelligence/`): Kiln personality prompt v1, conversation
  trimming/sanitising, opt-in private memory rules (`tests/intelligence.test.mjs`).
- **Worker chat** (`worker/index.js`): `/api/chat` streams from the local
  runtime with the Kiln system prompt and budget; deterministic page/app builder
  retained; 503 `model_unavailable` with install steps when the runtime is down;
  `/api/status` and `/health` report runtime state. Legacy retrieval, fallback
  and training endpoints removed.
- **Adaptation pipeline** (`training/adapt/`): dataset registry, licence/
  provenance/dedup/PII/contamination gates, SFT and DPO preparation, CPT/SFT/DPO
  trainers with `--dry-run`, checkpoint registry with approval gate and rollback,
  salvaged guards (`runtime_policy.py`, `tool_plan_eval.py`, `builder_eval.py`,
  `builder_gate.py`). Verified by `tests/training-pipeline.test.mjs` and
  `npm run train:test` (CPU, no weights loaded).
- **Evaluation**: frozen `eval/baseline-suite.json` (24 tasks) and
  `eval/run-baseline.mjs`.
- **Coding agent**: retained orchestrator, DAG planner, patch engine,
  verification, repair, SkillForge policy/registry; local and managed adapters
  use the Kiln runtime path; KACF/collective removed.
- **Cleanup**: pre-reset tag pushed, all obsolete remote branches deleted
  (`origin/main` only), `kiln_model/`, `training/scratch/`, retrieval model
  assets, KACF, collective/federated experiments, legacy experiments, Android,
  Electron desktop, tracked caches and stale images removed.

## Not run / not measured on this machine

- No CUDA GPU (`nvidia-smi` missing): real CPT/SFT/DPO training was **not run**.
- The 9 GB Qwen3-14B GGUF was **not downloaded**; no local inference benchmark,
  load time, TTFT, tokens/s, RAM/VRAM or quality score has been measured yet.
- `eval:baseline` records `status: "not_run"` until a runtime is available.
- Browser/Playwright suites were not run here (no browser check performed in
  this reset); unit suites only.

## Planned (not implemented)

- First Kiln adapted checkpoint (SFT/DPO) and its published evaluation.
- Smaller distilled model for 8 GB machines.
- Self-improvement loop automation (currently only the checkpoint approval and
  rollback primitives exist).
- Desktop packaging; Android assessment deferred.

## Removed subsystems (see `docs/archive/LEGACY_RETRIEVAL.md`)

`kiln_model/` tiny transformer, random-init `training/scratch/` plan and
trainers, the 20,120-pair lexical/vector retrieval model (`model/corpus.json`,
`weights.js`, `memory-vectors.js`, `worker/engine-core.js` and related),
legacy QLoRA/DPO/LLaMA-Factory/teacher-generation experiments, KACF compute
fabric, collective/federated learning and signed intelligence releases, Android
app, Electron desktop shell, old evaluation artifacts, duplicate images and
tracked caches.
