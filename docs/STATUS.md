# Kiln implementation status

Updated: 2026-12-20 (v0.0.2 transformation pass). This file separates what is
implemented, what is tested with automated checks, what was measured with a
real model, and what is still blocked. **v0.0.1 is not a complete Kiln
product**, and no Kiln-trained weights exist yet.

## Foundation

- **Base checkpoint:** `Qwen/Qwen3-14B-Base`, revision
  `0b0bd3732e2c374d483664439ea334928b65f304`, Apache-2.0, 18 files hashed in
  `model/manifest.json`. This replaces the earlier instruction-tuned
  `Qwen/Qwen3-14B` choice (see `docs/MODEL_SELECTION.md`,
  `docs/MODEL_LICENSE_AUDIT.md`).
- **Pinned baseline GGUF:** `mradermacher/Qwen3-14B-Base-GGUF` rev
  `7c835dd1…`, `Qwen3-14B-Base.Q4_K_M.gguf` (9.0 GB, sha256 `30d27f52…`) plus
  Q5_K_M and Q6_K variants. Not downloaded on this machine.
- **Adapted checkpoint:** none. No training, merge or quantisation run has
  happened (no CUDA GPU, no llama.cpp, no base weights).

## Implemented in code

- **Identity v2** (`intelligence/personality.mjs`,
  `PERSONALITY_VERSION = 'kiln-persona-v2'`): values, voice, boundaries,
  teaching, builder and Arabic rules; prompt under 4000 characters; custom
  instructions bounded at 2000. Spec in `docs/KILN_PERSONALITY.md`.
- **Identity training data** (`training/adapt/data/identity/`): 14 multi-turn
  SFT conversations (English + Arabic, 12 train / 2 validation) and 10 human
  preference DPO pairs, own-authored under `Kiln-Owned-1.0` with registry
  approval in `training/adapt/manifests/datasets.json`. Prepared by
  `npm run data:identity` (gates pass: 14/14 SFT, 10/10 DPO).
- **Identity evaluation suite** (`eval/identity-suite.json`, 12 tasks,
  `kiln-identity-v1`) and `npm run eval:identity`.
- **Chatbot UI** (`public/app.js`, `public/index.html`, `public/styles.css`):
  new/archive chats, rename and delete chats (inline editor), regenerate last
  reply, edit and resend user messages with an edit banner, per-code-block copy
  button, mode selector (chat / build / code / reason) sent to the worker as a
  sanitised `mode` field, first-run setup card when the local runtime is
  unavailable (with real commands and honest message), Kiln avatar asset,
  Listen / pause / stop voice controls per reply, microphone record and
  transcribe flow, graceful text-only fallback with disabled controls and a
  toast explaining why.
- **Settings**: new Voice and speech section (`public/settings.html`,
  `public/site.js`) showing live speech status, speak-replies toggle and
  speech language (auto / English / Arabic); runtime panel reports
  `kiln-persona-v2` and local-only speech.
- **Local audio service** (`audio/`):
  - `audio/manifest.json` — whisper.cpp (MIT) and Piper (MIT), local-only, no
    shipped voice weights, default voice explicitly marked uncloned/untrained.
  - `audio/service.mjs` — loopback-only config, status detection, WAV
    validation, whisper.cpp transcription, Piper synthesis, Arabic voice
    requirement, timeouts, install hints.
  - `audio/server.mjs` — loopback HTTP on `127.0.0.1:18081` with `/health`,
    `/transcribe`, `/speak`; optional `KILN_AUDIO_TOKEN`; `npm run audio:serve`
    and `npm run audio:doctor`.
- **Worker audio proxy** (`worker/index.js`): `/api/audio/status`,
  `/api/audio/transcribe`, `/api/audio/speak`. Requires sign-in, same-origin
  for POST, daily limit (40), 20 MB WAV cap, 2000-char speak cap, loopback
  `KILN_AUDIO_URL` only, 503 `audio_unreachable` with install steps when the
  service is down. `Permissions-Policy` now allows `microphone=(self)` (same
  origin only); camera/geolocation/payment/USB stay denied.
- **Training merge/export** (`training/adapt/merge_adapter.py`,
  `training/adapt/export_gguf.py`): validated dry-run plans against the pinned
  manifest; real merge (`merge_and_unload`, safetensors, provenance) and real
  GGUF export (F16 → Q4_K_M / Q5_K_M / Q6_K with llama.cpp, provenance) are
  implemented but not executed here.

## Automated checks run in this pass

- `npm run typecheck` → exit 0.
- `node --test tests/audio.test.mjs tests/chat-ui.test.mjs tests/pages.test.mjs tests/surface.test.mjs tests/copy-claims.test.mjs tests/intelligence.test.mjs tests/identity.test.mjs` → pass (audio covers manifest, loopback enforcement, status, transcribe/synthesize validation with injected runners, HTTP handler, worker auth/proxy/limits).
- `node --test tests/training-pipeline.test.mjs tests/model-manager.test.mjs` → pass.
- `python -m unittest training.adapt.tests.test_adapt` → 11 tests OK.
- `npm run data:identity` → 14/14 SFT conversations accepted, 10/10 DPO pairs accepted.
- `npm run eval:baseline` and `npm run eval:identity` → both write
  `status: "not_run"` (`runtime_unreachable`), model `kiln-v0.0.2-base`.
- Merge and export dry runs → exit 0, print plans with `ready: false` blockers.
- Full suite and browser/a11y counts: see `docs/TEST_REPORT.md`.

## Not done or blocked

- **Trained weights:** no SFT/DPO run, no merged checkpoint, no Kiln-made GGUF.
  Blocked by no CUDA GPU, no base weights downloaded, no llama.cpp binaries.
- **Real chat and voice verification:** no `llama-server`, `whisper-cli`,
  `piper` or audio models on this machine. Chat UI and voice flows are verified
  by source tests and mocked runner tests only, not by a real model or
  microphone. No real baseline or identity score exists.
- **Performance:** no measurements (no hardware runtime). No hardware benchmark
  report, no memory/KV-cache tuning numbers, no quantisation quality comparison.
- **Smaller tiers:** Kiln Small and Kiln Minimal are not built or trained.
- **Builder with real model:** agent infrastructure exists and is unit tested,
  but has not been driven by a real local model; generated project execution
  and browser QA journeys with a real model are unverified.
- **Voice identity:** no custom trained voice; only a configuration contract
  for an unmodified licensed Piper voice.
- **Clean-machine install validation** is still pending.
- Five pre-existing Windows failures in the full test suite are documented in
  `docs/TEST_REPORT.md`; they are unrelated to this pass.

## Next concrete actions

See `docs/NEXT_STEPS.md` for the exact handoff commands.
