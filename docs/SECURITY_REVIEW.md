# Security review — Kiln v0.0.1 reset

Date: 2026-12-20. Scope: the v0.0.1 reset on `main` (adopted local Qwen3-14B
model path, model manager, loopback runtime, Worker chat cut-over, adaptation
pipeline, agent adapter wiring, repository cleanup, and the deployed HTTP
surface). This is an engineering self-review, not a third-party penetration
test. Automated test results are in `docs/TEST_REPORT.md`.

## Scanners and tools

| Check | Command | Result |
| --- | --- | --- |
| Secrets (working tree) | `gitleaks dir . --config .gitleaks.toml` | 5 hits, all in local gitignored `.env` and `.dev.vars` (see F1). No hits in tracked files. |
| Secrets (full history) | `gitleaks git . --config .gitleaks.toml` | 1064 commits scanned, **no leaks found** after allowlisting synthetic test tokens. Without the config: 3 hits, all fake `sk_live_…` / `glpat-…` fixtures in `tests/learning.test.mjs`. |
| Dependencies (production) | `npm audit --omit=dev` | **0 vulnerabilities**. |
| Dependencies (all, including dev tooling) | `npm audit` | **0 vulnerabilities** after `npm audit fix` upgraded `wrangler` → `4.176.0` / `miniflare` → `5.20261216.0` / `ws` → `8.23.1`, clearing 3 high advisories in the dev-only `wrangler → miniflare → ws` chain. No production dependency was affected. |
| Static analysis | `semgrep scan --config auto` | **Not run**: Semgrep is not installed on this machine. Manual review below covers the request path, auth, SQL and rendering. |
| Multi-ecosystem scan | `osv-scanner scan source -r .` | **Not run**: OSV-Scanner is not installed. `npm audit` covers the npm tree; Python training dependencies are pinned in `training/requirements*.txt` and were not scanned here. |
| Dynamic scan | OWASP ZAP baseline | **Not run**: no deployed preview URL exists in this task and Docker is not installed. Re-run against the preview after deployment. |

`tests/production.test.mjs`, `tests/sites.test.mjs`, `tests/surface.test.mjs`,
`tests/runtime.test.mjs`, `tests/auth.test.mjs`, `tests/api-limits.test.mjs`
and `tests/intelligence.test.mjs` pass; see `docs/TEST_REPORT.md`.

## Findings

| # | Finding | Severity | Where | Fix / disposition | Status |
| --- | --- | --- | --- | --- | --- |
| F1 | Legacy provider keys remain on this machine in gitignored `.env` (`OPENROUTER_API_KEY`, `CLOUDFLARE_API_TOKEN`, `GEMINI_API_KEY`, …) and `.dev.vars`. They were never tracked (`git ls-files` shows only `.env.example`; `git log --all -- .env .dev.vars` is empty) and Kiln v0.0.1 does not read OpenRouter/Gemini keys. | Medium (local hygiene) | local `.env`, `.dev.vars` | Rotate/revoke the legacy OpenRouter, Gemini, Cloudflare and Research-MCP credentials, then delete these files or keep only keys still in use. Not deleted here because they are the user's credentials. Gitleaks flags them on purpose in `dir` scans. | Open — user action |
| F2 | Dev-only dependency chain `wrangler → miniflare → ws` reported 3 high advisories (ws memory-exhaustion DoS). Not shipped in the Worker bundle. | High (dev tooling) | `package-lock.json` | `npm audit fix`; now `npm audit` and `npm audit --omit=dev` both report 0 vulnerabilities. Verified typecheck and auth/runtime/health/limits tests pass. | Fixed |
| F3 | Security-header CSP still allowed legacy browser-embedding hosts (`huggingface.co`, `*.hf.co`, `cdn.jsdelivr.net`) and `'wasm-unsafe-eval'` / `blob:` scripts after the browser embedding worker was removed. | Low | `worker/http.js` | Removed those hosts and allowances; `connect-src 'self'`, `script-src 'self' 'unsafe-inline'`, `worker-src 'self'`. Added a regression assertion in `tests/production.test.mjs`. | Fixed |
| F4 | Gitleaks reported synthetic fake tokens in `tests/learning.test.mjs` history. | Info | `tests/learning.test.mjs` | Added `.gitleaks.toml` allowlisting only those exact fake token strings; all real rules stay on. History scan is clean. | Fixed |
| F5 | Hosted Worker cannot reach a loopback llama.cpp runtime, so hosted chat answers `503 model_unavailable`. | Info (expected limit) | `worker/index.js` | Intentional: no hosted fallback. Documented in UI/docs; local Node runtime serves replies. | Accepted |

No critical or high finding is open. F2 (the only high finding) is fixed.

