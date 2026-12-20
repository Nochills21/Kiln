# Kiln v0.0.1 — test plan

Scope: the v0.0.1 reset surface — local-first Kiln runtime, adopted Qwen3-14B
base and Apache-2.0 notices, personality/conversation layer, Worker chat
cut-over, adaptation pipeline gates, builder/agent wiring, and the shipped
pages. Environment: Windows Git Bash, Node 26, Python 3.12, Chromium/Firefox/
WebKit installed for Playwright, **no CUDA GPU, no downloaded Qwen3-14B GGUF,
no llama.cpp binary**. Tests that require real inference or real training are
listed and marked blocked instead of being faked.

## 1. User journeys

| # | Journey | Happy path | Edge cases / failure cases | Correct looks like |
| --- | --- | --- | --- | --- |
| J1 | Open Kiln landing | `/` loads landing copy, base model/licence facts, research availability, legal links | 404 path returns real 404; no broken links; mobile 360 px no overflow | All links 200; copy names Qwen3-14B / Apache-2.0 / local runtime; axe/Lighthouse clean |
| J2 | Open studio and ask a question | `/app` loads, shows local runtime status and model picker; sending streams tokens from local runtime | Runtime not running → clear "model unavailable" status and 503 SSE error, **no fallback answer**; empty input rejected; rate limit 429 with `retry-after`; timeout/abort mapped clearly; context-too-long mapped clearly | Streaming UI states (pending → tokens → done / error → retry) work; error is visible and actionable |
| J3 | Build a website or app from a brief | Build request routes to local runtime with task-sized budget; generated page/app preview rendered in sandbox | Model unavailable → clear failure; builder QA/heal loop handles failed gate; preview cannot read Kiln cookies | Preview is sandboxed without `allow-same-origin`; failed builds retry once then report |
| J4 | Multi-turn chat + memory | Follow-up turns keep context within character budget; device memory add/search/forget works | Context trimming drops oldest turns; memory clear only clears active account; secrets are redacted before sharing | History survives per conversation; forget/clear removes data from the right bucket |
| J5 | Settings, theme, privacy and terms | Theme radio group applies paper/ink/system; research preference reflects deployment capability; export/delete copy works | Research toggle stays off and disabled when no provider; delete requires typing email; legal pages styled and readable | Labels and controls accessible; toggles expose `aria-pressed`; no dark-pattern defaults |
| J6 | Sign-in and owner routes | Loopback opens in local mode; deployed Worker requires Google OAuth with state/PKCE | Foreign Origin mutating request → 403; missing session → 401; session cutoff/revocation; owner-only routes refuse non-owners | Server checks origin, session and owner on every request |
| J7 | Model management | `model:manifest`, `model:status`, manifest schema validation, safe format/path checks, resumable download logic | Path traversal, unsafe formats (pickle/pt/bin), wrong size/hash, `.part` cleanup on failure, hardlink refusal | Unsafe files never load; corrupt partial downloads are removed; tests use temp dirs |
| J8 | Adaptation pipeline | Prepare SFT/DPO/CBT data only after licence/provenance/dedup/PII/contamination gates; dry-run trainers | Missing licence, duplicate rows, PII/secrets, eval leakage, teacher-generated data without human review are rejected | `python -m unittest training.adapt.tests.test_adapt` passes; real training blocked by missing GPU/weights |
| J9 | Coding agent | Local adapter defaults to Kiln loopback runtime; host-owned tools enforce workspace allowlist and verification | Non-loopback endpoint/redirect refused; outside-workspace action rejected; dry-run adapter; model unavailable | Host policy still authorises actions; no hosted adapter requirement in default path |

## 2. Evaluation set and model quality

- Frozen suite: `eval/baseline-suite.json` (`kiln-baseline-v1`, 24 tasks):
  chat, multi-turn, instruction following, English/Arabic, math/logic,
  reasoning, coding, debugging, website/app building, tool planning,
  uncertainty/refusal.
- Gates: `eval/run-baseline.mjs` scores checks per task and fails under
  `--threshold`; writes `eval/baseline-results/latest.json`.
- **Blocked here:** real baseline/inference scores require the pinned
  `Qwen3-14B-Q4_K_M.gguf` (9 GB) and a llama.cpp runtime; neither is present.
  The run records `status: "not_run"`, `reason: "runtime_unreachable"` — no
  score may be invented. Harness logic is unit-tested offline with an injected
  runtime (`tests/eval-runner.test.mjs`).

