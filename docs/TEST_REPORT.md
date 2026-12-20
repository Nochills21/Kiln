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
