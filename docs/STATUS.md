# Kiln implementation status

Updated: 2026-12-22 (v0.0.3 real runtime and measured baseline pass; v0.0.4 Kaggle
training prepared and CPU smoke-tested, not run on Kaggle). This file
separates what is implemented, what is tested with automated checks, what was
measured with a real model, and what is still blocked. **Kiln is not a
complete product**, and no Kiln-trained weights exist yet.

## Foundation

- **Base checkpoint:** `Qwen/Qwen3-14B-Base`, revision
  `0b0bd3732e2c374d483664439ea334928b65f304`, Apache-2.0, 18 files hashed in
  `model/manifest.json`.
- **Pinned baseline GGUF:** `mradermacher/Qwen3-14B-Base-GGUF` rev
  `7c835dd1…`, `Qwen3-14B-Base.Q4_K_M.gguf` (9,001,753,408 bytes, sha256
  `30d27f5291ef4ec25caddbf6468fa9fbb3e4ceffadbcf098bc618b54b65d9708`). Downloaded
  to `~/.kiln/models/gguf/` and verified against the manifest; weights stay out
  of Git.
- **Local runtime:** llama.cpp `llama-server.exe` version 1.2.0-dev, build
  13549, commit `3b72f5d93` (Windows x86_64) in `~/.kiln/tools/llama/`.
  `npm run runtime:doctor` READY; serves alias `kiln-local` on loopback
  `127.0.0.1:18080`.
- **Adapted checkpoint:** none (no real training run yet). v0.0.4 is prepared
  for Kaggle's free T4 in `training/kaggle/kiln_sft_dpo.ipynb` and smoke-tested
  on CPU with `Qwen/Qwen3-0.6B-Base` via `training/kaggle/smoke_cpu.py`: 4-bit
  NF4 QLoRA, SFT step, DPO step, checkpoint save and resume all ran. SFT
  resumed from `checkpoint-2` step 2→4 with losses 3.7227, 3.4410, 2.9578,
  2.7922 (val 3.1533); DPO resumed from `checkpoint-2` step 2→4 with losses
  0.6129, 0.7725, 0.3454, 0.3848; peak RSS 3.09 GB; adapters are safetensors
  only (39 MB). The real 0.6B export path produced Q4_K_M/Q5_K_M/Q6_K GGUF
  from that smoke adapter (396,710,304 / 444,420,512 / 495,112,608 bytes), and
  `llama-export-lora` was built locally from llama.cpp b13549 because official
  release zips omit it. Smoke files are not Kiln models. Evidence:
  `docs/evidence/v0.0.4/smoke-cpu.json`, `docs/evidence/v0.0.4/export-smoke.json`.

## Measured with the real base model (2026-12-22)

All on AMD Ryzen AI 7 445 (6 cores), 29.69 GB RAM, Windows 11, **CPU-only**
(`--threads 6 --n-gpu-layers 0 --parallel 1`), Radeon 840M iGPU without CUDA.

- **Runtime API checks** (`scripts/verify-v0.0.3-runtime-api.mjs`, 11/11
  pass): model listing (`n_ctx` 8192, 14.77B params, `Q4_K - Medium`),
  multi-turn fact recall ("17"), streaming first token, client cancellation
  with healthy recovery, malformed JSON -> 400, over-context prompt -> 400,
  Worker streamed real reply, budget override. Limit: single-model
  `llama-server` ignores an unknown `model` id.
- **Real browser, full phase** (`scripts/verify-v0.0.3-browser.mjs`, 22/22
  pass): real streamed replies, multi-turn name recall, regenerate,
  edit/resend, code mode, Stop, new chat, deterministic website build and
  revision, history select/rename/delete, reload persistence, no console
  errors. Offline phase (runtime stopped) 8/8 pass.
- **Builder debug task** (`scripts/verify-v0.0.3-builder-debug.mjs`): base
  model fixed a deliberately broken HTML example; candidate passed 3/3 fixture
  tests after 143 s. The agent itself still runs dry-run; the app's website
  builder is deterministic.
