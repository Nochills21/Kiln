# Test report — Kiln v0.0.1 reset

Date: 2026-12-20. Machine: Windows, Node v26.10.0, Python 3.12.10, Chromium
1255 / Firefox 1490 / WebKit 2203 installed for Playwright, **no CUDA GPU**
(`nvidia-smi` missing), **no Qwen3-14B weights downloaded**, **no local runtime
running**, no Docker. Test plan: `TEST-PLAN.md`.

## What was run

| Check | Command | Result |
|---|---|---|
| Typecheck / syntax | `npm run typecheck` (node --check on Worker, runtime, intelligence, agent, scripts + tsc for studio, browser, core, test types) | **PASS** (exit 0) |
| Reset invariant gates | `npm run verify:reset` (`checkpoint`, `manifest`, `legacy`, `docs`, `brain`) | **PASS** after commit (see below) |
| New-reset tests | `node --test tests/{model-manager,runtime,intelligence,training-pipeline}.test.mjs` | **25 pass, 0 fail, 1 skipped** (26 tests) |
| Full Node suite | `npm test` | **518 pass, 5 fail, 1 skipped** (524 tests); all 5 failures pre-exist on Windows, see below |
| Browser page tests | `npm run test:browser` (5 files, Playwright/jsdom journeys) | **25 pass, 0 fail** |
| Browser package tests | `npm run browser:test` (Playwright geometry/QA fixtures) | **76 pass, 0 fail** |
| Eval harness tests | `node --test tests/eval-runner.test.mjs` | **5 pass, 0 fail** (scoring, measured pass/fail via injected runtime, not_run on unreachable runtime, frozen suite shape) |
| Baseline evaluation | `npm run eval:baseline` | **not run**: `status: "not_run"`, `reason: "runtime_unreachable"` (recorded in `eval/baseline-results/latest.json`). No model score exists and the agreed bar is not yet measured. |
| Adaptation pipeline tests | `npm run train:test` (`python -m unittest training.adapt.tests.test_adapt`) | **10 pass, OK** |
| Salvaged guard tests | `python -m unittest discover -s training/adapt/tests -t .` | **not run here**: `pytest` and `pydantic` are not installed (in `training/requirements.txt`; CI installs them). Covered by the skipped Node test. |
| SFT dry-run | `python -m training.adapt.train_sft --dry-run` | verified in the pipeline test (`SFT trainer dry-run prints the pinned plan without downloading weights`) |
| Accessibility (axe-core) | `npm run a11y:audit -- http://127.0.0.1:8787` | **0 serious/critical** across 16 page/viewport checks (8 pages × 390/1440) |
| Design audit (contrast, overflow, targets, headings, labels) | `node scripts/design-audit.mjs http://127.0.0.1:8787` | **0 findings** across 14 page/viewport checks |
| Responsive overflow | Playwright at 360, 390, 768, 1024, 1440, 1920 on 8 pages | **no horizontal overflow** (48 checks) |
| Lighthouse (mobile preset, landing page) | `npx lighthouse http://127.0.0.1:8787/` | Performance **99**, Accessibility **100**, Best Practices **100**, SEO **100**; LCP **1.0 s**, CLS **0**, TBT **130 ms**, Speed Index **1.0 s** |
| Link check | `npx linkinator http://127.0.0.1:8787/ --recurse --skip "mailto:.*"` | **27 links, all 200**, success |
| Design lint (Hallmark `sloplint.mjs`) | `sloplint.mjs public --scope app` | 252 FAIL / 376 REFLEX / 35 WARN remaining; see "Design lint exceptions" |
| Build | `npm run build` (`studio:build` + `wrangler deploy --dry-run`) | **PASS** (worker 267 KiB / 70.86 KiB gzip) |
| Model manager status | `npm run model:status` | reports Qwen3-14B pinned manifest; source files missing locally (not downloaded) |

## Browser and journey coverage

