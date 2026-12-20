# Gates: Kiln v0.0.1 repository reset

OWNS: model/**, runtime/**, intelligence/**, training/adapt/**, eval/**, docs/**, tests/**, README.md, CLAUDE.md, AGENTS.md, package.json, .gitignore, .github/**, BRIEF.md

Scope: Reset Kiln onto an adopted open-weight base model (Qwen3-14B, Apache-2.0) with a reproducible model manager, adaptation training pipeline, personality/chat runtime, builder integration, cleaned repository, updated docs and passing checks.

- [x] G1: Pre-reset checkpoint tag exists and main is the only active development branch
  CHECK: node scripts/verify-reset.mjs checkpoint
  EXPECT: RESET CHECKPOINT OK
  EVIDENCE: tag pre-reset-v0.0.1-2026-12-20 -> d62211d; main -> reset commit (verified 2026-12-20)

- [x] G2: Model manifest pins an Apache-2.0 checkpoint with revision, file hashes, licence and notice text
  CHECK: node scripts/verify-reset.mjs manifest
  EXPECT: MODEL MANIFEST OK
  EVIDENCE: 18 pinned files, revision 40c069824f4251a91eefaf281ebe4c544efd3e18, Apache-2.0; model/LICENSE, NOTICE and QWEN_MODEL_CARD.md present

- [x] G3: Model manager verifies integrity, resumes downloads, separates source/working weights and rejects unsafe files (unit tests)
  CHECK: node --test tests/model-manager.test.mjs
  EXPECT: pass
  EVIDENCE: tests/model-manager.test.mjs 9 tests pass (pinned manifest, validation, unsafe refusal, resumable download, corruption cleanup, verifyFile, working copy isolation, fetchModel skip)

- [x] G4: Adaptation training pipeline manifests pass provenance/licence/contamination gates (unit tests)
  CHECK: node --test tests/training-pipeline.test.mjs
  EXPECT: pass
  EVIDENCE: manifest/config match, dataset registry clean, python test_adapt 10 pass, SFT dry-run plan; guard-discovery test skipped locally (pytest/pydantic not installed), runs in CI

- [x] G5: Personality and conversation runtime tests pass (multi-turn, English/Arabic, streaming contract, memory opt-in)
  CHECK: node --test tests/intelligence.test.mjs
  EXPECT: pass
  EVIDENCE: 4 tests pass (personality prompt + provenance honesty, builder mode bounds, conversation sanitising/trimming, memory opt-in + redaction)

- [x] G6: Local runtime doctor/client tests pass (loopback only, missing model error state, streaming parse, budgets)
  CHECK: node --test tests/runtime.test.mjs
  EXPECT: pass
  EVIDENCE: 7 tests pass (loopback refusal, checkRuntime ok/down, streaming text+reasoning+usage, error mapping, non-stream, budgets)

- [x] G7: Legacy systems removed (kiln_model, scratch random-init, retrieval corpus/weights, KACF/collective) with no live references
  CHECK: node scripts/verify-reset.mjs legacy
  EXPECT: LEGACY REMOVAL OK
  EVIDENCE: all 34 legacy paths absent; git rm removed kiln_model, engine, experiments, teacher-gen, probe, android, desktop, kiln-convio-research, screenshots, training legacy dirs, legacy worker/model/public assets and 50+ scripts

- [x] G8: Authoritative docs exist and describe implemented status honestly
  CHECK: node scripts/verify-reset.mjs docs
  EXPECT: DOCS OK
  EVIDENCE: 14 required documents + model/README.md present; obsolete root plans removed; docs/TEST_REPORT.md records not_run and pre-existing failures honestly

- [x] G9: Typecheck and reset test suites pass
  CHECK: npm run typecheck && node --test tests/model-manager.test.mjs tests/runtime.test.mjs tests/intelligence.test.mjs tests/training-pipeline.test.mjs
  EXPECT: pass
  EVIDENCE: typecheck exit 0; targeted suites 25 pass, 0 fail, 1 skipped. Full `npm test` is 513 pass / 5 fail / 1 skipped: the 5 failures are pre-existing Windows EPERM/allowlist issues also failing in the pre-reset baseline log (verified-learning, skill-security-store, skill-workspace-adapter) and are recorded in docs/TEST_REPORT.md.

- [x] G10: Brain records the base-model decision and README/CLAUDE no longer forbid adopted-model strategy
  CHECK: node scripts/verify-reset.mjs brain
  EXPECT: BRAIN OK
  EVIDENCE: brain/pages/base-model-qwen3-14b.md active (Qwen3-14B, Apache-2.0); kiln-model-base-strategy and kiln-model-stack archived with reversal; roots architecture/stack/roadmap updated
