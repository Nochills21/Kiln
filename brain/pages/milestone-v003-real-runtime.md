---
id: milestone-v003-real-runtime
title: "Milestone v0.0.3: first real runtime and measured baseline"
category: decision
status: active
tags: [milestone, model, evaluation]
created: "2026-12-20T20:35:44"
updated: "2026-12-20T20:35:46"
---

<!-- compiled_truth -->
Kiln v0.0.3 is the next milestone after the v0.0.2 code pass. It replaces `not_run` records with measured evidence from the pinned `Qwen/Qwen3-14B-Base` Q4_K_M GGUF before any GPU training.

- **Track A (current machine, no model):** grow own-authored identity data to ≥ 40 SFT conversations and ≥ 20 DPO pairs; fix the two Windows test failures and the `usb` Permissions-Policy warning; add `scripts/eval-measured-check.mjs` and extend the honesty check; restore the docs gate by merging and removing the root stage reports (currently `node scripts/verify-reset.mjs docs` fails on them).
- **Track B (16 GB machine, ~15 GB disk, CPU allowed):** fetch the pinned GGUF, install llama.cpp, real browser chat/builder journeys, immutable baseline and identity reports, `docs/BASELINE_FINDINGS.md`, performance table at 4K/8K/16K, real whisper.cpp + Piper voice run.
- **Track C:** close docs and brain with evidence; keep blocked items honest.
- **Out of scope:** SFT/DPO, merge, Kiln GGUF export (v0.0.4, CUDA GPU), smaller tiers, trained voice, base switch.
- Full plan, gates G1–G11 and commands: `docs/MILESTONE_v0.0.3.md`.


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
