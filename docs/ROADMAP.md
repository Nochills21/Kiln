# Kiln roadmap

## v0.0.1 — repository reset and local foundation (done)

Delivered in the reset:
- One active branch (`main`), pre-reset tag `pre-reset-v0.0.1-2026-12-20`.
- Adopted open-weight base, pinned manifest, licence audit, model manager with
  resumable verified downloads and source/working separation.
- Local runtime client, adaptive budgets, managed llama-server launcher and
  doctor; Worker chat cut over to the local runtime with a clear
  model-unavailable state and no hidden fallback.
- Kiln personality prompt, conversation shaping, opt-in memory rules.
- Adaptation pipeline (gates, CPT/SFT/DPO, checkpoints) with dry-run support.
- Frozen baseline suite and runner; legacy systems removed.

## v0.0.2 — base correction, identity, chat and voice code (done in code; model runs not yet done)

Delivered and committed:
- Base corrected to `Qwen/Qwen3-14B-Base` (Apache-2.0, revision pinned,
  18 file hashes, pinned base GGUF variants).
- Identity v2 prompt and spec, 14 own-authored SFT conversations and 10 DPO
  pairs (English + Arabic), 12-task identity suite.
- Chat UI controls (rename/delete, regenerate, edit/resend, code copy, mode
  selector, setup card, avatar), voice controls and text-only fallback.
- Local audio service (whisper.cpp + Piper on loopback), Worker audio proxy
  with auth and limits, Settings Voice section.
- Adapter merge and GGUF export scripts with dry runs.
- Security review, test report and launch checklist recorded.
- Still not run: real model chat, real baseline/identity scores, training,
  merge, quantisation, real voice, hardware benchmarks.

## v0.0.3 — first real runtime and measured baseline (next; planned)

Full plan: `docs/MILESTONE_v0.0.3.md`.

- **Track A (current machine, no model):** grow identity data to ≥ 40 SFT
  conversations and ≥ 20 DPO pairs; fix the two Windows test failures and the
  `usb` Permissions-Policy warning; add the measured-results gate; restore the
  docs gate by merging and removing the root stage reports.
- **Track B (16 GB machine, ~15 GB disk; CPU is enough):** fetch the pinned
  Q4_K_M GGUF, install llama.cpp, run the real chat and builder journeys in a
  browser, record the immutable baseline and identity reports, write
  `docs/BASELINE_FINDINGS.md`, measure runtime performance, run real voice
  with whisper.cpp and Piper.
- **Track C:** update STATUS, IMPLEMENTATION_MAP, GATES, ROADMAP and the
  brain with measured evidence.

## v0.0.4 — first adapted checkpoint (needs a CUDA GPU)

- Use the expanded data and `docs/BASELINE_FINDINGS.md` from v0.0.3.
- QLoRA SFT and DPO on `Qwen3-14B-Base`; merge the adapter; export and
  evaluate Q4_K_M, Q5_K_M and Q6_K.
- Approve only with a measured report that passes the gate and does not
  regress against the frozen base baseline; keep rollback and Apache-2.0
  notices.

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