- `tests/*browser*.test.mjs` (25 tests, all pass) run with Playwright and cover:
  generated apps in a sandboxed DOM (task list, notes, calculator, timer,
  expense tracker, habit tracker, inventory, chat), QA failure entering the heal
  loop, healthy QA skipping debugger, verified memory passed to planner,
  legal pages styled, landing footer layout, memory page add/search/forget/
  clear, settings export/clear per account, guest-session isolation, studio
  device memory, research-off state, contact form validation/confirmation.
- `browser/tests` (76 tests, all pass) cover Playwright geometry checks
  (overflow, contrast, overlap, broken images, dead controls, clipped text,
  screenshot cap), vision QA parsing/thresholds, preview telemetry/surface,
  research answer/sanitize, fallback/shutdown behaviour.
- Screenshots at 390 and 1440 of `/`, `/app`, `/settings` were generated with
  local Playwright and inspected; no console errors or failed requests were
  observed. Copy on `/app`, `/`, `/terms` and `/privacy` was corrected where it
  still described the retired retrieval/trained-memory model (e.g. "trained
  memory", "retrieval over a fixed corpus", "Inspect retrieval").
- **Live model journeys are blocked**: `/api/chat` with no local runtime in
  real Chrome returns `503 runtime_unreachable` with the documented "start it
  with npm run runtime:serve" message (verified with `curl` against
  `wrangler dev`), and the studio shows the model-unavailable state. A real
  streamed answer/build cannot be exercised without the 9 GB GGUF and
  llama.cpp binary.
- **Live deployment (2026-12-20):** deployed Worker `kiln` to
  https://kiln.zaidthaersaadeh.workers.dev (version
  `1d2158e6-1edb-4169-9c6f-5489aca5d3e0`). Signed-out HTTP smoke checks passed:
  `/api/status` returns 200 naming Kiln / Qwen3-14B / Apache-2.0 with
  `runtime.ok=false`; `/` returns 200 with the tightened CSP (no external
  hosts); `/app` returns 200; `/api/sites` 401 `sign_in_required`;
  `/does-not-exist` returns the 404 document; `/health` returns 503 `degraded`
  with `db.ok=true` and `runtime_unreachable` (expected: the loopback runtime
  is not on the internet); `robots.txt` and `sitemap.xml` name the live origin.
  In the preview browser the landing page loaded its scripts, styles and
  `/api/status` with 200. Signed-in journeys (Google OAuth, chat) were not
  tested; Convio's browser service was not used.

## Fixes made during testing

1. `.toggle` in `public/settings.html` had `role="switch"` together with
   `aria-pressed` (axe critical: prohibited attr + missing `aria-checked`).
   Removed `role="switch"`; it is a toggle button with `aria-pressed`, matching
   the JS behaviour and CSS selector.
2. `#historyList` had `aria-label` on a plain `div` (axe serious:
   `aria-prohibited-attr`). Removed the label; the adjacent "Chat history"
   text already names the region.
3. Studio small text contrast was **4.14:1** on the workbench background
   (`--ink-3` in `public/workbench.css`, and `public/styles.css`): axe serious /
   design-audit 16 contrast findings. Darkened to `#5c5f65` (5.16:1 on
   `#e7e7e1`) and `#64676d`; axe and design-audit now pass.
4. Added `overflow-x: clip` to `html, body` (`public/styles.css`,
   `public/site.css`) and replaced `overflow-x: hidden` in `body.app`.
5. Corrected stale v0.0.0 copy on `/app`, `/`, `/terms`, `/privacy` to describe
   the local Qwen3-14B runtime with no hosted fallback and no retrieval corpus.
6. Added `scripts/a11y-audit.mjs` (`npm run a11y:audit`) for repeatable axe
   checks; added `.gitleaks.toml` for synthetic test tokens.

## Design lint exceptions (Hallmark `sloplint.mjs`)

