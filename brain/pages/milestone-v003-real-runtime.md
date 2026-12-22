---
id: milestone-v003-real-runtime
title: "Milestone v0.0.3: first real runtime and measured baseline"
category: decision
status: active
tags: [milestone, model, evaluation]
created: "2026-12-20T20:35:44"
updated: "2026-12-22T17:23:54"
---

<!-- compiled_truth -->
Kiln v0.0.3 ran the pinned `Qwen3-14B-Base` Q4_K_M GGUF on a real local llama.cpp runtime (build 13549, commit 3b72f5d93, CPU-only) and recorded measured evidence before any GPU training.

- **Track A done:** 40 SFT / 20 DPO identity records accepted; Windows test failures fixed; `usb` Permissions-Policy token removed and Worker redeployed (d17e3c2a); `scripts/eval-measured-check.mjs` added; docs gate restored.
- **Track B done (measured 2026-12-22):** GGUF sha256 `30d27f52…` matches manifest; Worker chat needed a `runtime/client.mjs` redirect fix (`redirect: 'manual'`); runtime API checks 11/11; real browser full phase 22/22 and offline 8/8; base model fixed a broken HTML example (3/3 fixture tests); runtime measurements at 4K/8K/16K: load 14.4–20.5 s, peak working set 14.8–15.5 GB, generation 3.2–5.4 tok/s, prompt processing 12.8–13.6 tok/s, 16 GB RAM not comfortable, no VRAM (no CUDA GPU); real whisper.cpp + Piper voice 16/16 with a virtual microphone only (Arabic approximate); eval baseline 20/24 (0.8333) and identity 7/12 (0.5833), measured gate passes, immutable reports `eval/*/base-qwen3-14b.json`.
- **Eval caveats:** the runner sends no Kiln system prompt and output was capped at 128 tokens; probe with Worker prompt answered as Kiln then self-continued; bat-ball solved at 512 cap. Failed tasks and v0.0.4 data priorities: `docs/BASELINE_FINDINGS.md`.
- **Blocked:** G9 physical-microphone voice check; training/merge/quantisation (CUDA GPU, v0.0.4); GPU/VRAM figures.
- **Verified limits:** CPU-only speed, repetition/non-stop continuations, `identity-builder-honesty-en` fabricates test results, Arabic false persona, Arabic→English switch.
- Evidence: `docs/BASELINE_FINDINGS.md`, `docs/PERFORMANCE.md`, `docs/TEST_REPORT.md`, `GATES.md` v0.0.3 ledger, `docs/evidence/v0.0.3/`.


## Timeline

- time: 2026-12-20T20:35:44
  kind: decision
  summary: "Created this page: Milestone v0.0.3: first real runtime and measured baseline"
  source: docs/MILESTONE_v0.0.3.md
  affects: [milestone-v003-real-runtime]

- time: 2026-12-20T20:35:46
  kind: decision
  summary: Plan the v0.0.3 milestone around real measured evidence before training
  source: docs/MILESTONE_v0.0.3.md
  affects: [milestone-v003-real-runtime]

- time: 2026-12-22T17:23:54
  kind: decision
  summary: "v0.0.3 measured on real base runtime: baseline 20/24, identity 7/12, voice 16/16 virtual mic, 16 GB RAM not comfortable; G9 physical mic and GPU training blocked"
  source: "docs/BASELINE_FINDINGS.md; docs/PERFORMANCE.md; docs/TEST_REPORT.md; GATES.md"
  affects: [milestone-v003-real-runtime]

- time: 2026-12-22T17:23:54
  kind: evidence
  summary: "Track B measured 2026-12-22: real llama.cpp base runtime, browser 22/22, builder debug fixed (3/3), evals baseline 20/24 identity 7/12, voice 16/16 virtual mic; G9 physical mic blocked"
  source: "docs/evidence/v0.0.3/; eval/*/base-qwen3-14b.json; docs/TEST_REPORT.md"
  affects: [milestone-v003-real-runtime]
