# Kiln v0.0.1 — implementation plan

Source: `BRIEF.md` (2026-12-20 reset). Convio pipeline: Discover → Plan →
Scaffold → Build the AI core → Security review → Test thoroughly → Ship.

## Pattern

Local-only assistant + coding builder. One adopted open-weight base
(Qwen3-14B, Apache-2.0, pinned revision) → Kiln adaptation pipeline → Kiln
personality and conversation layer → local llama.cpp runtime → Worker UI and
Node coding agent. No hosted model provider and no hidden fallback.

## Evaluation set (defined before model changes)

Frozen suites in `eval/`:
- `eval/baseline-suite.json` — chat, multi-turn, instruction following,
  English/Arabic, math/logic, reasoning, coding, debugging, website/app
  building, tool planning, uncertainty/refusal.
- `eval/baseline-results/` — recorded scores for the pinned base checkpoint.
  Every later Kiln checkpoint is compared with these scores.

## Milestones

### M1 — Repository reset and checkpoint
- [ ] Pre-reset tag `pre-reset-v0.0.1-2026-12-20`, inspect all 45 remote branches.
- [ ] Remove obsolete remote branches; keep only `main`.
- [ ] Remove legacy systems (see `docs/STATUS.md`): `kiln_model/`,
      random-init `training/scratch/` model code, retrieval model
      (`model/corpus.json`, `weights.js`, `memory-vectors.js`), KACF/collective,
      legacy experiments, tracked caches/images.
- Verify: `node scripts/verify-reset.mjs legacy`.

### M2 — Model selection, licence audit and model manager
- [ ] `docs/MODEL_SELECTION.md`, `docs/MODEL_LICENSE_AUDIT.md`.
- [ ] `model/manifest.json` (Qwen/Qwen3-14B rev `40c0698…`, apache-2.0, file
      SHA-256), `model/LICENSE`, `model/NOTICE`.
- [ ] `scripts/model-manager.mjs` (status, fetch with resume, verify,
      working copy, doctor) and `runtime/doctor.mjs`.
- Verify: `node --test tests/model-manager.test.mjs`.

### M3 — Kiln runtime and chatbot
- [ ] `runtime/client.mjs` (loopback-only OpenAI-compatible client, SSE
      streaming, budgets, clear error states), `runtime/server.mjs` (managed
      llama-server launcher), `runtime/budgets.mjs`.
- [ ] `intelligence/personality.mjs` (Kiln voice system prompt),
      `intelligence/conversation.mjs` (multi-turn context, trimming),
      `intelligence/memory.mjs` (opt-in local memory).
- [ ] Worker `/api/chat` streams from the local runtime; model-unavailable
      state replaces the retired retrieval fallback. `/api/status` reports
      runtime health.
- Verify: `node --test tests/runtime.test.mjs tests/intelligence.test.mjs`.

### M4 — Adaptation training pipeline
- [ ] `training/adapt/` with dataset manifests, provenance/licence/leakage
      gates, CPT/SFT/DPO preparation and trainers, checkpoint management.
- [ ] Salvage policy/eval guards from `training/scratch/`; remove random-init
      model code and incompatible experiments.
- Verify: `node --test tests/training-pipeline.test.mjs` and Python training
      tests that run without a GPU.

### M5 — Builder and agent integration
- [ ] Coding agent local adapter defaults to the Kiln runtime; managed runtime
      moves to `runtime/`; hosted adapters stay opt-in only.
- [ ] Keep host-enforced permissions, workspace boundaries, verification, DAG.
- Verify: agent tests.

### M6 — Documentation, CI, security and release gates
- [ ] Authoritative docs: `README.md`, `CLAUDE.md`, `AGENTS.md`,
      `docs/ARCHITECTURE.md`, `MODEL_SELECTION.md`, `MODEL_LICENSE_AUDIT.md`,
      `TRAINING_PLAN.md`, `KILN_PERSONALITY.md`, `PERFORMANCE.md`,
      `ROADMAP.md`, `STATUS.md`.
- [ ] Update CI workflows for the new architecture; remove KACF/Foundry/Android
      workflows.
- [ ] Brain decision records for the model strategy reversal.
- Verify: `npm run typecheck && npm test`, security review checklist.

## Convio pipeline checkpoints

- After Plan → call `next_stage` → Scaffold brief.
- After Scaffold → call `next_stage` → Build the AI core brief.
- After AI core passes checks → call `next_stage` → Security review brief.
- After security fixes → call `next_stage` → Test thoroughly brief.
- After tests → call `next_stage` → Ship brief and claim links.

## Build order

1. Reset + checkpoint → 2. model manager + manifest → 3. runtime client/server
→ 4. personality/conversation → 5. Worker chat cutover → 6. training pipeline
→ 7. agent/builder wiring → 8. cleanup → 9. docs → 10. checks → 11. commit.