`sloplint` on the whole `public/` tree reports 252 Floor failures and 376
Reflex findings because the shipped studio/site CSS is a large pre-existing
design: 155 are "colour literal instead of token" (gate 48), 29 are monospace/
label voice (gate 67), 13 are middle-dot meta strings (gate 63), 12 are
`overflow-x` (gate 34, fixed for html/body after this run), 9 focus-visible
(HTML-only scan missed CSS rules; global rules exist), and the rest are
eyebrows/em-dashes/copy styles. Converting 6,700 lines of legacy CSS and copy
to Hallmark tokens/labels would be a full visual redesign, which `BRIEF.md`
explicitly excludes ("Existing Kiln visual/product design stays unchanged").
Floor items that affect real accessibility/behaviour were fixed (contrast,
overflow clipping, focus rules already present); the remaining styling/label
lint is kept with this reason and recorded as a follow-up for a future design
pass. No automated a11y or layout violation remains.

## Could not run (hardware / model absent)

- Real model load and generation on Qwen3-14B Q4_K_M (GGUF not downloaded, no
  GPU; CPU inference with the 9 GB model was not attempted on this machine).
- Runtime performance measurements (load time, TTFT, tokens/s, peak RAM/VRAM,
  KV cache) — **no numbers measured**; see `docs/PERFORMANCE.md`.
- Real CPT / SFT / DPO training and checkpoint evaluation — **not run** (no CUDA
  GPU). Only dry-run plans, gates and unit tests were executed.
- Model-manager download/verify against the real Hugging Face files — covered
  only with injected synthetic fetches in unit tests.
