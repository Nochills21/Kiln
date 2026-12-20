# SECURITY-REVIEW — Kiln (2026-12-20)

Scope: the Kiln Worker app, chat studio UI, local audio service, training
scripts and repository history after the v0.0.2 transformation commit
`8ef948a`. Authoritative detailed notes live in `docs/SECURITY_REVIEW.md`;
this file is the Convio security-stage report.

## Attack surface map

- Public landing/legal pages and signed-in app pages (`/app`, `/home`,
  `/settings`, `/memories`) served by the Cloudflare Worker.
- API routes: auth (Google OAuth + signed session cookie), `/api/chat`
  (streams from the loopback runtime; no hosted fallback), `/api/status`,
  `/health`, deterministic builder endpoints, learning/sites routes, and new
  `/api/audio/status`, `/api/audio/transcribe`, `/api/audio/speak`.
- Local loopback services: `llama-server` (`127.0.0.1:18080`) and the new
  audio service (`127.0.0.1:18081`), never exposed publicly.
- Inputs: prompts, persona custom instructions, uploaded WAV recordings, speak
  text, device-local memories/conversations, auth callbacks.
- Secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `AUTH_SECRET`,
  `KILN_OWNER_EMAILS`, optional `KILN_AUDIO_TOKEN` in host/local env only;
  `.env` and `.dev.vars` are gitignored.

## Scanner results

| Check | Result |
|---|---|
| `gitleaks git -v` (1,071 commits, 54.6 MB) | **no leaks found** |
| `gitleaks dir .` | 5 matches, all in gitignored local `.env` and `.dev.vars` (third-party API keys, local Google/AUTH secrets); no tracked or committed file matches. Files are listed in `.gitignore`, excluded from Git, and were not committed. Rotate those local keys if the files left this machine. |
| `npm audit` (all deps, includes dev) | **0 vulnerabilities** |
| `npm audit --omit=dev` | **0 vulnerabilities** |
| OSV-Scanner | not installed on this machine; cannot run |
| Semgrep | not installed on this machine; cannot run |
| OWASP ZAP baseline (Docker) | Docker not available; dynamic scan not run |
| pip-audit | not installed; Python training deps are not pinned in a requirements file here |

Unavailable scanners are explained, not silently skipped. Configuration and
auth code paths were reviewed by hand; automated Node tests cover auth gates,
same-origin checks, rate limits and audio policy.

## Findings

| Finding | Severity | Where | Fix / status |
|---|---|---|---|
| Audio proxy could be abused as an open local port forward to a remote host | High | `worker/index.js`, `audio/service.mjs` | **Fixed:** `KILN_AUDIO_URL` accepts loopback http only; remote URLs rejected without any fetch (tested). |
| Audio upload/text routes had no caller limits | Medium | `worker/index.js` | **Fixed:** sign-in required, same-origin POST check, 40 audio requests/day, 20 MB WAV cap, 2000-char speak cap (tested). |
| Microphone blocked site-wide by `microphone=()` while voice UI needs recording | Low | `worker/http.js` | **Fixed:** `microphone=(self)` only; camera, geolocation, payment and USB stay denied. |
| Audio CLI invocation could allow argument or shell injection | High (if unfixed) | `audio/service.mjs` | **Fixed:** `spawn(..., { shell: false })`, fixed flag arrays, validated language codes, temp dirs, 60 s timeout. |
| Local `.env` / `.dev.vars` contain live API keys and secrets | Medium (local hygiene) | gitignored local files | **Open by design, documented:** files are ignored and untracked (`gitleaks git` clean); keep them out of commits and rotate keys that were ever shared. No application fix needed. |
| Unbounded `body.mode` could alter system prompt unexpectedly | Low | `worker/index.js` | **Fixed:** allow-list `chat|build|code|reason`, fallback to content heuristic. |
| Chat title rename could inject markup into history list | Medium (if unfixed) | `public/app.js` | **Fixed:** all titles pass through `esc()` in `historyRow` and archive; code copy reads `textContent`. |
| Prompt injection from user or future retrieved content into the local model | Medium | runtime prompt/context | **Open, by design and documented:** model output is treated as untrusted text; builder code is gated and should run isolated on the host; real-model prompt-injection tests need a loaded runtime. No critical/high code defect open. |
| API keys only in server env | Info | `.env`, Worker secrets | Verified: no secrets in client bundle; `.env`/`.dev.vars` gitignored; gitleaks clean. |
| Parameterised SQL / ownership checks | Info | `worker/*.js` | Existing D1 queries use bound parameters; account/owner checks enforced server-side for learning, sites, account deletion and status endpoints. |

## Open items and limits

- No critical or high finding is open.
- OSV-Scanner, Semgrep, ZAP and pip-audit were unavailable locally; run them in
  CI or on a machine with those tools and Docker before a public launch.
- Real-model prompt injection, generated-app sandboxing and voice-service
  behaviour were not exercised here because no model, audio binaries or Docker
  are present on this machine.
- Prior legacy keys (if any remain in local `.env` history) still require user
  rotation; gitleaks found no committed leaks.

## Conclusion

Scanners that could run are clean; the new audio and chat surfaces were
reviewed and hardened with tests. Remaining open items are environmental or
require a working runtime and are recorded above and in
`docs/SECURITY_REVIEW.md`.
