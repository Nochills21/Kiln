# LAUNCH-CHECKLIST — Kiln (2026-12-20)

Live URL: **https://kiln.zaidthaersaadeh.workers.dev** (Cloudflare Worker `kiln`,
HTTPS, version `8399bea1-d165-43d0-a110-c0e3230c9fd5`; rollback target
`3f060661-53e5-4989-9115-68864578768d`). Git `main` at `c1face8`; not pushed to
GitHub in this pass. Detailed checklist items also live in
`docs/LAUNCH_CHECKLIST.md`.

## Deploy

- [x] Typecheck and build-relevant checks pass; full test suite is 537 pass /
      2 pre-existing Windows allowlist failures / 1 skipped (documented in
      `TEST-REPORT.md`); no unexplained warnings.
- [x] Worker secrets are set on the host (`GOOGLE_CLIENT_ID`,
      `GOOGLE_CLIENT_SECRET`, `AUTH_SECRET`, `KILN_OWNER_EMAILS` preserved from
      v0.0.1 deploy); `.env`/`.dev.vars` stay local and gitignored; gitleaks git
      history clean; no secret in client bundle.
- [x] Production D1 schema from v0.0.1 remains applied (no new migrations in
      this pass); Cloudflare D1 backups/Time Travel available on the account.
- [ ] Custom domain: not configured; the app is live on the HTTPS
      `workers.dev` hostname. Add a custom domain later if wanted (HSTS is
      managed by Cloudflare on custom domains, not visible on workers.dev).
- [x] Production is not indexed as a staging copy; preview/staging do not exist
      separately (only the live Worker).

## Search and sharing

- [x] Landing and studio have unique titles and meta descriptions; `lang="en"`
      set. Canonical tags are not set on every page — open, low priority.
- [x] Landing and legal pages set Open Graph tags; Twitter card tags and a
      custom 1200×630 image are not set — open.
- [x] `robots.txt` and `sitemap.xml` routes exist in the Worker.
- [x] Favicon and app icons exist; 404 page returns HTTP 404 with title/h1 and
      recovery links (checked live at `/does-not-exist`).

## Commerce, email

- Not applicable: Kiln has no store, payments or transactional email.

## Legal and privacy

- [x] Privacy and terms pages exist and return 200 live. No non-essential
      cookies or analytics, so no cookie banner is needed.
- [ ] Contact/imprint details: only what the existing legal pages state; add
      legal contact details before a commercial public launch if required.

## Observability

- [x] Error capture hook exists (`worker/alerts.js`, optional
      `ERROR_WEBHOOK_URL` secret); not configured on this deployment — open: set
      the webhook for production error alerts.
- [ ] Uptime check and analytics: not configured (no analytics by design; no
      cost/usage alerts beyond per-user daily limits).
- [x] Usage limits are enforced server-side: chat 80/day, research 20/day,
      share 40/day, audio 40/day. No prompt/output logging by default; shared
      learning is opt-in only.

## Handover

- [x] README covers local run, deploy, secrets, accounts, rollback and training
      (`README.md`); `docs/production.md` has operational detail.
- [x] Test and security reports linked: `TEST-REPORT.md`, `TEST-PLAN.md`,
      `SECURITY-REVIEW.md`, `docs/TEST_REPORT.md`, `docs/SECURITY_REVIEW.md`,
      `GATES.md` (G1–G11 + G16 met; G12–G15 abandoned as handoffs).
- [x] Next steps and blockers documented in `docs/STATUS.md`,
      `docs/NEXT_STEPS.md` and `docs/TRAINING_PLAN.md`.

## Still open before a real Kiln release (not blockers to this foundation deploy)

- Real base GGUF download, local runtime, real baseline/identity scores.
- GPU SFT/DPO training, adapter merge, Q4/Q5/Q6 export and evaluation.
- Real voice hardware test, builder journeys with a real model, hardware
  benchmarks, Firefox/WebKit/Lighthouse/ZAP checks and clean-machine install.
- Custom domain, OG/Twitter image, error webhook and uptime monitoring.
