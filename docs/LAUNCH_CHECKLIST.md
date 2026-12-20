# Kiln v0.0.1 — launch checklist

Date: 2026-12-20. Based on the Convio launch checklist. Status is honest for
this machine: code, tests, security review, documentation and a live deployment
on the user's Cloudflare account are done. Signed-in journeys, monitoring and
model measurements remain open (see the end of this file).

Legend: **Done**, **N/A**, **Open**.

## Deploy

- [x] **Done — production build.** `npm run build` passes (studio bundle +
      `wrangler deploy --dry-run`, worker 267 KiB / 70.86 KiB gzip).
      `npm run size:check` exists; no unexplained warnings in the dry-run.
- [x] **Done — local/account secrets separation.** `.env` and `.dev.vars` are
      gitignored (only `.env.example` is tracked); `gitleaks git` scanned 1064
      commits with no leaks after allowlisting synthetic test fixtures. Test
      values in unit tests are placeholders. `npm run deploy:check` reports
      GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and AUTH_SECRET set locally, and
      warns that `KILN_OWNER_EMAILS` is not set (owner routes stay closed).
      **Open follow-up:** local legacy provider keys in `.env`/`.dev.vars`
      (OpenRouter/Gemini/Cloudflare) are no longer read by Kiln — rotate and
      remove them (`docs/SECURITY_REVIEW.md` F1).
- [x] **Done — database migrations.** Schema is `worker/schema.sql` (5 tables),
      applied locally by `npm run db:local` and already present on remote D1
      `kiln-shared-learning` (`e54e2b65-3e17-4cf5-9af1-ab25214ae36d`). Time
      Travel is on by default; the R2 backup bucket and nightly export were not
      set up.
- [x] **Done — live domain.** Deployed Worker `kiln` to
      https://kiln.zaidthaersaadeh.workers.dev on 2026-12-20 (version
      `1d2158e6-1edb-4169-9c6f-5489aca5d3e0`). HTTPS and HSTS are on; CSP is
      the tightened self-only policy; signed-out smoke checks passed (status,
      landing, 401 routes, 404 document, degraded `health` with D1 ok). No
      custom domain was attached. Hosted chat needs a reachable runtime, so it
      answers 503 by design.
- [x] **Done — preview indexing.** App pages send `noindex` and published sites
      send `X-Robots-Tag: noindex, nofollow`; `robots.txt` disallows `/app`,
      `/home`, `/memories`, `/settings`, `/health`, `/api/`. Preview and
      staging URLs are not public.

## Search and sharing

- [x] **Done — page metadata.** Every shipped HTML page has `lang`, viewport,
      unique `<title>` and meta description (tested in
      `tests/production.test.mjs`); app pages are noindex, landing is shareable.
- [x] **Done — social cards.** Open Graph tags are present on the landing page
      and `public/og.png` is served (link checked); no separate Twitter card
      tags were added.
- [x] **Done — robots and sitemap.** `/robots.txt` and `/sitemap.xml` are
      Worker routes tested by `tests/production.test.mjs`; no JSON-LD
      structured data is present (not needed for a local-first tool landing).
- [x] **Done — icons and 404.** `favicon.svg`, manifest, Apple touch icon and
      `404.html` exist; a missing path returns a real 404 document, not the
      landing page.

## Commerce

- [x] **N/A.** Kiln has no store, payments, cart or checkout.

## Email

- [x] **N/A.** Kiln sends no email; sign-in is Google OAuth and the contact
      form only validates locally (no sending endpoint).

## Legal and privacy

- [x] **Done — privacy and terms.** `public/privacy.html` and
      `public/terms.html` are published and were updated to describe the local
      Qwen3-14B runtime with no retrieval corpus; axe and design audits pass on
      both pages. No non-essential cookies are used, so no cookie banner is
      needed (only `HttpOnly` session/OAuth cookies).
- [x] **N/A — imprint.** No postal/company address is published; add one if the
      operator's jurisdiction requires it before a commercial launch.

## Observability

- [x] **Done — error tracking and alerts (code).** 5xx responses write one
      structured line without bodies/cookies to Workers Logs; optional Slack or
      Discord alerts via `ERROR_WEBHOOK_URL` (rate-limited). `/api/status` and
      `/health` report runtime/database state by code, never exception text.
      `uptime.yml` probes `/api/status`, `/` headers and signed-out 401 routes
      hourly. The live Worker has Workers Logs enabled; no Slack/Discord
      `ERROR_WEBHOOK_URL` and no GitHub uptime schedule were set up; hosted
      `/health` is 503 by design because the loopback runtime is unreachable.
- [x] **Done — no analytics.** No third-party analytics or tracking scripts are
      loaded.

## Handover

- [x] **Done — README.** `README.md` covers local run, checks, deploy/secrets,
      accounts, rollback, licence and docs index. `docs/production.md` gives the
      exact deploy, secrets, smoke-test, monitoring, backup and restore
      sequence.
