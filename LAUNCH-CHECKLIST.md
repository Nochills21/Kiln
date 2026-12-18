# LAUNCH-CHECKLIST.md — kiln_model stack

Date: 2026-12-18
Scope: the first-party `kiln_model/` Python package and its trained artifacts.
This stack has **no web surface, no database, no accounts and no hosted
services**. Deployment targets below are marked **N/A** for that reason.
There is no live URL and no temporary Cloudflare/Neon preview, because nothing
was deployed and no lent service was requested.

## Deploy

- [x] **Build/run check passes, warnings understood.** No build step; package
      imports cleanly. The only warning is PyTorch's optional `numpy` notice
      (`Failed to initialize NumPy`), which does not affect tensors used here.
      `python -X utf8 -m unittest discover -s kiln_model/tests -t .` → 51 OK.
- [x] **No secrets in code or client bundle.** No env vars, no keys, no
      credentials in the package; gitleaks clean on tree and new commits.
- [ ] Database migrations / backups — **N/A**: no database.
- [ ] Domain, HTTPS, www/apex redirects, HSTS — **N/A**: no web host.
- [ ] Preview/staging noindex — **N/A**: no preview deployment.

## Search and sharing

- [ ] Titles, meta descriptions, canonical, `lang` — **N/A**: no pages.
- [ ] Open Graph / Twitter cards — **N/A**: no pages.
- [ ] `robots.txt`, `sitemap.xml`, JSON-LD — **N/A**: no pages.
- [ ] Favicon, app icons, 404 page — **N/A**: no pages.

## Commerce

- [ ] Payments live vs test, webhooks, tax, receipts, returns — **N/A**: no store.

## Email

- [ ] SPF/DKIM/DMARC, transactional email — **N/A**: no email sending.

## Legal and privacy

- [x] **Privacy/consent.** The package makes no network calls, has no telemetry,
      collects no personal data and sends nothing off the machine. No cookie
      consent is needed (no cookies, no web surface).
- [ ] Contact details / imprint — **N/A**: no public service.

## Observability

- [x] **Error behaviour.** Input errors return clear `ValueError` messages; CLIs
      print `error: …` to stderr and exit 2; `eval.py` exits 1 when the quality
      bar fails. Tests cover the error paths.
- [x] **Local logs.** `kiln_model/artifacts/training_log.jsonl` records step
      loss, learning rate, depth, elapsed ms and validation metrics only — no
      prompts, no completions, no personal data.
- [ ] Error tracking service / uptime checks / analytics — **N/A**: local
      package, no hosted service, no analytics.

## Handover

- [x] **README with run, deploy, secrets, rollback, accounts.**
      `kiln_model/README.md` covers run commands, dependencies, and limits;
      "Rollback and ownership" section added below covers rollback, secrets and
      accounts; deploy is local-only (no host).
- [x] **Test and security reports linked, open items listed.**
      `TEST-PLAN.md`, `TEST-REPORT.md`, `SECURITY-REVIEW.md`,
      `docs/kiln-model-implementation-log.md`, `PLAN.md`.
- [x] **Next steps for the user documented** (see "Still open" below).

## Still open (honest handover)

1. **No trained 6B model.** The machine has no GPU (torch 2.15.0+cpu,
   `cuda.is_available() == False`). Only the 862,180-parameter `tiny` checkpoint
   was trained (1,500 steps, CPU, val perplexity 13.54). The `kiln-6b` preset
   (6,054,365,978 params / 3,930,999,578 active) is a validated configuration
   and parameter count, not a trained checkpoint. Training it needs a GPU
   cluster and a full-size tokenizer + corpus run.
2. **Quality at tiny scale is fragment-level** (short continuations, 39.65%
   token accuracy on the held-out set). It validates the stack, not a usable
   assistant.
3. **Runtime integration not done.** The live Kiln Worker/agent still use the
   Kiln-1 retrieval model. Wiring `kiln_model` in (with request limits and safe
   output handling in the runtime) is the next milestone.
4. **Dependency scanners missing:** `osv-scanner`, `semgrep`, `pip-audit` are
   not installed; run them where available.
5. **`Kiln_Production_Master_Plan.md` was never found in the repo**, so its
   phases could not be mapped one to one; scope followed the mission text.
6. **Usage limits and cost alerts:** local-only and zero-cost, so no billing
   alerts exist. Input limits are enforced (`max_seq_len`, `max_new_tokens`,
   prompt length). Prompts and outputs are not logged by the package.
7. **Not pushed to a remote.** Commits are local on `main`; pushing was not
   requested for this work.
