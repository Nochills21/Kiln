# Kiln roadmap

## v0.0.1 — repository reset and local foundation (current)

Delivered in this reset:
- One active branch (`main`), pre-reset tag `pre-reset-v0.0.1-2026-12-20`.
- Adopted base: Qwen3-14B (Apache-2.0), pinned manifest, licence audit, model
  manager with resumable verified downloads and source/working separation.
- Local runtime client, adaptive budgets, managed llama-server launcher and
  doctor; Worker chat cut over to the local runtime with a clear
  model-unavailable state and no hidden fallback.
- Kiln personality v1 runtime prompt, conversation shaping, opt-in memory rules.
- Adaptation pipeline (gates, CPT/SFT/DPO, checkpoints) with dry-run support.
- Frozen baseline suite and runner; legacy systems removed.

Next on the same hardware (no GPU needed):
1. Download Qwen3-14B Q4_K_M GGUF on a 16 GB machine and run `runtime:doctor`.
2. Record the measured baseline: `eval/run-baseline.mjs` → `eval/baseline-results/`.
3. Measure load time, TTFT, tokens/s, RAM at 4K/8K/16K context.
4. Run the first Kiln conversation and builder session through the Worker UI
   and coding agent; record observed issues for SFT data.

## v0.0.2 — first adapted checkpoint (needs a CUDA GPU)

- Collect and review SFT conversations (English and Arabic) and builder
  trajectories with assistant-only loss.
- QLoRA SFT on Qwen3-14B; DPO on human/verified-test pairs.
- Evaluate against the frozen baseline; approve only without regression;
  register and release `kiln-v0.0.2-sft` with notices and rollback.
- Measure quantisation levels (Q4_K_M, Q5_K_M, Q6_K) for quality and speed.

## v0.1 — small local tier and stronger builder

- Distil a smaller Kiln model (Qwen3.5-4B class or smaller) from the 14B model
  for 8 GB machines; keep Apache-2.0 notices.
- Dogfood the coding agent through the Kiln runtime on real repositories;
  improve verification and error recovery; add tool-use preference data from
  verified runs.
- Adaptive computation benchmarks: budget classes vs quality/latency.

## Later

- Optional desktop packaging for the Worker + local runtime.
- Evaluate whether Android or another shell is worth returning to; it is out of
  scope for v0.0.1.
- Re-evaluate newer Apache-2.0 bases (Gemma 4 12B, Qwen3.8-27B) once their
  runtime and fine-tuning support is verified.

## Principles

- No hosted model fallback. No cloud dependency for core inference.
- Weights, datasets and private conversations never enter Git or shared
  training by default.
- Claims follow measurements. Update `docs/STATUS.md` with every release.
