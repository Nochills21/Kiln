---
slug: roadmap
title: Roadmap
role: milestones
updated: "2026-12-20T16:43:51"
---

# Roadmap

## v0.0.1 — reset and local foundation (done, pending commit)
- One branch `main`; pre-reset tag `pre-reset-v0.0.1-2026-12-20`; obsolete remote branches removed.
- Adopted Qwen3-14B with licence audit, pinned manifest, model manager, loopback runtime client/launcher, Worker chat cut-over with 503 model_unavailable, personality v1, adaptation pipeline with gates and checkpoint approval/rollback, frozen baseline suite, legacy cleanup.

## Next (no GPU required)
1. Download pinned GGUF on a 16 GB machine; `runtime:doctor`, `runtime:serve`.
2. Record measured baseline via `eval/run-baseline.mjs` (currently `not_run`).
3. Measure load time, TTFT, tokens/s, RAM at 4K/8K/16K context.
4. Dogfood chat + builder through the Worker UI and coding agent; collect observed weaknesses.

## v0.0.2 — first adapted checkpoint (CUDA GPU needed)
- Reviewed SFT data (English + Arabic) and builder trajectories with assistant-only loss.
- QLoRA SFT + DPO on human or verified-test preferences; evaluate against frozen baseline; register/approve/rollback with Apache-2.0 notices.
- Quantisation comparison Q4_K_M / Q5_K_M / Q6_K.

## Later
- Smaller distilled Kiln model (Qwen3.5-4B class or smaller) for 8 GB machines; keep Apache-2.0 notices.
- Adaptive-computation benchmarks; optional desktop packaging; re-evaluate Gemma 4 12B / Qwen3.8-27B once runtime support is verified.