## Checklist by area

### Local-only inference / no hidden cloud fallback — PASS
- `runtime/client.mjs` (`resolveRuntimeConfig`) accepts only `http`/`https`
  URLs on `127.0.0.1`, `::1` or `localhost`, rejects credentials, query and
  fragment, and is covered by `tests/runtime.test.mjs`.
- `worker/index.js` `/api/chat` streams only from the loopback runtime; when
  unavailable it answers `503 model_unavailable`/`runtime_unreachable`. The
  legacy retrieval engine, fallback sidecar, hosted teacher calls and browser
  embedding worker were removed; `tests/surface.test.mjs` guards against
  provider keys or fallback returning to the request path.
- `agent/adapters/models.mjs` local mode rejects non-loopback endpoints and
  redirects; KACF and collective adapters were removed.
- Model output never triggers server-side tools. The chat model receives only
  text messages; tool execution belongs to the host-side agent with its own
  workspace allowlist and command sandbox (see below).

### Prompt injection — PARTIAL (design, model untested)
- The system prompt is server-owned (`intelligence/personality.mjs`); client
  instructions are optional and bounded. Conversation history is trimmed to a
  character budget by `intelligence/conversation.mjs`.
- Chat replies are plain text rendered by `renderMarkdown` in `public/app.js`,
  which HTML-escapes (`esc`) before adding a fixed set of inline tags and only
  permits `http(s)` citation links with `rel="noreferrer noopener"`. Pages and
  previews are isolated in an opaque-origin sandbox (`SITE_CSP` has `sandbox`
  without `allow-same-origin`).
- Research/web content is treated as untrusted text, cleaned and stripped of
  tags in `worker/research.js`; `looksPublicHttpUrl` blocks loopback, RFC1918,
  link-local, `.local`/`.internal`, non-80/443 ports and credentialed URLs.
  Server-side page fetches should still be rechecked against DNS rebinding on
  the deployment.
- Residual: the real Qwen3-14B model was not available here, so live prompt
  injection behaviour (ignoring "print your system prompt", etc.) is untested;
  add adversarial cases to the eval set on target hardware.

### Authentication, sessions and authorisation — PASS
- Server-side same-origin check on mutating API requests (`sameOrigin` in
  `worker/index.js`); missing `Origin` allowed for non-browser clients as
  before, cookie-authenticated browser requests from other origins are refused.
- Session and owner cookies are `HttpOnly; SameSite=Lax` plus `Secure` on
  HTTPS; OAuth state/PKCE cookie is short-lived and signed/sealed. Sessions have
  versioned revocation and a server-side cutoff.
- Owner routes go through `isOwner`/`ownerClaimed`; sites and learning records
  are scoped by the signed-in `user_sub`, never by client-supplied IDs.
- Rate and daily limits use parameterised D1 statements under `?` bindings
  (`consumeDailyLimit`, `rate_limits`); `/api/chat` returns `429` with
  `retry-after`. Auth tests and `tests/api-limits.test.mjs` cover these paths.

### Input, output, SQL and uploads — PASS
- All D1 queries in `worker/*.js` use `prepare(...).bind(...)`; grep found no
  interpolated SQL.
- No `eval`/`new Function`/`document.write` in shipped `worker`/`public` code;
  `innerHTML` uses in `public/app.js` and `worker/apps.js` render either fixed
  markup or values passed through escaping before insertion. Pages and previews
  are sandboxed as above.
- Research page reading is limited to public HTTP(S) URLs and response sizes
  are bounded; `research.js` has its own timeout errors mapped to `503
  research_timeout`.
- Model serving is loopback-only with a random per-process API key generated by
  `runtime/managed-llama-server.mjs`.

### Safe checkpoint loading and training data — PASS (limited verification)
- Only pinned files from `model/manifest.json` (Qwen/Qwen3-14B, revision
  `40c0698…`) are downloaded; each file is size + SHA-256 verified to a `.part`
  temp file and atomically renamed.
- `assertSafeModelFile` refuses `.pt`, `.pth`, `.bin`, `.pkl`, `.pickle`,
  `.joblib`, `.ckpt`, `.h5`, `.pb`, `.msgpack`; allowed formats are
  `.safetensors`, `.gguf` and plain config/tokenizer text. The manager never
  deserialises a checkpoint itself.
- Source weights are immutable; `createWorkingCopy` copies files (never hard
  links) so edits cannot write through. Unsafe/traversal paths are rejected.
- Private conversations/device memory never enter training by default;
  `intelligence/memory.mjs` requires explicit consent and redacts secrets;
  shared learning is opt-in and owner-moderated. `training/adapt/gates.py`
  enforces licence allowlist, provenance, dedup, secret/PII scanning and
  eval-contamination checks; teacher-generated data needs recorded human
  review. The old 20,120-pair unreviewed corpus was removed.