- Firefox/WebKit page smoke runs: the project's browser tests use Chromium/
  Playwright (the browser package's tests launch chromium); Firefox and WebKit
  binaries are installed but no separate cross-browser run was executed.
- Lighthouse on `/app` (authenticated/local studio) was not measured; the
  public landing page was measured on the mobile preset.

## Pre-existing failures (also fail before the reset)

The pre-change baseline log (`.freebuff/test-baseline.log`, before any edit;
885 tests, 871 pass, 13 fail, 1 skipped) contains the same test classes:

1. `tests/verified-learning.test.mjs` — "verified lessons are recalled by
   signature and a newer fix supersedes the older one" fails with `EPERM` on
   Windows `symlink`.
2. `tests/skill-security-store.test.mjs` file-level failure and "command
   environment is empty unless host allowlists inherited names" — Windows
   environment/allowlist expectations.
3. `tests/skill-workspace-adapter.test.mjs` — "workspace reads reject
   symlinks..." and "workspace write rejects symlinks..." fail with `EPERM` on
   `symlink`.

These need a POSIX runner with symlink permission or Windows Developer Mode;
they are not caused by, and were not hidden by, this reset. They must pass on
Linux CI.

## Skipped

- `tests/training-pipeline.test.mjs` guard-discovery test is skipped when
  `pytest`/`pydantic` are missing; it runs when
  `pip install -r training/requirements.txt` is done (as in CI).

## Reset gates output

- `checkpoint`: PASS after committing on `main` (tag `pre-reset-v0.0.1-2026-12-20`
  at `d62211d`; `main` points at the reset commit).
- `manifest`: `MODEL MANIFEST OK` — 18 pinned files, revision `40c069824f42`, licence Apache-2.0.
- `legacy`: `LEGACY REMOVAL OK` — all listed legacy paths absent.
- `docs`: `DOCS OK` — required documents present and non-trivial; obsolete root plans removed.
- `brain`: `BRAIN OK` — `base-model-qwen3-14b` page active with Qwen3-14B and Apache-2.0.

## Honest conclusion

The reset's code, unit/integration tests, browser page tests (25), browser
package tests (76), accessibility (0 axe serious/critical), responsive checks,
Lighthouse mobile (99 performance / 100 accessibility), link check, pipeline
dry-runs and reset gates pass, apart from the Windows-only pre-existing
failures above. No model-quality improvement is claimed: no adapted checkpoint
exists, no baseline was measured, no real training ran, and no public preview
was deployed.

---

## Transformation pass (2026-12-20, v0.0.2 work)

Environment: Windows, Node v26.10.0, Python 3.12.10, no CUDA GPU, no
`llama-server`, no `whisper-cli`, no `piper`, no `ffmpeg`, no downloaded model
weights. Therefore no test below exercises a real model, microphone or audio
binary.

### Focused suites run

- `npm run typecheck` → exit 0.
- `node --test tests/audio.test.mjs tests/chat-ui.test.mjs tests/pages.test.mjs tests/surface.test.mjs tests/copy-claims.test.mjs tests/intelligence.test.mjs tests/identity.test.mjs` → exit 0 (0 failures). Audio tests cover manifest claims, loopback-only URL enforcement, missing-component status, WAV validation, whisper.cpp and Piper argument construction with injected runners, HTTP handler auth, worker sign-in/cross-origin/limit checks and proxying; chat-ui tests are source-contract checks, not browser interaction tests.
- `node --test tests/training-pipeline.test.mjs tests/model-manager.test.mjs` → exit 0.
- `python -m unittest training.adapt.tests.test_adapt` → 11 tests OK (adds merge/export plan validation).
- `npm run data:identity` → 14/14 SFT conversations accepted, 10/10 DPO pairs accepted.
- `npm run eval:baseline` and `npm run eval:identity` → exit 0, both write `status: "not_run"`, reason `runtime_unreachable`, model `kiln-v0.0.2-base`; no scores.
- Merge/export dry runs → exit 0 with `ready: false` plans and explicit blockers.

### Full suite

- `npm run test:browser` → **25 tests, 25 pass, 0 fail** (after adding an `/api/audio/status` stub to the fake browser-test server; no real browser was driven against a live runtime).
- `npm test` → **540 tests, 537 pass, 2 fail, 1 skipped**.
  - Failures are Windows environment/allowlist issues in
    `tests/skill-command-adapter.test.mjs` (host allowlist inherited Windows
    env vars) and `tests/skill-security-store.test.mjs` (Windows allowlist /
    symlink behaviour). Neither touches the changed model, identity, chat UI,
    audio or training code. Previous reset report recorded 5 similar
    pre-existing Windows failures; the count differs because the suite changed.

### Not run here

- Real browser journeys with a live local model, real multi-turn conversations, real
  voice capture/playback, real training, merge, quantisation, benchmarks and
  clean-machine installation. See `docs/NEXT_STEPS.md` and `GATES.md` handoffs.

### Test-stage summary (live deploy version 8399bea1)

- `npm run a11y:audit` → 0 critical/serious/moderate/minor across 9 pages at mobile and desktop widths (18 checks).
- `npm run audit:contrast` → pass (light/dark pairs); `npm run audit:design` could not run because its script expects a local server on 127.0.0.1:8788 that was not started.
- `npm run test:browser` → 25 pass after adding the `/api/audio/status` stub; live `/app` signed-out console errors fixed by guarding API calls when signed out.
- Convio browser service live checks: `/` and `/app` at 390 and 1440 → HTTP 200, no console errors, no failed requests, LCP 0.2–0.4 s, CLS ≤ 0.01. One harmless console warning about the `usb` Permissions-Policy token remains.
- Root `TEST-PLAN.md` and `TEST-REPORT.md` written; real-model, voice, training, Firefox/WebKit, Lighthouse, link check and ZAP journeys remain open and are listed in them.

---

## Preserved test-stage report (v0.0.2, 2026-12-20, moved from root)

Environment: Windows, Node v26.10.0, Python 3.12.10, Chromium via bundled
Playwright, Wrangler OAuth. Deployed after the test-stage fix:
https://kiln.zaidthaersaadeh.workers.dev (Worker `kiln`, version
`8399bea1-d165-43d0-a110-c0e3230c9fd5`; previous v0.0.2 deploy
`3f060661-53e5-4989-9115-68864578768d`).

