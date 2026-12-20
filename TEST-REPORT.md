# TEST-REPORT — Kiln (2026-12-20)

Environment: Windows, Node v26.10.0, Python 3.12.10, Chromium via bundled
Playwright, Wrangler OAuth. **Not present:** CUDA GPU, base weights/GGUF,
`llama-server`, `whisper-cli`, `piper`, Firefox/WebKit browsers, Docker,
OSV-Scanner, Semgrep, Lighthouse CLI, pip-audit.

Deployed after the test-stage fix:
**https://kiln.zaidthaersaadeh.workers.dev** (Worker `kiln`, version
`8399bea1-d165-43d0-a110-c0e3230c9fd5`; previous v0.0.2 deploy
`3f060661-53e5-4989-9115-68864578768d`). Git commits on `main`:
`8ef948a` (core), `0ceedf2` (security docs), plus the test-stage fix commit
(app.js signed-out API guards, TEST-PLAN/TEST-REPORT).

## What ran, with real results

| Check | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm test` | 540 tests: **537 pass, 2 fail, 1 skipped**; failures are pre-existing Windows allowlist/env tests (`skill-command-adapter`, `skill-security-store`), unrelated to changed code |
| `npm run test:browser` (Chromium, mocked Worker) | **25 pass, 0 fail** |
| `node --test tests/audio.test.mjs tests/chat-ui.test.mjs tests/pages.test.mjs tests/surface.test.mjs tests/copy-claims.test.mjs` | **49 pass, 0 fail** (audio: 9 mocked service/proxy tests) |
| `node --test tests/intelligence.test.mjs tests/identity.test.mjs tests/training-pipeline.test.mjs` | **13 pass, 0 fail** |
| `npm run train:test` | **11 tests OK** (merge/export dry-run plans) |
| `npm run data:identity` | 14/14 SFT conversations accepted, 10/10 DPO pairs accepted |
| `npm run a11y:audit` (axe via Playwright, 9 pages × mobile/desktop) | **0 critical, 0 serious, 0 moderate, 0 minor** violations |
| `npm run audit:contrast` | pass (light and dark pairs) |
| `npm run audit:design` | **could not run**: script expects a local server on 127.0.0.1:8788 (connection refused), not started by the script here |
| `npm run eval:baseline` / `eval:identity` | exit 0, both honestly `not_run` / `runtime_unreachable`, model `kiln-v0.0.2-base` (24 + 12 tasks, no scores) |
| `node scripts/eval-honesty-check.mjs` | `EVAL NOT RUN HONEST` |
| `node scripts/merge-dry-run-check.mjs` | exit 0, both plans ready false |
| `npm run verify:reset` gates (`manifest`, `legacy`, `docs`) | `MODEL MANIFEST OK`, `LEGACY REMOVAL OK`, `DOCS OK` |

## Deployed live check (Convio browser service)

- `/` at 390 and 1440: HTTP 200, **no console errors, no failed requests**;
  LCP 0.3–0.4 s, CLS 0–0.01, title/description/OG image present. Screenshot
  captured (landing rendered as designed).
- `/app` at 390 and 1440: HTTP 200, **no console errors, no failed requests**
  after guarding signed-out `/api/learning/me` and `/api/audio/status` fetches;
  LCP 0.2–0.3 s, CLS 0–0.01.
- One console warning remains on all pages: `Permissions-Policy` header names
  `usb` which the browser does not recognise. Low severity; harmless.
- Live `/api/status`: `runtime.ok=false` (`runtime_unreachable`) with install
  steps; model `Qwen3-14B-Base`, Apache-2.0, personality `kiln-persona-v2`.
  `/api/audio/status` returns 401 signed out (expected). `/icons/kiln-avatar.svg`
  returns 200. `Permissions-Policy` shows `microphone=(self)`.
- Note: a live check immediately after deploy briefly returned the previous
  worker version; a cache-busted request confirmed the new version.

## Failed and fixed during this stage

1. **Signed-out studio console errors:** `/api/learning/me` and
   `/api/audio/status` returned 401 on `/app` for signed-out visitors, appearing
   as console/failed-request errors in the live browser check. Fixed in
   `public/app.js` (skip those fetches when signed out; speech state shows a
   sign-in message), redeployed, re-checked at 390/1440: clean.
2. Browser test fake server lacked `/api/audio/status`; added a stub returning
   `available:false`, so the console stays clean and tests pass 25/25.
3. Index setup avatar was referenced as an external `/icons/kiln-avatar.svg`
   which the fake browser server did not serve (404 console error); inlined the
   SVG in the setup card, kept the standalone asset for direct use. Browser
   tests returned to 25/25.

## Journeys still open (cannot be proven on this machine)

- Real multi-turn chat with the local Qwen3-14B-Base runtime, real baseline and
  identity evaluation, real regenerate/edit/voice clicks against a live model.
- Real microphone recording, whisper.cpp transcription, Piper playback and
  Arabic voice output.
- Real SFT/DPO training, adapter merge, GGUF quantisation Q4/Q5/Q6 and
  measured performance.
- Firefox and WebKit runs; Lighthouse CLI on mobile; linkinator crawl; OWASP
  ZAP dynamic scan.
- Builder/agent website and app journeys driven by a real local model.

See `TEST-PLAN.md` for all journeys/cases and `docs/NEXT_STEPS.md` for exact
handoff commands. `docs/TEST_REPORT.md` remains the detailed engineering log.
