# GATES — Kiln transformation pass (v0.0.2, 2026-12-20)

Acceptance ledger for this pass. Each runnable gate must exit zero and its
combined output must match `EXPECT:`. Blocked outcomes are recorded as
`ABANDON:` and are handoffs, never completion. Evidence lines below record what
was actually observed in this session.

## Foundation and data

- [x] G1: Model manifest pins the Apache-2.0 Qwen3-14B-Base checkpoint with revision, file hashes, licence and notices
  CHECK: node scripts/verify-reset.mjs manifest
  EXPECT: MODEL MANIFEST OK
  EVIDENCE: 18 pinned files, revision 0b0bd3732e2c374d483664439ea334928b65f304, Apache-2.0; base model card and notice present.

- [x] G2: Legacy systems stay removed
  CHECK: node scripts/verify-reset.mjs legacy
  EXPECT: LEGACY REMOVAL OK

- [x] G3: Required authoritative documents exist
  CHECK: node scripts/verify-reset.mjs docs
  EXPECT: DOCS OK

- [x] G4: Identity SFT conversations pass all preparation gates
  CHECK: npm run data:identity
  EXPECT: prepare_sft: 14/14 conversations accepted

- [x] G5: Identity DPO pairs pass all preparation gates
  CHECK: npm run data:identity
  EXPECT: prepare_dpo: 10/10 preference pairs accepted

## Product code

- [x] G6: Typecheck passes
  CHECK: npm run typecheck
  EXPECT: types:check

- [x] G7: Identity, conversation and training-pipeline unit tests pass
  CHECK: node --test tests/intelligence.test.mjs tests/identity.test.mjs tests/training-pipeline.test.mjs
  EXPECT: fail 0

- [x] G8: Chat UI contracts, audio service/proxy tests and page/copy checks pass
  CHECK: node --test tests/audio.test.mjs tests/chat-ui.test.mjs tests/pages.test.mjs tests/surface.test.mjs tests/copy-claims.test.mjs
  EXPECT: fail 0

- [x] G9: Adaptation Python tests including merge/export plans pass
  CHECK: npm run train:test
  EXPECT: OK

- [x] G10: Merge and GGUF export dry runs produce plans without touching weights
  CHECK: node scripts/merge-dry-run-check.mjs
  EXPECT: kiln.adapt.export-plan.v1

## Evaluation honesty

- [x] G11: Baseline and identity evaluation records stay honestly not_run while the runtime is absent
  CHECK: node scripts/eval-honesty-check.mjs
  EXPECT: EVAL NOT_RUN HONEST

- [ ] G12 (manual, blocked): Real baseline and identity scores measured on a loaded Qwen3-14B-Base runtime
  BLOCKED: no CUDA GPU, no llama.cpp binary, no downloaded base weights; see docs/NEXT_STEPS.md step 1.

- [ ] G13 (manual, blocked): Real Kiln-trained weights (SFT/DPO adapter, merged checkpoint, Q4/Q5/Q6 GGUF) exist and pass evaluation
  BLOCKED: requires training compute and llama.cpp; see docs/NEXT_STEPS.md steps 2–3.

- [ ] G14 (manual, blocked): Voice verified with real microphone, whisper.cpp, Piper and measured latency
  BLOCKED: no audio binaries, models or microphone test in this environment; mocked tests only; see docs/NEXT_STEPS.md step 4.

- [ ] G15 (manual, blocked): Hardware benchmarks for RAM/VRAM, cold start, TTFT and tokens/sec recorded
  BLOCKED: no inference runtime or GPU available; see docs/PERFORMANCE.md and docs/NEXT_STEPS.md.

- [x] G16: Browser page tests pass (settings, memories, studio shell)
  CHECK: npm run test:browser
  EXPECT: pass 25
  EVIDENCE: 25 tests, 25 pass, 0 fail on 2026-12-20 after adding the audio status stub to the fake test server.

## Handoffs (abandoned for this environment)

ABANDON: G12 Real base-model download, load and evaluation need ~10 GB of weights and a llama.cpp runtime not present here; handoff in docs/NEXT_STEPS.md step 1.
ABANDON: G13 Real Kiln-trained weights need a CUDA GPU and llama.cpp; all dry-run plans pass, but no trained checkpoint exists; handoff in docs/NEXT_STEPS.md steps 2-3.
ABANDON: G14 Real voice operation needs whisper.cpp, Piper, licensed voice models and a microphone; handoff in docs/NEXT_STEPS.md step 4.
ABANDON: G15 Real hardware performance figures need a working local inference runtime on representative hardware; no invented numbers are recorded.