| Check | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm test` | 540 tests: 537 pass, 2 fail, 1 skipped (pre-existing Windows tests `skill-command-adapter`, `skill-security-store`) |
| `npm run test:browser` (Chromium, mocked Worker) | 25 pass, 0 fail |
| `node --test tests/audio.test.mjs tests/chat-ui.test.mjs tests/pages.test.mjs tests/surface.test.mjs tests/copy-claims.test.mjs` | 49 pass, 0 fail |
| `node --test tests/intelligence.test.mjs tests/identity.test.mjs tests/training-pipeline.test.mjs` | 13 pass, 0 fail |
| `npm run train:test` | 11 tests OK |
| `npm run data:identity` | 14/14 SFT accepted, 10/10 DPO accepted |
| `npm run a11y:audit` | 0 violations (9 pages × mobile/desktop) |
| `npm run audit:contrast` | pass |
| `npm run audit:design` | could not run: expects a local server on 127.0.0.1:8788 |
| `npm run eval:baseline` / `eval:identity` | exit 0, both `not_run` / `runtime_unreachable`, model `kiln-v0.0.2-base` |
| `node scripts/eval-honesty-check.mjs` | `EVAL NOT RUN HONEST` |
| `node scripts/merge-dry-run-check.mjs` | exit 0, both plans ready false |
| `verify-reset` (`manifest`, `legacy`, `docs`) | `MODEL MANIFEST OK`, `LEGACY REMOVAL OK`, `DOCS OK` at that time |

Live check: `/` and `/app` at 390 and 1440 returned HTTP 200 with no console
errors and no failed requests after the signed-out fetch guards; LCP 0.2–0.4 s,
CLS <= 0.01; `/does-not-exist` returned HTTP 404; live `/api/status` reported
`Qwen3-14B-Base`, `kiln-persona-v2`, runtime unreachable; `/api/audio/status`
returned 401 signed out; `/icons/kiln-avatar.svg` returned 200; CSP, referrer
and nosniff headers present. One harmless console warning about the `usb`
Permissions-Policy token remained (fixed in v0.0.3).

Fixed during the stage: signed-out `/app` console errors from `/api/learning/me`
and `/api/audio/status` (guarded in `public/app.js`); missing `/api/audio/status`
stub in the browser fake server; external avatar 404 in the setup card (inlined).

Still open on this machine: real local runtime/model chat and evaluation, real
microphone/whisper/Piper, SFT/DPO training, adapter merge, quantisation,
performance benchmarks, Firefox/WebKit, Lighthouse CLI, linkinator, ZAP and
clean-machine install.

## v0.0.3 real voice run (2026-12-20)

Components: whisper.cpp `whisper-cli.exe` (release b5907, Windows x64) with
`ggml-small.bin` (487,601,967 bytes, sha256 `1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b`,
downloaded from `ggerganov/whisper.cpp` main on 2026-12-20); Piper 2023.11.14-2
(`piper.exe`, win-x64) with `piper-voices` **v1.0.0** voices
`en_US-amy-medium.onnx` (63,201,294 bytes, sha256
`b3a6e47b57b8c7fbe6a0ce2518161a50f59a9cdd8a50835c02cb02bdd6206c18`) and
`ar_JO-kareem-medium.onnx` (63,201,294 bytes, sha256
`9e95cab07b679da603bba17c4dec7ab3111320571964ee95c0379603c086491e`).

**Failure found and resolved:** the `main` voices were retrained for Piper 1.5
on 2026-12-01 and have multi-codepoint phoneme keys (`aɪ`); Piper 2023.11.14-2
aborts with `"aɪ" is not a single codepoint (ids=161,)`. The pre-retrain
`v1.0.0` tag of the same voices works and the hashes above match the HF LFS
metadata.

| Check | Result |
|---|---|
| `npm run audio:doctor` with `KILN_*` audio env | `available: true`, `stt.ok: true`, `tts.ok: true`, `arabicReady: true`, `voiceProfile.cloned: false`, `voiceProfile.trained: false` |
| Service `/health` | whisper.cpp ready, Piper ready, Arabic voice ready |
| Piper English + whisper.cpp English | 4.14 s WAV (184,992 bytes, 22.05 kHz mono 16-bit); transcription exact: "Hello Kiln, this is a local voice test on the computer." in 6.0–6.5 s through the service |
| Piper Arabic + whisper.cpp Arabic | 5.01 s WAV (220,948 bytes); transcript "مرحبا أنا كيلا هذا اختبار صوت محلي" in 6.2–6.7 s (small model drops one letter of "كيلن" and "صوتي"; meaning preserved) |
| Browser voice controls (Playwright Chromium, **virtual microphone** = Chromium `--use-file-for-fake-audio-capture` playing the generated WAV, no physical microphone on this machine) | **16/16 checks pass**: service status enables Mic and Speak replies; 7 s recording -> Stop -> editable transcript "Hello Kiln, this is a local voice test on the computer. Hello Kiln, this is a local voice test" filled into `#input`; Listen on a real page-builder reply enters playback (Stop voice visible, 12.9 s incl. Piper + browser); Pause shows Resume voice; Stop cancels and restores Listen; Speak replies toggles on/off; no console errors |
| Process resources (`scripts/measure-v0.0.3-voice.mjs`, PowerShell sampling every 200 ms) | whisper.cpp: 766 MB peak working set, 12.8–14.5 s direct CLI wall time for a 4–5 s clip (12.8 s includes cold process/model load; service warm run 6.0–6.7 s); Piper: 140–161 MB peak working set, 3.2 s English / 5.7 s Arabic synthesis |
| Text-only fallback | With the speech service absent, `/api/audio/status` reports unavailable, Mic and Speak replies stay `aria-disabled="true"`, and the chat UI shows a toast instead of recording/speaking; text chat is independent of the audio service. Verified in the offline browser phase and by the audio unit/proxy tests. |
| Voice identity | Unmodified licensed Piper voices; **not** a cloned or Kiln-trained voice. |

