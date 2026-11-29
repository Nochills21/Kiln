---
id: contact-and-reports
title: Contact address and the report path
category: decision
status: active
created: "2026-11-28T18:43:48"
updated: "2026-11-29T12:59:56"
---

<!-- compiled_truth -->
## Address

`zaidthaersaadeh@gmail.com` is the operator's public contact for access,
deletion and abuse reports, published on `/privacy` and `/terms`. The address
is the confirmed personal account of the operator; it is intended to be public.

## Report path

- `/report` (and `/report.html`) is public, outside the sign-in gate, and built
  like the legal pages: same header, footer, theme script and sheet.
- The form has a page link, a reason and details. Submitting builds a `mailto:`
  with subject `Kiln report: <link>` and a body carrying the reason, the link
  and the details, then opens the reader's mail client. Nothing is posted to the
  Worker and nothing is stored; there is no report table and no ticket queue,
  which the page says in as many words.
- `?url=` or `?page=` prefills the link, so a "report this page" entry point can
  exist later without changing the page. `normalizePageUrl` accepts a full link
  or a bare domain and refuses any scheme that is not http(s), so a pasted
  `javascript:` URL cannot be turned into a mail body claim.
- The landing footer's Legal column, both legal pages and their footers link to
  it.

## Deletion

`/privacy` points at Settings → Delete account for self-serve deletion and names
what goes (`learned_pairs`, `learning_opt_in`, `sites`, the account's
`rate_limits` share counter). It says plainly that the `session_cutoffs` row
holding the email address survives, because that row is what revokes copied
sessions, and that the operator will remove it on request. `/terms` adds a short
account-deletion paragraph. See `account-deletion` for the route itself.

## Why not a form endpoint

A report form that posts to the Worker would need a table, an operator inbox and
retention for other people's complaints and addresses. Email already has all
three, and the operator reads it. If volume ever justifies a queue, the form and
the mailto are the same data.

## Evidence

2026-11-28: `tests/report-page.test.mjs` 6/6 (mailto subject and body, scheme
refusal, public route/404-free render, legal-page links and the deletion
wording), full suite 519/519, browser pages 25/25, design audit clean at 1280
and 390 including `/report`. In a real browser on
`http://127.0.0.1:8788/report?url=…` the link prefilled and the built draft had
subject `Kiln report: https://kiln.test/s/abc123` with the reason and link in
the body.


## Timeline

- time: 2026-11-28T18:43:48
  kind: decision
  summary: "Created this page: Contact address and the report path"
  source: created via brain create-page
  affects: [contact-and-reports]

- time: 2026-11-28T18:43:59
  kind: decision
  summary: "The legal pages now publish zaidthaersaadeh@gmail.com, /report turns a reported page link into a prefilled email draft, and reports are handled by mail rather than a stored form."
  source: "public/privacy.html, public/terms.html, public/report.html, public/report.js, worker/index.js, 2026-11-28"
  affects: [contact-and-reports]

- time: 2026-11-29T12:59:56
  kind: decision
  summary: "Deletion is now self-serve; the cutoff row is kept rather than removed"
  source: "public/privacy.html, worker/auth.js, 2026-11-28"
  affects: [contact-and-reports]
