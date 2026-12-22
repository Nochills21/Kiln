# Kiln v0.0.3 — first real runtime and measured baseline

Date: 2026-12-20, completed 2026-12-22. Status: **done except G9 (blocked: no
physical microphone)**. Gate results are in `GATES.md` (v0.0.3 ledger);
evidence is in `docs/evidence/v0.0.3/`, `docs/BASELINE_FINDINGS.md`,
`docs/PERFORMANCE.md` and `docs/TEST_REPORT.md`.

## Why this is the next milestone

The v0.0.2 pass built and tested the code paths, but every model claim is
still `not_run`: no real chat reply, no baseline score, no identity score, no
hardware number, no real voice run. The next milestone replaces those
"not run" records with measured evidence from the pinned
`Qwen/Qwen3-14B-Base` Q4_K_M GGUF. That shows what the base model actually
does wrong before any GPU time goes into training.

## Goal

Run the pinned base model on a local llama.cpp runtime, use Kiln in a real
browser against it, measure the frozen baseline and identity suites, measure
speed and memory, and test local voice with real components. Record failures
as evidence for the following training milestone.

## Hardware needs

| Track | Work | Hardware |
|---|---|---|
| A | Data growth, small defect fixes, evaluation gate script | Current machine, no model needed |
| B | Real runtime, real chat/build sessions, evaluation, performance, voice | 16 GB RAM (CPU-only is allowed, it will be slow), ~15 GB free disk for the 9 GB GGUF, llama.cpp and audio models; a CUDA GPU is optional and only makes it faster |
| C | SFT/DPO training, merge, Kiln GGUF export | **Not in this milestone**; v0.0.4, needs a CUDA GPU |

## Work packages

### Track A — can run on the current machine now

- **A1. Grow the own-authored identity data.** Expand
  `training/adapt/data/identity/kiln_identity_sft.jsonl` from 14 to at least
  40 conversations and `kiln_identity_dpo.jsonl` from 10 to at least 20
  preference pairs. Keep English and Arabic, multi-turn, Kiln voice, honesty,
  criticism, uncertainty, teaching and builder conduct. Licence
  `Kiln-Owned-1.0`, provenance `human_authored`. Every record passes
  `npm run data:identity`; no evaluation prompt may enter training data.
- **A2. Clear two small defects.**
  - Fix the two pre-existing Windows test failures
    (`tests/skill-command-adapter.test.mjs`,
    `tests/skill-security-store.test.mjs`) so `npm test` is fully green on
    Windows instead of documented as failing.
  - Remove the unrecognised `usb` token from the `Permissions-Policy` header
    in `worker/http.js` to clear the one live console warning, then redeploy
    the Worker.
- **A3. Add a measured-results gate.**
  - Add `scripts/eval-measured-check.mjs`: a recorded report is valid only
    when `status` is `measured`, `suite_sha256` equals the SHA-256 of the
    current suite file, `tasks` matches the suite task count, `results.length`
    equals `tasks`, and `overall` equals `passed / tasks`. It must fail on an
    invented or partial score.
  - Update `scripts/eval-honesty-check.mjs` so it accepts either a valid
    `not_run` record or a valid measured record when the runtime is absent,
    and never accepts a `not_run` record that carries a score.
  - Keep the default `npm run eval:baseline` output path `latest.json`; save
    immutable copies for the base run as described in B3.
- **A4. Restore the docs gate.** `node scripts/verify-reset.mjs docs` currently
  fails because the three Convio stage reports (`SECURITY-REVIEW.md`,
  `TEST-REPORT.md`, `LAUNCH-CHECKLIST.md`) still exist at the repository root
  and `scripts/verify-reset.mjs` lists those names as obsolete. Move any unique
  content into `docs/SECURITY_REVIEW.md`, `docs/TEST_REPORT.md` and
  `docs/LAUNCH_CHECKLIST.md`, then delete the root duplicates and confirm the
  gate passes.

### Track B — needs a 16 GB machine with ~15 GB free disk

- **B1. Real local runtime.** Install a pinned llama.cpp build and record its
  commit/release. Run `npm run model:fetch-gguf` (downloads the 9.0 GB
  `Qwen3-14B-Base.Q4_K_M.gguf` and checks its SHA-256 against
  `model/manifest.json`), `npm run runtime:doctor` and `npm run runtime:serve`
  on loopback. Record CPU, GPU, RAM, OS and driver.
- **B2. Real browser journeys.** Run `npm run dev` with the runtime up, sign
  in locally, and check in a real browser: streaming chat reply, first-run
  setup card hidden while the runtime is healthy, rename and delete chat,
  regenerate, edit and resend, stop, code copy, mode selector, and the
  offline/error state when the runtime stops. Run one builder session that
  produces a small project and check that it works. Record each failure.
- **B3. Frozen-suite evaluation.** Run `npm run eval:baseline` and
  `npm run eval:identity`. Copy the measured reports to
  `eval/baseline-results/base-qwen3-14b.json` and
  `eval/identity-results/base-qwen3-14b.json` and treat them as immutable.
  Do not edit `eval/baseline-suite.json` or `eval/identity-suite.json` after
  their first real run; any new probe case goes into a new versioned suite
  file.
- **B4. Baseline findings.** Write `docs/BASELINE_FINDINGS.md`: every failed
  task id, what the model actually said (short excerpt), the observed
  weakness and the training or prompt change it suggests. This list becomes
  the target for v0.0.4 data work.
- **B5. Performance measurements.** Run `npm run benchmark:runtime` at 4K, 8K
  and 16K context. Fill the measured table in `docs/PERFORMANCE.md`: hardware,
  model file and SHA-256, quantisation, llama.cpp build, context, model load
  time, TTFT p50/p95, tokens per second, peak RAM and peak VRAM. Keep targets
  and measured values in separate columns.