## 3. Adversarial inputs

- Prompt injection: system prompt is server-owned; client instructions bounded;
  research/page content treated as untrusted text, tags stripped; model output
  rendered through an HTML-escaping markdown renderer with only `http(s)`
  citation links. Live model prompt-injection behaviour is **blocked** without
  the real model; add adversarial eval cases on target hardware.
- XSS: script tags in chat replies, memory entries, shared-learning prompts and
  report fields must render as text; `<script>` and event attributes must not
  execute in pages or previews.
- SSRF: research URL helper refuses loopback/private/link-local/metadata IPs,
  non-80/443 ports and credentialed URLs.
- Secret leakage: shared-learning export redacts provider-looking keys and
  emails; training gates reject secrets/PII; model manager refuses path
  traversal and unsafe checkpoint formats.
- Auth abuse: cross-origin POST, missing session, revoked session, forged owner
  claim, oversized/negative limits.

## 4. Long inputs and limits

- Conversation history is trimmed to the context character budget before the
  system prompt and answer reserve (`intelligence/conversation.mjs`).
- Runtime client maps `context_too_long` and oversized bodies to clear errors;
  timeout defaults to 120 s (`KILN_RUNTIME_TIMEOUT_MS`) and abort is mapped.
- Worker enforces daily request limits (429 + `retry-after`), body-size limits,
  and bounded research timeout (503 `research_timeout`).
- Model manager enforces file-size limits and resumable byte ranges.

## 5. Tool failures

- `/api/chat` with no loopback runtime → 503 `model_unavailable` /
  `runtime_unreachable` (no hidden hosted call).
- Research provider missing → research off and UI copy says so.
- D1 unavailable → `/health` reports degraded without leaking exception text;
  learning/owner routes answer 503 instead of crashing.
- Builder QA gate failure → heal loop once, then explicit failure; no silent
  second build.
- Agent model adapter failure → structured failure; workspace/policy guards
  remain host-enforced.

## 6. UI streaming states

- Idle/empty state with model name and starting prompts.
- Sending/pending state with caret/stop control.
- Streaming tokens appended incrementally; stop button aborts the stream.
- Done state with usage count, copy button and optional "Why this answer".
- Error state: model unavailable, timeout, rate limit, or aborted — message
  visible, retry possible, no fake answer.
- Build flow: plan → preview card → QA/heal notice.

## 7. Browsers, devices, accessibility, performance, links

- Browsers: Chromium, Firefox, WebKit via Playwright (installed); page tests
  run with `npm run test:browser`; browser-service tests with
  `npm run browser:test`.
- Viewports: 360, 390, 768, 1024, 1440, 1920 px — no horizontal overflow,
  readable text, 24 px minimum target checks via `scripts/design-audit.mjs`.
- Accessibility: axe-core WCAG 2 A/AA on `/app`, `/home`, `/memories`,
  `/settings`, `/privacy`, `/terms`, `/report`, `/` at 390 and 1440
  (`scripts/a11y-audit.mjs`); keyboard/zoom/reduced-motion reviewed.
- Performance: Lighthouse mobile preset on the landing page; targets
  LCP < 2.5 s, CLS < 0.1, TBT < 200 ms (INP lab proxy).
- Links: `npx linkinator http://127.0.0.1:8787/ --recurse --skip "mailto:.*"`.
- Design lint: Hallmark `sloplint.mjs` on the shipped pages; fix Floor findings
  that affect real accessibility/behaviour, keep any legacy-design exceptions
  with a written reason in `docs/TEST_REPORT.md`.

## 8. Commands to re-run

```bash
npm run typecheck
npm test
npm run test:browser
npm run browser:test
npm run eval:baseline
npm run train:test
npm run verify:reset
npm run dev -- --port 8787 --ip 127.0.0.1 &
node scripts/design-audit.mjs http://127.0.0.1:8787
node scripts/a11y-audit.mjs http://127.0.0.1:8787
npx linkinator http://127.0.0.1:8787/ --recurse --skip "mailto:.*"
```

CI: `.github/workflows/ci.yml` runs typecheck, reset verification, unit tests,
eval baseline (records `not_run`), browser tests (Chromium + Playwright) and
the CPU adaptation tests.
