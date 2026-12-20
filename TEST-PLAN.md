# TEST-PLAN — Kiln (2026-12-20)

Scope: Kiln is a local-first Worker app whose real chat, voice and build
journeys require the user's local runtime (`llama-server` on loopback and the
optional audio service). This plan states which journeys can be proven on this
machine and which need the runtime handoff in `docs/NEXT_STEPS.md`.

## Environment limits

- Present: Node 26, npm, Python 3.12, Chromium via bundled Playwright,
  `gitleaks`, Cloudflare Wrangler login.
- Absent: CUDA GPU, base weights/GGUF, `llama-server`, `whisper-cli`, `piper`,
  Firefox/WebKit browsers, Docker, Lighthouse/linkinator network runs.
- Therefore AI-dependent journeys are tested with mocked Workers/browser
  servers and source contracts here; real-model journeys stay open and are
  listed in `TEST-REPORT.md`.

## Journeys and cases

| # | Journey | Happy path | Edge / failure cases | Correct result | Tested here |
|---|---|---|---|---|---|
| J1 | First run and status | Studio opens, shows setup card when runtime is down with real commands | Offline shell, status fetch failure, runtime ready hides card | No fake capabilities; clear status and recovery steps | Browser page tests + source tests (runtime down mocked) |
| J2 | Multi-turn chat with streaming | Send message, stream tokens, stop generation | Runtime 503, offline TypeError, empty input, stop mid-stream | Reply streams; errors explain clearly; no hosted fallback | Worker/unit tests + mocked browser chat route; real runtime not run |
| J3 | Conversation management | New chat archives current; open archived chat; rename current and saved chat; delete current and saved chat | Empty/whitespace rename, rename while streaming, delete while streaming, XSS in title | Titles escaped; state persists; old chats recoverable | Source contracts + localStorage/account browser tests (UI actions not clicked in real browser) |
| J4 | Regenerate and edit/resend | Regenerate last reply; edit a user turn and resend from there | Regenerate while streaming, edit non-user, cancel edit | Later turns removed from edited point; input editable before send | Source contracts; not clicked in browser here |
| J5 | Code response controls | Fenced code renders with language label and Copy code | Clipboard blocked, copy while citations present | Copies code text only; toast explains block | Source contract + markdown tests; not clicked in browser here |
| J6 | Modes | Select chat/build/code/reason; choice persists | Unknown mode value | Worker accepts only fixed set, falls back to content heuristic | Worker source + typecheck; mode behaviour with real model unverified |
| J7 | Memory and privacy | Remember fact, recall locally, clear data, export only active account | Legacy backup preserved, private memories stay local | No cross-account leak | `tests/memory-page-browser.test.mjs` across settings/memories/studio; 25 pass |
| J8 | Local speech | Speech status, record, editable transcript, Listen/pause/stop, Arabic voice guard | Service absent, mic denied, oversized WAV, missing Arabic voice, timeout | Text-only fallback; disabled controls explain why; no cloud STT/TTS | `tests/audio.test.mjs` (mocked runners/HTTP/worker); real mic/binary not run |
| J9 | Training preparation | Identity SFT/DPO pass gates | Unknown licence, duplicates, contamination, missing consent | Accepted/rejected counts match gates | `npm run data:identity`; Python tests 11 OK |
| J10 | Model handoff | Merge/export dry-run plans validate against pinned manifest | Missing adapter, missing merged dir, bad quant, wrong base revision | Prints explicit blockers, never pretends weights exist | `scripts/merge-dry-run-check.mjs`; `npm run train:test` |
| J11 | Evaluation honesty | Eval runners write not_run with reason when runtime absent | Missing runtime, stale model label | No invented scores | `scripts/eval-honesty-check.mjs` |
| J12 | Public pages, accessibility, responsive | Landing, legal, studio shell load; keyboard focus; 390/1440 widths | Console errors, failed requests, serious axe violations | Zero serious/critical axe findings, no console errors | Browser tests, a11y/design audits, deployed check where available |

## Adversarial and limit cases

- Long prompt/body: worker 512 KB JSON cap, 20,000 character conversation cap,
  20 MB audio cap, 2000 character speak cap, 2000 character custom
  instructions, prompt under 4000 characters — covered by server code/tests.
- Rate limits: 80 chat/day, 20 research/day, 40 share/day, 40 audio/day —
  enforced server-side with in-memory/D1 counters.
- Tool/service failures: runtime down → 503 with install steps; audio down →
  503 `audio_unreachable` with install steps; missing whisper/Piper → 400/503
  install hints; timeouts → 504; browser clipboard/mic denial → toast.
- Prompt injection and generated code sandboxing: documented open item needing
  a loaded model and isolated runner; not claimed as verified.

## Re-run commands

```bash
npm run typecheck
npm test
npm run test:browser
npm run a11y:audit
npm run audit:design
npm run audit:contrast
npm run train:test
npm run data:identity
node scripts/eval-honesty-check.mjs
node scripts/merge-dry-run-check.mjs
npm run deploy:check
```