- **B6. Real voice run.** Install whisper.cpp with a licensed ggml model and
  Piper with licensed voice(s); set the `KILN_*` paths from
  `docs/NEXT_STEPS.md` step 4. Run `npm run audio:doctor` and
  `npm run audio:serve`. With a real microphone check: record, editable
  transcript, send, Listen, pause, stop and voice-reply toggle in English;
  repeat for Arabic or record honestly that no Arabic voice model was
  available (Arabic text stays usable). Measure latency and memory, and keep
  the default voice labelled unmodified and untrained.

### Track C — evidence closure

Update `docs/STATUS.md`, `docs/IMPLEMENTATION_MAP.md`, `GATES.md`,
`docs/ROADMAP.md`, `README.md` (stale deploy version and "open handover"
wording) and the project brain through `npm run brain -- ...`. For every item
that could not run on the available hardware, keep the honest `not_run` or
blocked record; never mark it complete.

## Acceptance gates

Use the same `CHECK` / `EXPECT` form as `GATES.md`. Manual gates need an owner
review note with date and hardware.

- **G1 (A1).** `npm run data:identity` → `prepare_sft: N/N conversations accepted` with N ≥ 40 and `prepare_dpo: M/M preference pairs accepted` with M ≥ 20, no rejected records.
- **G2 (A2).** `npm test` → `fail 0` on Windows; `npm run test:browser` → all pass (at least the 25 existing tests).
- **G3 (A2).** `curl -sI https://kiln.zaidthaersaadeh.workers.dev/` shows a `Permissions-Policy` header without `usb=()`.
- **G4 (A3).** With the current `not_run` records, `node scripts/eval-honesty-check.mjs` exits 0; `node scripts/eval-measured-check.mjs` exits non-zero; a fabricated `measured` report with a wrong suite hash or missing task fails the measured check (covered by a unit test).
- **G5 (B1, manual).** `npm run runtime:doctor` reports the runtime reachable and the model SHA-256 equal to the manifest.
- **G6 (B3).** `node scripts/eval-measured-check.mjs` exits 0 and prints `EVAL MEASURED OK baseline=24 identity=12`; both `base-qwen3-14b.json` copies exist and match `latest.json`.
- **G7 (B4, manual).** `docs/BASELINE_FINDINGS.md` lists every failed task id from the baseline and identity reports with an observed weakness and a next action.
- **G8 (B5, manual).** `docs/PERFORMANCE.md` has a filled measured table row with real hardware, model hash, context size, load time, TTFT, tokens/s and peak RAM/VRAM; no number is an estimate shown as a measurement.
- **G9 (B6, manual).** `docs/TEST_REPORT.md` records the real voice result (English and Arabic separately, or the honest missing-model reason) and measured latency/memory.
- **G10 (A4).** `node scripts/verify-reset.mjs docs` exits 0 and prints `DOCS OK` with no root stage reports left.
- **G11 (C).** `node scripts/verify-reset.mjs docs`, `node scripts/verify-reset.mjs brain` and `npm run brain:check` exit 0; `docs/STATUS.md` and `docs/IMPLEMENTATION_MAP.md` show measured items as measured and blocked items as blocked.

## Order and slices

1. **Week 1 (current machine):** A1, A2, A3, A4. Commit each in a coherent batch on `main`.
2. **Week 1–2 (16 GB machine):** B1, B2, B3 (schedule the 24-task CPU baseline as a long run), B4.
3. **Week 2–3:** B5, B6, Track C closure. Review the gates with the owner.

## Delivery target after this milestone

When G1–G11 pass, v0.0.3 gives the first measured picture of the base model
and the first real product check. The next milestone, v0.0.4, uses
`docs/BASELINE_FINDINGS.md` and the expanded data to run QLoRA SFT and DPO on
a CUDA GPU, merge the adapter, export and evaluate Q4_K_M, Q5_K_M and Q6_K,
and approve or reject a checkpoint with the measured gate. Kiln Small/Minimal
distillation and a custom trained voice stay later milestones.

## Out of scope

- Any training, adapter merge, or Kiln GGUF export (v0.0.4).
- Kiln Small / Kiln Minimal distillation.
- A custom trained or cloned voice.
- Changing the base model, revision or tokenizer.
- New product features beyond fixes that block the journeys above.

## Risks and blockers

- The 9 GB download and CPU inference are slow; plan the baseline run as a
  long background job and start with a short smoke prompt.
- Voice needs a physical microphone; if none is available, G9 stays a blocked
  record, not a pass.
- No CUDA GPU means training stays in v0.0.4; this milestone does not need it.
- Never edit a frozen suite after its first recorded run.
- Never invent or copy numbers; keep `not_run` where nothing ran.

## Completion status (2026-12-22)

- **G1–G8, G10, G11 pass**; evidence in `GATES.md` (v0.0.3 ledger) and
  `docs/evidence/v0.0.3/`.
- **G9 blocked**: real whisper.cpp + Piper verified with a virtual microphone
  only; no physical microphone on this machine. Recorded as blocked, not pass.
- Measured baseline **20/24 (0.8333)** and identity **7/12 (0.5833)** on the
  pinned base model (CPU-only, 128-token cap, eval runner sends no system
  prompt). Failed tasks and next actions: `docs/BASELINE_FINDINGS.md`.
- Performance: peak working set 14.8–15.5 GB at 4K–16K, 3.2–5.4 tok/s
  generation, 12.8–13.6 tok/s prompt processing. **16 GB RAM: not
  comfortable.** No CUDA GPU, no VRAM measured.
- Remaining for v0.0.4: QLoRA SFT/DPO, merge, Q4_K_M/Q5_K_M/Q6_K export and
  measured comparison, on a CUDA GPU.
