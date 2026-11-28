---
id: published-sites
title: "Published sites: Kiln builds become public URLs"
category: concept
status: active
tags: [sites, publish, d1, security]
created: "2026-11-28T13:38:10"
updated: "2026-11-28T13:38:11"
---

<!-- compiled_truth -->
<current best understanding — replace this with the real content>

## Timeline

- time: 2026-11-28T13:38:10
  kind: decision
  summary: "Created this page: Published sites: Kiln builds become public URLs"
  source: "worker/sites.js, worker/index.js, worker/schema.sql, tests/sites.test.mjs"
  affects: [published-sites]

- time: 2026-11-28T13:38:11
  kind: decision
  summary: "A build is published as one HTML document in D1 (table sites), owned by the account sub, at /s/<10-char id>. Listing, republishing and unpublishing all filter on user_sub so one account cannot see or remove another's. The served document carries CSP 'sandbox' without allow-same-origin, so generated scripts run in an opaque origin and cannot read Kiln's session cookie or call its API; it is also noindex and no-store. Because the table is new, the deploy workflow applies worker/schema.sql to remote D1 before every deploy, which is idempotent and the reason the deploy token needs D1: Edit."
  source: "worker/sites.js, .github/workflows/deploy.yml"
  affects: [published-sites]