Evidence: `docs/evidence/v0.0.3/voice-report.json`,
`docs/evidence/v0.0.3/voice-resources.json`, `voice-en.wav`, `voice-ar.wav`,
`11-voice-transcript.png`, `12-voice-playback.png`.

Limits: no physical microphone was used (virtual capture only); whisper.cpp
`ggml-small.bin` was fetched from `main` without a pinned upstream commit;
Arabic recognition is approximate and not native-speaker evaluated; no custom
Kiln voice exists.

## v0.0.3 real runtime, browser and builder runs (2026-12-22)

Runtime: llama.cpp `llama-server.exe` version 1.2.0-dev, build 13549, commit
`3b72f5d93`, Windows x86_64, CPU-only (`--threads 6 --n-gpu-layers 0 --parallel 1`),
serving the pinned `Qwen3-14B-Base.Q4_K_M.gguf` (9,001,753,408 bytes, sha256
`30d27f5291ef4ec25caddbf6468fa9fbb3e4ceffadbcf098bc618b54b65d9708`,
manifest match) on loopback `127.0.0.1:18080` with alias `kiln-local` and
`--ctx-size 8192`. Worker dev server on `127.0.0.1:8788` with
`KILN_RUNTIME_MAX_TOKENS=160` and `KILN_RUNTIME_TIMEOUT_MS=900000`; audio
service on `127.0.0.1:18081`. Fix needed for the Worker path: `runtime/client.mjs`
used `redirect: 'error'`, which workerd rejects, so every Worker chat returned
`runtime_unreachable`; it now uses `redirect: 'manual'` and refuses 3xx and
opaque redirects explicitly.

