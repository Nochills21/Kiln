---
slug: architecture
title: System architecture
role: system architecture
updated: "2026-12-20T16:43:50"
---

# System architecture

Kiln has one model path: the adopted **Qwen/Qwen3-14B** base (Apache-2.0, revision `40c069824f4251a91eefaf281ebe4c544efd3e18`, pinned in `model/manifest.json`) runs through llama.cpp `llama-server` on loopback. No hosted fallback, no retrieval model.

- `model/` — manifest, LICENSE, NOTICE, model card. No weights in Git.
- `scripts/model-manager.mjs` — pinned resumable downloads, SHA-256 verification, immutable source dir, separate working copy, safe-format gate.
- `runtime/` — loopback-only OpenAI-compatible client (SSE streaming, error codes), adaptive task budgets, managed `llama-server` launcher, doctor and serve.
- `intelligence/` — Kiln personality prompt v1 (`intelligence/personality.mjs`), conversation sanitising/trimming, opt-in private memory rules.
- `training/adapt/` — dataset registry/gates, CPT/SFT/DPO trainers, checkpoint registry with approval gate and rollback, salvaged guards (runtime policy, tool plan eval, builder eval/gate).
- `worker/` + `public/` — chat UI and app: `/api/chat` streams from the local runtime (503 model_unavailable when absent), deterministic page/app builders, auth, shared learning, sites, research proxy, `/api/status`, `/health`.
- `agent/` — coding agent orchestrator, DAG planner, patch/verify/repair loop, SkillForge policy/registry; local adapter defaults to the Kiln runtime, managed adapter uses `runtime/`, live adapter is explicit development-only.
- `eval/` — frozen 24-task `kiln-baseline-v1` suite and runner; no scores measured yet.
- `browser/`, `studio/` — retained private QA/research service and preview bundle.

Removed in v0.0.1: `kiln_model/`, random-init `training/scratch/` and legacy trainers, retrieval model (`model/corpus.json`, `weights.js`, `memory-vectors.js`, Worker engine), KACF, collective/federated experiments, Android, desktop shell, legacy scripts/tests. See `docs/ARCHITECTURE.md`, `docs/archive/LEGACY_RETRIEVAL.md`.