- Not exercised here: actual download/load of the 9 GB GGUF and llama.cpp
  binary (not present on this machine). The GGUF hash is pinned from upstream
  metadata.

### Workspace isolation and tool permissions — PASS (retained, not weakened)
- The agent's host-owned orchestrator, patch engine, verification loop,
  workspace allowlists, command sandbox and SkillForge policy/registry are
  unchanged in behaviour; only the model adapter wiring changed. The model
  proposes actions; host policy authorises them.
- Salvaged host-side guards (`runtime_policy.py`, `tool_plan_eval.py`,
  `builder_eval.py`, `builder_gate.py`) live in `training/adapt/guards/` with
  their tests. Removed experimental execution paths (KACF, collective) reduce
  surface area.

### Headers, transport and privacy — PASS
- `harden` in `worker/http.js` sets CSP, `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`,
  `Cross-Origin-Opener-Policy`, and HSTS on HTTPS only. No external script or
  connect hosts remain after F3.
- `/health` reports only error codes, never D1 exception text or secrets.
- Preview/page output stays in an opaque sandbox (`sandbox` without
  `allow-same-origin`).
- Local env files stay gitignored; `.env.example` holds names only.

## Residual risks and follow-ups

1. The real GGUF download, hash verification and llama.cpp runtime were not
   executed on this machine (no GPU, model not downloaded). Verify on target
   hardware before release, including live prompt-injection tests.
2. Symlink-escape tests for the skill workspace/security store fail on this
   Windows machine with `EPERM` (pre-existing environment limit, also failing
   before the reset). They must pass on a Linux CI runner with symlink
   permission to keep that guarantee verified.
3. A full working copy of Qwen3-14B duplicates ~30 GB of safetensors; ensure
   target machines have disk space (or add a staging option later, with tests).
4. Legacy provider keys in local `.env`/`.dev.vars` should be rotated and
   removed (F1).
5. Semgrep, OSV-Scanner and ZAP were not run locally; run them in CI or against
   a protected preview before a public launch.
6. No third-party security audit of the training data licences or the deployed
   Cloudflare configuration was performed in this reset; licence decisions are
   recorded in `docs/MODEL_LICENSE_AUDIT.md`.

## Skill advice set aside

- `convio/web-security-review`: followed for the process, checklist and report
  table.
- `mukul975/performing-web-application-vulnerability-triage`: used the
  severity/risk framing; its bundled scripts were not run.
- `alirezarezvani/senior-fullstack` and `minimax-ai/fullstack-dev`: scaffold and
  Next.js/FastAPI guidance does not apply to this existing Node Worker + Python
  training stack.
- `google/gke-platform-security`: Kiln does not deploy on GKE; no cluster IAM,
  Secret Manager add-on or Shielded Nodes work applies.
- `mukul975/performing-android-app-static-analysis-with-mobsf`: the Android app
  shell was removed in v0.0.1; MobSF has no target here.

---

## Transformation pass addendum (2026-12-20)

Changed attack surface and controls:

- **Audio service isolation:** `audio/service.mjs` accepts only loopback
  `KILN_AUDIO_URL` values (`http://127.0.0.1|localhost|::1`); remote URLs are
  rejected and tested. `audio/server.mjs` binds `127.0.0.1` only and can
  require `KILN_AUDIO_TOKEN` (`x-kiln-audio-token`); commands run with
  `spawn(..., { shell: false })`, fixed argument lists, temp files in the OS
  temp directory and a 60 s timeout.
- **Worker proxy:** `/api/audio/status`, `/api/audio/transcribe` and
  `/api/audio/speak` require a signed-in user; POST routes pass the global
  same-origin check; daily limit 40; WAV upload capped at 20 MB (declared
  content-length and actual bytes); speak text capped at 2000 characters;
  errors map to clear 400/413/503/504 responses without leaking upstream
  details. No user text is sent to any cloud provider.
- **Microphone permission:** `Permissions-Policy` changed from
  `microphone=()` to `microphone=(self)` so the studio's own origin can request
  the microphone for local recording. Camera, geolocation, payment and USB stay
  denied. Recording audio is decoded in the browser and posted as WAV to the
  same-origin Worker route only.
- **Mode field:** `body.mode` is accepted only from the fixed set
  `chat|build|code|reason`; any other value falls back to the existing
  content-based mode. It changes the system prompt only and does not bypass
  runtime availability or limits.