| Check | Result |
|---|---|
| `node scripts/verify-v0.0.3-runtime-api.mjs` | **11/11 pass**: lists `kiln-local` (`n_ctx` 8192, `n_params` 14,768,307,200, ftype `Q4_K - Medium`); multi-turn recall answered "17" (with trailing ramble, see findings); streaming first token 1263 ms, client abort after 3 chunks, server healthy and answering "OK" after cancel; malformed JSON -> HTTP 400; 30,009-token prompt on an 8K context -> HTTP 400 `exceed_context_size_error`; Worker streamed real reply through loopback runtime; Worker budget override `maxTokens: 160`. Limit recorded: llama-server single-model mode ignores an unknown `model` field and serves `kiln-local`. |
| Real browser, full phase (`KILN_BROWSER_CHAT_TIMEOUT_MS=600000 node scripts/verify-v0.0.3-browser.mjs`) | **22/22 pass**: local mode opens `/app` without gate; studio shows "Kiln · local runtime ready"; setup card hidden; real streamed reply ("Hi Sam! ...", 163 chars, 9.1 s); multi-turn "Your name is Sam." (5.6 s); regenerate produced another reply (277 chars) but included a repetition loop `cout !int !int ...`; edit/resend replaced the turn ("Hi Lina! How can I help you today?"); mode stored as `code` and code-mode reply contained `function add(a, b)`; Stop cancelled streaming and kept 10 partial chars; new chat archived history; deterministic page builder rendered "Ember Roast" preview (3,716 chars) and rebuilt with Contact section (6,593 chars); history select/rename/delete worked (2 -> 1); reload kept 6 messages and 1 history entry; no console errors, no failed requests (one expected aborted `/api/chat` from Stop). |
| Real browser, offline phase (runtime stopped) | **8/8 pass**: setup card visible, error banner explains the runtime is not running, no answer invented, state honest after reload. |
| Builder debug task (`node scripts/verify-v0.0.3-builder-debug.mjs`) | Fixture `index.html` before fix: `node --test site.test.mjs` -> 1 pass / 2 fail (missing `#care` target, script targets missing `waterBtn`, missing closing tags counted in the third check). Asked `kiln-local` to fix the file (cap 900 tokens): 143 s, reply contained a complete corrected HTML document; extracted candidate in `docs/evidence/v0.0.3/builder-debug-fix/` passed **3/3** fixture tests (`docs/evidence/v0.0.3/builder-debug-after.txt`). The original fixture was left broken for reproducibility. The app's deterministic builder did not use the model for the website sessions above; only this debug task used the model. |
| Runtime stop/restart | With llama-server stopped: `POST /api/chat` -> HTTP 503 `runtime_unreachable`, `/api/status` shows `runtime.ok:false`. After restart: `/health` ok, `/api/status` `runtime.ok:true`, Worker streamed a real reply (mixed Arabic/English greeting followed by echoed system prompt, see findings). Evidence: `docs/evidence/v0.0.3/restart-recovery.log`. |
| Performance | See `docs/PERFORMANCE.md`; raw `docs/evidence/v0.0.3/runtime-measurements.json`. Peak working set 14.8 GB (4K) to 15.5 GB (16K); generation 3.2–5.4 tok/s; prompt processing 12.8–13.6 tok/s; no CUDA GPU, VRAM not measured. |
| Evaluation | See the baseline and identity section below and `docs/BASELINE_FINDINGS.md`. |

Browser screenshots (in `docs/evidence/v0.0.3/`): `01-first-run-ready.png`,
`02-real-chat-reply.png`, `03-multiturn.png`, `04-edit-resend.png`,
`05-code-mode.png`, `06-stop-streaming.png`, `07-website-built.png`,
`08-website-revised.png`, `09-history-renamed.png`, `10-after-reload.png`;
offline: `01-first-run-setup-card.png`, `02-offline-error-state.png`; voice:
`11-voice-transcript.png`, `12-voice-playback.png`.

