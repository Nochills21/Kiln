---
id: d1-backups
title: "Nightly D1 export to R2, with Time Travel in front"
category: decision
status: active
created: "2026-11-29T13:07:15"
updated: "2026-11-29T13:34:09"
---

<!-- compiled_truth -->
## Three layers

1. **Time Travel** (always on, no setup): point-in-time restore to any minute in
   the last 30 days on Workers Paid, 7 on Workers Free. A restore overwrites the
   database in place and returns the bookmark for the state just before it, and
   ten restores per ten minutes are allowed. This is the answer to a bad
   migration or an unwiped `DELETE`, not to losing the database.
2. **Nightly export** (`.github/workflows/d1-backup.yml`, 03:17 UTC plus manual
   dispatch): `wrangler d1 export --remote` into an R2 bucket. This is the copy
   that outlives the window, the database or the account.
3. **Workflow artifacts**: the same dump kept 90 days inside GitHub, uploaded
   before the R2 step so a bad token still leaves one restorable copy.

## Why GitHub Actions and not a Worker cron

Exporting needs an API token; the Worker must never hold one. The deploy job
already carries a scoped token, and the schedule lives next to it.

## Gate on tables, not rows

The export step fails when the file is empty, or when any table declared in
`worker/schema.sql` is missing from it. The list is read from that file with
`grep -oE 'CREATE TABLE( IF NOT EXISTS)? [a-z_]+'`, so adding a table there is
covered without touching the workflow and cannot leave a nightly gate that fails
forever. An empty table list is itself an error. Zero `INSERT`s only warns: an
empty database is a valid state, a dump without its schema is not. A silently
empty export is the failure mode this guards, because an empty file uploads and
restores fine.

## Upload: one failure path

There is no `r2 bucket list` preflight. Its output is human-readable text, so
grepping it introduced a second failure mode that could report "bucket missing"
for a token or formatting problem and hide what wrangler actually said. The
`r2 object put` calls are the check; a `store()` helper runs the put and, on
failure, prints the setup hint (enable R2, create the bucket, add the R2 scope)
after wrangler's own message, then exits non-zero. A missing bucket, R2 not
enabled and a token without the scope all surface their real error.

## Restoring a dump

`d1 export` emits plain `CREATE TABLE` plus quoted `INSERT`s, so a dump imports
into an **empty** database only; re-importing over existing tables fails on
`table already exists`. The documented path is: create `kiln-restore`, import the
dump, check counts, then swap `database_id` in `wrangler.jsonc` and deploy. For
rows back into the live database, `DROP TABLE` each table from
`worker/schema.sql` first, then import.

## Prerequisites the account still owes

R2 is not enabled on the Cloudflare account (the API answers `Please enable R2
through the Cloudflare Dashboard`, error 10042), so no bucket exists yet and the
workflow's remote path has not run. Needed once: enable R2, `wrangler r2 bucket
create kiln-d1-backups`, add `Workers R2 Storage: Edit` to
`CLOUDFLARE_API_TOKEN`, and optionally a lifecycle rule expiring the prefix after
a year. Until then the job fails at the upload step with the hint in the run log
rather than reporting a green run that stored nothing.

## Evidence

2026-11-29, wrangler 4.163.0: the table list derives to `rate_limits
session_cutoffs learning_opt_in learned_pairs sites` from `worker/schema.sql`,
a dump missing `sites` is rejected and a complete one passes. The `Store in R2`
step was extracted from the YAML and run with a stub `npx`: on failure it showed
wrangler's stderr, then the `::error::` hint, and exited 1 without attempting the
second key; on success it printed `stored s3://…`. Earlier the same day: seeded
database exported to 2,334 bytes / 7 `INSERT`s, restored into an empty database
with counts `2/1/1/1/1`, and an R2 local round trip byte-identical. The workflow
has still not executed against the real account.


## Timeline

- time: 2026-11-29T13:07:15
  kind: decision
  summary: "Created this page: Nightly D1 export to R2, with Time Travel in front"
  source: created via brain create-page
  affects: [d1-backups]

- time: 2026-11-29T13:07:15
  kind: decision
  summary: "Backup layers, workflow shape, restore procedure and rehearsal evidence"
  source: ".github/workflows/d1-backup.yml, docs/production.md, 2026-11-29"
  affects: [d1-backups]

- time: 2026-11-29T13:34:09
  kind: decision
  summary: "Table gate derived from schema.sql; no bucket-list preflight"
  source: ".github/workflows/d1-backup.yml, docs/production.md, 2026-11-29"
  affects: [d1-backups]