- [x] **Done — reports linked, open items named.** `docs/TEST_REPORT.md`,
      `TEST-PLAN.md`, `docs/SECURITY_REVIEW.md`, `docs/STATUS.md` and this file
      record results and open items (no GPU/GGUF → real eval/training/perf not
      measured; 5 pre-existing Windows test failures; Hallmark legacy CSS lint
      exceptions; live deployment smoke-tested signed-out only).
- [x] **Done — next steps stated.** `docs/ROADMAP.md` lists first-week steps
      (fetch GGUF, run `runtime:doctor`, measure baseline and performance, try
      first chat/build sessions) and v0.0.2 (first adapted checkpoint on a CUDA
      GPU).

## Still open before a public launch

1. Rotate and remove legacy provider keys from local `.env`/`.dev.vars`.
2. Test signed-in journeys on https://kiln.zaidthaersaadeh.workers.dev (Google
   OAuth callback `/api/auth/google/callback`, chat error state, shared
   learning) and attach a custom domain if wanted.
3. Enable R2 backups and uptime monitoring in the account.
4. Fetch the pinned GGUF and llama.cpp binary on target hardware, run
   `runtime:doctor`, record real baseline evaluation and performance numbers.
5. Run Semgrep, OSV-Scanner and OWASP ZAP against the live URL; run the
   training package tests on a Linux CI runner with pytest/pydantic installed.


---

## Transformation pass checklist (2026-12-20, v0.0.2 work)

Ready in code and checked by automated tests:

- [x] Base manifest corrected to Qwen3-14B-Base with licence, notice and pinned GGUF variants.
- [x] Identity v2 prompt, spec, 14 SFT conversations, 10 DPO pairs and 12-task identity suite.
- [x] Chat UI: rename/delete chats, regenerate, edit/resend, code copy, mode selector, setup card, avatar, voice controls and text-only fallback.
- [x] Settings voice section with live local speech status.
- [x] Local audio service and Worker audio proxy limited to loopback with auth and limits.
- [x] Training merge/export scripts with provenance and passing dry runs.
- [x] Security addendum, test report, STATUS and NEXT_STEPS updated; GATES ledger G1–G11 and G16 met.

Blocked before any real release (do not claim complete):

- [ ] Download and verify the base GGUF; run the real baseline and identity evaluation.
- [ ] Run SFT and DPO on GPU, merge, export Q4/Q5/Q6, evaluate every variant and approve a checkpoint.
- [ ] Verify the new chat UI and voice journeys in a browser with the local runtime, microphone and audio components.
- [ ] Record hardware benchmarks and test a clean-machine install.
- [ ] Review browser-served production assets after deployment (avatar, CSS, setup card) in a real browser.

---

## Preserved launch-stage report (v0.0.2, 2026-12-20, moved from root)

Live URL: https://kiln.zaidthaersaadeh.workers.dev (Cloudflare Worker `kiln`,
HTTPS, version `8399bea1-d165-43d0-a110-c0e3230c9fd5`; rollback target
`3f060661-53e5-4989-9115-68864578768d`). Detailed items live in the checklist
above.

- **Deploy:** typecheck and build checks pass; Worker secrets set on the host
  (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `AUTH_SECRET`,
  `KILN_OWNER_EMAILS`); `.env`/`.dev.vars` local and gitignored; gitleaks git
  clean; no secret in client bundle; production D1 schema applied; no new
  migrations. Open: custom domain not configured; HSTS is visible only on a
  custom domain, not on `workers.dev`.
- **Search and sharing:** landing and studio have unique titles and meta
  descriptions, `lang="en"`; landing and legal pages have Open Graph tags and
  a served `public/og.png`; `robots.txt` and `sitemap.xml` routes exist; icons
  and a real 404 page exist (checked live). Open: canonical tags not set on
  every page; no Twitter card tags or separate 1200x630 card image.
- **Commerce, email:** not applicable; no store, payments or transactional
  email. Sign-in is Google OAuth; no sending endpoint.
- **Legal and privacy:** privacy and terms pages return 200 live; no
  non-essential cookies or analytics, so no cookie banner is needed. Open:
  legal contact/imprint details before a commercial launch if required.
- **Observability:** error capture hook exists (`worker/alerts.js`, optional
  `ERROR_WEBHOOK_URL` secret); not configured on the deployment — open. Uptime
  and analytics not configured (hourly workflow exists, no GitHub schedule set
  up). Usage limits enforced server-side: chat 80/day, research 20/day, share
  40/day, audio 40/day. No prompt/output logging by default; shared learning is
  opt-in only.
- **Handover:** README covers run, deploy, secrets, accounts, rollback and
  training; `docs/production.md` has operational detail. Test and security
  reports linked. Next steps and blockers documented in `docs/STATUS.md`,
  `docs/NEXT_STEPS.md` and `docs/TRAINING_PLAN.md`.

Still open before a real Kiln release (not blockers to the foundation deploy):
real base GGUF download and local runtime; real baseline and identity scores;
GPU SFT/DPO training, adapter merge, Q4/Q5/Q6 export and evaluation; real
voice hardware test; builder journeys with a real model; hardware benchmarks;
Firefox/WebKit/Lighthouse/ZAP checks; clean-machine install; custom domain,
OG/Twitter image, error webhook and uptime monitoring.