- **Frozen evaluation** (`eval/run-baseline.mjs`, 128-token cap): baseline
  **20/24 (0.8333)** and identity **7/12 (0.5833)** measured; immutable reports
  `eval/baseline-results/base-qwen3-14b.json` and
  `eval/identity-results/base-qwen3-14b.json`. Measured gate and honesty gate
  pass. The eval runner sends no Kiln system prompt and one failure is a cap
  artifact; details and every failed task in `docs/BASELINE_FINDINGS.md`.
- **Performance** (`scripts/verify-v0.0.3-runtime.mjs`): load 14.4–20.5 s,
  peak working set 14.8 GB (4K) / 15.3 GB (8K) / 15.5 GB (16K), generation
  3.2–5.4 tok/s, prompt processing 12.8–13.6 tok/s, ~45 s prefill for a
  ~500-token system prompt. No VRAM measured. **16 GB RAM is not comfortable**
  for Qwen3-14B Q4_K_M on CPU. See `docs/PERFORMANCE.md`.
- **Real voice** (whisper.cpp b5907 + `ggml-small.bin`, Piper 2023.11.14-2 +
  `piper-voices` v1.0.0 English and Arabic voices): audio doctor READY,
  service + browser voice checks 16/16 pass (English exact transcript, Arabic
  approximate transcript, virtual-mic transcript in `#input`, Listen / Pause /
  Resume / Stop, speak-replies toggle). Whisper ~766 MB peak, Piper ~140–161 MB.
  **Virtual microphone only (Chromium fake audio capture), no physical
  microphone**, so the milestone's microphone gate stays blocked. No custom or
  trained voice exists. See `docs/TEST_REPORT.md`.
- **Runtime stop/restart:** while stopped, `/api/chat` returns 503
  `runtime_unreachable` and `/api/status` shows `runtime.ok:false`; after
  restart the Worker streams real replies again. Evidence:
  `docs/evidence/v0.0.3/restart-recovery.log`.

## Implemented in code

- **Identity v2** (`intelligence/personality.mjs`,
  `PERSONALITY_VERSION = 'kiln-persona-v2'`): values, voice, boundaries,
  teaching, builder and Arabic rules. Spec in `docs/KILN_PERSONALITY.md`.
- **Identity training data** (`training/adapt/data/identity/`): 50 multi-turn
  SFT conversations (English + Arabic, 44 train / 6 validation) and 28
  human-authored DPO pairs, prepared by `npm run data:identity` (50/50, 28/28).
  Revision `v3-2026-12-22` adds 10 SFT and 8 DPO records targeting the measured
  v0.0.3 weaknesses (fabricated test results, repetition loops, invented
  Arabic persona, Arabic switching to English).
- **Chat UI** (`public/app.js` and peers): history, rename/delete, regenerate,
  edit/resend, copy-code, mode selector, setup card, Listen/pause/stop voice
  controls, microphone record and transcribe, text-only fallback with toast.
- **Local audio service** (`audio/`) and **Worker audio proxy** with auth,
  limits, loopback-only URL and 503 `audio_unreachable` when down.
- **Worker runtime client fix:** `runtime/client.mjs` now uses
  `redirect: 'manual'` and refuses 3xx/opaque redirects explicitly, because
  workerd rejects `redirect: 'error'` and every Worker chat returned
  `runtime_unreachable` before.
- **Evaluation gates:** `scripts/eval-measured-check.mjs` and updated
  `scripts/eval-honesty-check.mjs` accept valid measured reports or honest
  unmeasured records only.
- **Training merge/export** scripts with dry runs; not executed on real weights.

## Automated checks

- `npm run typecheck` → exit 0.
- `npm test` → passed 540 pass / 1 skipped / 0 fail in the Track A run after
  fixing the two earlier Windows failures. Final re-run on 2026-12-22 after the
  desktop session restarted: 536 pass / 1 skipped / 4 fail — `tests/revisions.test.mjs`
  fails only while a live runtime answers on 18080 (passes with the runtime
  stopped), and 3 tests that create Windows symlinks (`tests/brain.test.mjs`,
  `tests/skill-workspace-adapter.test.mjs`) fail with OS `EPERM` because this
  shell session cannot create symlinks. Tests were not modified in v0.0.3.
- `npm run test:browser` → 25/25 pass.
- `npm run data:identity` → 50/50 SFT, 28/28 DPO.
- `python -m unittest discover -s training/kaggle/tests -t .` → 13 tests pass
  (Kaggle helpers, tier pins, data targets, export plans, dataset builder and
  upload zip).