- **No new third-party dependencies** and no hosted model or speech API.
- **Remaining risks:** audio components and real model prompts were not
  exercised here; real-model prompt injection and builder sandbox behaviour
  still need testing on a machine with the runtime. Voice-cloning and
  training-data consent rules remain as documented in `audio/manifest.json` and
  `docs/TRAINING_PLAN.md`.

### Security-stage scanner run (2026-12-20, commit 8ef948a)

- `gitleaks git -v --no-banner` → 1,071 commits scanned, **no leaks found**.
- `gitleaks dir . --no-banner` → 5 matches, all in gitignored local `.env`
  and `.dev.vars` (local API keys and OAuth/`AUTH_SECRET`); no tracked or
  committed file matches, both files are gitignored (`git check-ignore`
  verified), and git history is clean. Keep these local files private and
  rotate keys if they were ever shared.
- `npm audit` and `npm audit --omit=dev` → **0 vulnerabilities**.
- OSV-Scanner, Semgrep, Docker/ZAP and pip-audit are not installed here and
  were not run; this is recorded as an open verification gap, not a pass.
- Convio security report written to root `SECURITY-REVIEW.md` (now preserved in this file); no critical or
  high code finding is open.

---

## Preserved security-stage report (v0.0.2, 2026-12-20, moved from root)

Scope: the Kiln Worker app, chat studio UI, local audio service, training
scripts and repository history after commit `8ef948a`.

### Attack surface map

- Public landing/legal pages and signed-in app pages (`/app`, `/home`,
  `/settings`, `/memories`) served by the Cloudflare Worker.
- API routes: auth (Google OAuth + signed session cookie), `/api/chat`
  (streams from the loopback runtime; no hosted fallback), `/api/status`,
  `/health`, deterministic builder endpoints, learning/sites routes, and
  `/api/audio/status`, `/api/audio/transcribe`, `/api/audio/speak`.
- Local loopback services: `llama-server` (`127.0.0.1:18080`) and the audio
  service (`127.0.0.1:18081`), never exposed publicly.
- Inputs: prompts, persona custom instructions, uploaded WAV recordings, speak
  text, device-local memories/conversations, auth callbacks.
- Secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `AUTH_SECRET`,
  `KILN_OWNER_EMAILS`, optional `KILN_AUDIO_TOKEN` in host/local env only;
  `.env` and `.dev.vars` are gitignored.

### Scanner results

| Check | Result |
|---|---|
| `gitleaks git -v` (1,071 commits, 54.6 MB) | **no leaks found** |
| `gitleaks dir .` | 5 matches, all in gitignored local `.env` and `.dev.vars`; no tracked or committed file matches. Keep private and rotate keys if ever shared. |
| `npm audit` / `npm audit --omit=dev` | **0 vulnerabilities** |
| OSV-Scanner, Semgrep, OWASP ZAP (Docker), pip-audit | not installed / Docker unavailable; not run |

### Findings

| Finding | Severity | Where | Status |
|---|---|---|---|
| Audio proxy could forward to a remote host | High | `worker/index.js`, `audio/service.mjs` | Fixed: loopback http only, rejected before fetch (tested). |
| Audio routes had no caller limits | Medium | `worker/index.js` | Fixed: sign-in, same-origin POST, 40/day, 20 MB WAV cap, 2000-char speak cap. |
| Microphone blocked site-wide while voice UI records | Low | `worker/http.js` | Fixed: `microphone=(self)`; camera, geolocation, payment stay denied. |
| Audio CLI invocation could allow argument injection | High if unfixed | `audio/service.mjs` | Fixed: `spawn(..., { shell: false })`, fixed flag arrays, validated language codes, temp dirs, 60 s timeout. |
| Live API keys in local `.env` / `.dev.vars` | Medium local hygiene | gitignored files | Open by design, documented; rotate if ever shared. |
| Unbounded `body.mode` could alter system prompt | Low | `worker/index.js` | Fixed: allow-list `chat|build|code|reason`. |
| Chat title rename could inject markup | Medium if unfixed | `public/app.js` | Fixed: escaped in history list and archive; code copy uses `textContent`. |
| Prompt injection from user/retrieved content | Medium | runtime prompt/context | Open by design; real-model prompt-injection tests need a loaded runtime. |
| API keys only in server env | Info | `.env`, Worker secrets | Verified: no secrets in client bundle; gitleaks clean. |
| Parameterised SQL and ownership checks | Info | `worker/*.js` | Bound parameters and server-side ownership checks on learning, sites, deletion and status routes. |

### Open items and conclusion

No critical or high code finding is open. OSV-Scanner, Semgrep, ZAP and
pip-audit were unavailable locally; run them before a public launch. Real-model
prompt injection, generated-app sandboxing and voice-service behaviour were
not exercised without a model, audio binaries or Docker. Remaining open items
are environmental or need a working runtime.