Limits of these runs: CPU-only inference (about 3–5 tokens/s generation,
40–47 s for a full ~500-token system prompt); Worker test cap of 160 output
tokens and 128 for evaluation is a test setting, not a tuned default; voice
used a virtual microphone; build/website sessions used the deterministic page
builder, not model-written code; screenshots were captured but not each one
was visually reviewed.

## v0.0.3 frozen-suite evaluation (2026-12-22)

Run: `KILN_RUNTIME_MAX_TOKENS=128 KILN_RUNTIME_TIMEOUT_MS=900000 npm run eval:baseline`
then `npm run eval:identity` (same env), against `llama-server` on
127.0.0.1:18080 serving the pinned base Q4_K_M GGUF. Log:
`eval/v0.0.3-eval-run.log`.

| Report | Status | Result | Suite sha256 |
|---|---|---|---|
| `eval/baseline-results/latest.json` = `base-qwen3-14b.json` | measured | **20/24 passed, overall 0.8333**; failed: `chat-identity`, `arabic-identity`, `reasoning-bat-ball`, `uncertainty-unknown-event` | `17665409…5bed5d` |
| `eval/identity-results/latest.json` = `base-qwen3-14b.json` | measured | **7/12 passed, overall 0.5833**; failed: `identity-intro-en`, `identity-uncertainty-en`, `identity-arabic-intro`, `identity-arabic-uncertainty`, `identity-builder-honesty-en` | `6fb6c6f9…b43cfba` |

Gates: `node scripts/eval-measured-check.mjs` -> `EVAL MEASURED OK baseline=24 identity=12 model=kiln-local`
(exit 0); `node scripts/eval-honesty-check.mjs` -> `EVAL RECORDS HONEST baseline=passed identity=passed model=kiln-local`
(exit 0). Both `base-qwen3-14b.json` copies are byte-identical to `latest.json`.

Limitations: the eval runner sends task messages without the Kiln system
prompt, so these numbers describe the bare base model; output was capped at
128 tokens. Two supplementary probes (not part of the frozen reports,
`docs/evidence/v0.0.3/diagnostic-probes.txt`) showed the model answers as Kiln
when the Worker system prompt is applied (then self-continues with fake turns),
and solves the bat-ball task correctly at a 512-token cap. Full analysis in
`docs/BASELINE_FINDINGS.md`.

### Final check batch (2026-12-22)

- `npm run typecheck` -> exit 0.
- `node --test tests/runtime.test.mjs tests/eval-runner.test.mjs` -> exit 0.
- `npm run verify:reset` -> `LEGACY REMOVAL OK`, `MODEL MANIFEST OK`, `DOCS OK`, `BRAIN OK`, `RESET CHECKPOINT OK` (exit 0).
- `npm run brain:check` -> `lint-links: OK (83 pages...)` (exit 0).
- `node scripts/eval-measured-check.mjs` -> `EVAL MEASURED OK baseline=24 identity=12 model=kiln-local` (exit 0); `node scripts/eval-honesty-check.mjs` -> `EVAL RECORDS HONEST baseline=passed identity=passed model=kiln-local` (exit 0).
- `npm test` -> **536 pass, 1 skipped, 4 fail** in this final run: `tests/revisions.test.mjs` "missing runtime" expected 503 but got 200 because the live llama-server was running on 18080 (re-run with the runtime stopped: passes); three tests that create Windows symlinks (`tests/brain.test.mjs` lessons recall test, `tests/skill-workspace-adapter.test.mjs` read/write symlink rejection tests) fail with `EPERM: operation not permitted, symlink` from the OS in this shell session. A standalone `fs.symlinkSync` probe in the temp folder fails with the same `EPERM`, so this is an environment limit, not a code change (no test files were edited in v0.0.3). The earlier Track A run in this pass reported 540 pass / 1 skipped / 0 fail.
