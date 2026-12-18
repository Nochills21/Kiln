# Kiln: build plan

Source: mission text + `BRIEF.md`. `Kiln_Production_Master_Plan.md` is not in
the repo (checked 2026-12-18), so the plan below is derived from the mission
and the existing repository (`README.md`, `training/ARCHITECTURE_NOTES.md`).

## Pattern and architecture

- **Pattern:** local-first model stack + retrieval-grounded runtime (no hosted
  providers, no hidden fallbacks).
- **New code lives in `kiln_model/`** (Python 3.12 + PyTorch CPU) and keeps the
  existing Node Worker/agent/browser runtime untouched.
- **Guardrails:** local-only data; no network downloads; no credentials; no
  uploaded data; checkpoints and datasets stay under `kiln_model/artifacts/`;
  existing tests must keep passing.

## Evaluation set (defined before build)

- `kiln_model/eval_set.json` — 60 held-out corpus items for the deterministic
  validation split (seed 7, max_items 1200). Metrics: validation cross-entropy,
  perplexity, token accuracy, median/p95 latency, tokens/s, process RSS,
  active parameters per token.
- The small-scale model is validated on this set; **a trained 6B checkpoint is
  out of scope for this CPU-only machine** and is recorded as a blocked item.

## Milestones

### M0 — Baseline and tooling — DONE
- [x] Confirm Python/torch environment and existing test baseline.
- [x] Add `kiln_model/` skeleton and `kiln_model/requirements-model.txt`.
- Verified: `torch 2.15.0+cpu`; `node --test tests/skills.test.mjs` fail 0.

### M1 — Kiln-owned tokenizer (`kiln_model/tokenizer.py`) — DONE
- [x] Byte-level BPE trainer on `model/corpus.json`, encode/decode, special
  tokens, save/load JSON, vocab stats.
- Verified: tokenizer tests pass; `artifacts/tokenizer.json` = 512 vocab.

### M2 — Kiln architecture (`kiln_model/model.py`) — DONE
- [x] Decoder-only transformer: RMSNorm, RoPE, causal attention, SwiGLU.
- [x] **Adaptive depth:** learned per-layer exit gate; early-exit halts FFN
  compute per token.
- [x] **Specialist routing:** routed mixture-of-experts FFN (top-k) + shared
  expert; per-token active-parameter accounting.
- [x] Presets: `tiny` (CPU-trained), `small`, `kiln-6b` (6,054,365,978 params).
- Verified: 30 unit tests incl. exact parameter count, causality, adaptive
  layer skipping, generation determinism.

### M3 — Quantisation + memory-aware residency — DONE
- [x] Per-row int8 and group-wise packed int4 weight-only quantisation.
- [x] `ResidentWeightStore` LRU residency under a byte budget with stats.
- Verified: int8 3.30× smaller (no quality loss), int4 4.85× smaller;
  residency peak 0.6897 MB ≤ 0.6897 MB budget.

### M4 — Local training loop (`kiln_model/train.py`) — DONE
- [x] Tokenise corpus into train/val split, fixed windows, batching.
- [x] AdamW + cosine schedule + gradient clipping, checkpoint save/load.
- [x] Trained `tiny` checkpoint on CPU: 1500 steps, val loss 2.6055,
  perplexity 13.54, token accuracy 39.65%.
- Verified: training/inference test passes; `artifacts/checkpoint.pt` exists.

### M5 — Inference runtime + benchmarks (`kiln_model/infer.py`, `bench.py`) — DONE
- [x] KV-cached generation, temperature/top-k, adaptive depth toggle.
- [x] Benchmarks written to `kiln_model/artifacts/bench.json`:
  adaptive depth −9.1% latency / 90.6% depth; int8 3.30×, int4 4.85× smaller.
- Verified: tests pass; benchmark JSON parses.

### M6 — Integration, security review, tests, ship — IN PROGRESS
- [x] Honest implementation log at `docs/kiln-model-implementation-log.md`.
- [ ] Security review: no network calls, no secrets in repo, safe checkpoint
  loading (`weights_only=True`), path safety, dependency audit.
- [ ] Full new tests pass; existing Node suite unaffected.
- [ ] Final report with totals, benchmarks, limitations, run instructions.
- [ ] Commit the work.

## Convio pipeline checkpoints

- After Plan → `next_stage` → Scaffold (done, brief received).
- After Scaffold → `next_stage` → Build the AI core.
- After AI core works on the evaluation set → `next_stage` → Security review.
- After security fixes → `next_stage` → Test thoroughly.
- After tests pass → `next_stage` → Ship.

## Recommended integration order

1. Tokenizer → 2. model → 3. quantisation/residency → 4. training loop →
5. inference/benchmarks → 6. runtime integration → 7. security review →
8. tests → 9. ship.
