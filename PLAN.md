# Kiln model transformation — implementation plan

Source: `BRIEF.md`. Convio project `prj_29e97da295d11f19185a`
(Discover → Plan → Scaffold → Build the AI core → Security review → Test
thoroughly → Ship). Each stage ends with a `call next_stage` checkpoint.

## Evaluation set (defined before model changes)

- `eval/baseline-suite.json` — frozen 24-task base suite (chat, multi-turn,
  EN/AR, maths, coding, builder, uncertainty). Baseline result stays `not_run`
  until a runtime exists.
- `eval/identity-suite.json` — new Kiln identity/consistency suite (intent:
  first introduction, casual chat, long-chat follow-up, criticism, ambiguity,
  unknown answer, Arabic, coding partner). Scored only with a real runtime.
- Dataset gates check every training record against the eval suites so no
  evaluation prompt leaks into training.

## M1 — Foundation correction (Batch 1)

- [ ] M1.1 Verify `Qwen/Qwen3-14B-Base` from primary source: revision,
      licence, all 18 file sizes and SHA-256; pin a base GGUF repository/file
      with hash or mark it blocked if none is verifiable.
      Verify: `node scripts/verify-reset.mjs manifest` (updated for the base).
- [ ] M1.2 Replace `model/manifest.json`, `model/LICENSE`, `model/NOTICE`,
      `model/QWEN_MODEL_CARD.md`, `model/README.md`; add Kiln conversation
      template for the base checkpoint.
      Verify: `node --test tests/model-manager.test.mjs tests/model-selection.test.mjs`.
- [ ] M1.3 Update training config, runtime/UI copy and stale references from
      `Qwen/Qwen3-14B` to `Qwen/Qwen3-14B-Base`; document base vs instruct
      decision in `docs/MODEL_SELECTION.md` and `docs/MODEL_LICENSE_AUDIT.md`.
      Verify: `npm run typecheck && node scripts/verify-reset.mjs legacy`.

## M2 — Kiln identity (Batch 2)

- [ ] M2.1 Personality layer v2: identity, values, voice, criticism,
      uncertainty, teaching, builder conduct, EN/AR guidance, boundary rules;
      exported through `intelligence/personality.mjs` and documented in
      `docs/KILN_PERSONALITY.md`.
      Verify: `node --test tests/intelligence.test.mjs`.
- [ ] M2.2 Curated English and Arabic multi-turn SFT examples plus
      human-authored DPO preference pairs in `training/adapt/data/identity/`,
      registered with project-owned licence/provenance in
      `training/adapt/manifests/datasets.json`; accepted by gates and SFT/DPO
      preparation.
      Verify: `python -m unittest training.adapt.tests.test_adapt` and the
      dataset build command.
- [ ] M2.3 Identity evaluation suite and offline consistency tests.
      Verify: `node --test tests/identity.test.mjs`.

## M3 — Complete chatbot UI and visual identity (Batches 3 and 4)

- [ ] M3.1 Conversation model v2: multiple persistent conversations per
      account with titles, active conversation, rename, delete, regenerate,
      edit and resend, stop, copy response/code, markdown; migrate old state.
      Verify: `node --test tests/chat-ui.test.mjs tests/device-memory.test.mjs`.
- [ ] M3.2 First-run/offline setup panel with runtime/model status, install
      steps and download guidance; mode selector; clear loading, empty,
      offline and error states.
      Verify: page tests and browser tests (`npm test`, `npm run test:browser`).
- [ ] M3.3 Visual identity: Kiln avatar/system mark asset, light/dark tokens,
      audio and setup states styled consistently; inspect rendered `/app` and
      `/settings`.
      Verify: `node scripts/design-audit.mjs`, `node scripts/a11y-audit.mjs`
      against local `wrangler dev`.

## M4 — Local voice (Batch 5)

- [ ] M4.1 `audio/` loopback service with whisper.cpp (STT) and Piper (TTS)
      adapters, pinned engine manifest and licence notes, health/status,
      language selection, clear missing-component errors, text-only fallback.
      Verify: `node --test tests/audio.test.mjs`.
- [ ] M4.2 Worker `/api/audio/status`, `/api/audio/transcribe`,
      `/api/audio/speak` loopback-only proxy routes with auth, size and rate
      limits.
      Verify: `node --test tests/audio.test.mjs tests/api-limits.test.mjs`.
- [ ] M4.3 Browser microphone recording, editable transcript before send,
      spoken reply playback with play/pause/stop/replay, voice settings in
      Settings, fallback copy when audio is not installed.
      Verify: unit/browser tests and `npm run typecheck`.

## M5 — Training, merge, quantisation and benchmark handoff (Batches 6 and 8)

- [ ] M5.1 Base-model training configs (SFT/DPO), dataset build script and
      reproducibility record; dry runs pass.
      Verify: `npm run train:test`, `python -m training.adapt.train_sft --dry-run …`.
- [ ] M5.2 Adapter merge script (PEFT merge to safetensors), GGUF conversion
      and quantisation plan (Q4_K_M, Q5_K_M, Q6_K) with dry-run support,
      provenance manifest output and commands for a GPU/llama.cpp machine.
      Verify: `node --test tests/training-pipeline.test.mjs`, merge dry-run tests.
- [ ] M5.3 Extended benchmark script covering model variants; exact hardware
      handoff in `docs/NEXT_STEPS.md`; real numbers remain `not measured`.
      Verify: `node --test tests/inference-runtime-benchmark.test.mjs`.

## M6 — Convio gates

- [ ] **Security review** — call `next_stage`; review audio upload path, proxy
      routes, CSP (`media-src`/mic), auth, size limits, dependency audit,
      secret scan; update `docs/SECURITY_REVIEW.md`.
- [ ] **Test thoroughly** — call `next_stage`; full test suites, browser
      checks, a11y/design audits, responsive checks, live smoke checks;
      update `docs/TEST_REPORT.md`.
- [ ] **Ship** — call `next_stage`; deploy updated Worker, verify live
      `/api/status` names the base and `runtime.ok=false`, update
      `docs/LAUNCH_CHECKLIST.md`, `docs/STATUS.md`, `docs/NEXT_STEPS.md`,
      README; commit on `main` (no force-push).

## Blocked on hardware (exact handoff in docs/NEXT_STEPS.md)

- Downloading the 9 GB base GGUF and llama.cpp binary, then recording the real
  baseline, chat replies, voice tests and performance numbers.
- CUDA training run (SFT then DPO), adapter merge, GGUF conversion and
  quantisation, smaller Kiln variant distillation.
