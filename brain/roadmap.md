---
slug: roadmap
title: Roadmap
role: milestones
updated: "2026-12-20T20:34:44"
---

# Roadmap

## v0.0.1 — reset and local foundation (done)
- One branch `main`; pre-reset tag `pre-reset-v0.0.1-2026-12-20`.
- Adopted open-weight base, pinned manifest, model manager, loopback runtime client/launcher, Worker chat cut-over with 503 model_unavailable, adaptation pipeline with gates, frozen baseline suite, legacy cleanup.

## v0.0.2 — base correction, identity, chat and voice code (done in code; model runs not done)
- Base corrected to `Qwen/Qwen3-14B-Base` (Apache-2.0, revision `0b0bd37…`), pinned Q4/Q5/Q6 base GGUF.
- Identity v2 prompt, 14 own-authored SFT conversations, 10 DPO pairs (EN+AR), 12-task identity suite.
- Chat controls, voice UI and loopback audio service, Worker audio proxy, merge/export dry runs.
- Security review, test report and launch checklist recorded. Real runtime, real scores, training and voice remain `not_run`.

## v0.0.3 — first real runtime and measured baseline (next; planned)
Plan: `docs/MILESTONE_v0.0.3.md`. Three tracks:
- Track A (current machine, no model): grow identity data to ≥ 40 SFT conversations and ≥ 20 DPO pairs; fix the two Windows test failures and the `usb` Permissions-Policy warning; add the measured-results gate.
- Track B (16 GB machine, ~15 GB disk, CPU is enough): pinned Q4_K_M GGUF + llama.cpp, real chat and builder journeys in a browser, immutable baseline and identity reports, `docs/BASELINE_FINDINGS.md`, performance measurements, real whisper.cpp + Piper voice run.
- Track C: update STATUS, IMPLEMENTATION_MAP, GATES, ROADMAP and brain with measured evidence.

## v0.0.4 — first adapted checkpoint (needs a CUDA GPU)
- QLoRA SFT + DPO on the expanded data from v0.0.3; merge, export and evaluate Q4_K_M/Q5_K_M/Q6_K; approve only with a measured non-regressing report; rollback and Apache-2.0 notices.

## Later
- Smaller distilled Kiln tier for 8 GB machines; stronger builder on real repositories; adaptive-computation benchmarks; optional desktop packaging; re-evaluate newer Apache-2.0 bases once runtime support is verified.