- `~/.kiln/venvs/kiln-train/Scripts/python.exe training/kaggle/smoke_cpu.py`
  → SMOKE OK on CPU with `Qwen/Qwen3-0.6B-Base`; report
  `docs/evidence/v0.0.4/smoke-cpu.json`. This is a code-path proof, not a
  quality result.
- `merge_and_export_local.py --tier minimal-0.6b --method hf-merge` on the
  smoke adapter → Q4_K_M 396,710,304 B, Q5_K_M 444,420,512 B, Q6_K
  495,112,608 B, F16 1,198,182,080 B; `llama-export-lora` (built locally) +
  `llama-quantize.exe` also produced a valid merged Q4_K_M that loaded in
  `llama-cli.exe`. Report: `docs/evidence/v0.0.4/export-smoke.json`.
- `python -m training.kaggle.merge_and_export_local --tier main-14b --dry-run`
  → exit 0 with blockers listed (no adapter, missing llama.cpp tools, Q5/Q6 base
  GGUFs missing). No real merge or export run.
- `node scripts/eval-measured-check.mjs` → `EVAL MEASURED OK baseline=24 identity=12 model=kiln-local`.
- `node scripts/eval-honesty-check.mjs` → `EVAL RECORDS HONEST ...`.
- `npm run runtime:doctor` / `npm run audio:doctor` → READY with the local
  paths set; `scripts/verify-v0.0.3-*` results as listed above.
- `docs/TEST_REPORT.md` has the full table and limits.

## Not done or blocked

- **Trained weights:** no SFT/DPO run, no merged checkpoint, no Kiln-made GGUF.
  The v0.0.4 Kaggle notebook (Qwen3-14B-Base pinned, 4-bit QLoRA, SFT then DPO,
  resumable checkpoints, loss per step, adapter zip) is smoke-tested on CPU
  with a 0.6B stand-in, but it has not been run on Kaggle (no Kaggle account or
  GPU here) and no 14B merge or real adapter exists. No GPU offload or VRAM
  measurement.
- **Voice with a physical microphone:** blocked (no microphone on this
  machine); the real chain was verified with a virtual microphone only.
  whisper.cpp `ggml-small.bin` came from upstream `main` without a pinned
  commit; Arabic recognition is approximate and not native-speaker checked.
- **CPU performance:** 14B Q4_K_M on CPU-only is slow (3–5 tok/s generation,
  ~45 s prefill for the system prompt) and peaks at 14.8–15.5 GB working set;
  16 GB RAM machines are not comfortable. A 32 GB machine or a GPU is needed
  for a good experience.
- **Base-model weaknesses:** repetition and non-stop continuation, fabricated
  test results, invented Arabic persona, Arabic-to-English switch, explicit
  uncertainty missing, chatty assistant tone. Targets in
  `docs/BASELINE_FINDINGS.md`.
- **Smaller tiers:** Kiln Small 1.7B and Kiln Minimal 0.6B bases are pinned in
  `training/kaggle/tiers.json`. Plan for AetherOS: train separate adapters on
  Kaggle from the same data and export locally (the 14B cannot run inside
  AetherOS on this laptop). No tier adapter is trained yet. Measured on the
  0.6B smoke export: Q4_K_M 396,710,304 B, Q5_K_M 444,420,512 B, Q6_K
  495,112,608 B; estimated run RAM about 1–1.5 GB (0.6B) and 2.5–3.5 GB (1.7B).
  The 1.7B sizes (~1.1–1.4 GB) are estimates until exported. Table:
  `training/kaggle/README.md`.
- **Hosted chat:** the Cloudflare Worker cannot reach loopback, so hosted
  `/api/chat` stays 503 by design; local chat needs `runtime:serve`.
- **Clean-machine install validation** is still pending; screenshots of the
  new browser states were captured but not each one visually reviewed.
- Prompt-applied evaluation (with `kiln-persona-v2`) is only a diagnostic
  probe, not a versioned suite; the frozen suites measure the bare base model.

## Next concrete actions

See `docs/NEXT_STEPS.md` and `docs/BASELINE_FINDINGS.md`.
