---
id: health-and-error-alerts
title: Health route and error capture for production failures
category: decision
status: active
created: "2026-11-29T13:14:13"
updated: "2026-11-29T13:14:13"
---

<!-- compiled_truth -->
## `/health`

`GET`/`HEAD /health` in `worker/health.js`, routed before the auth routes and
outside the `/api/` prefix. It is public on purpose: a check that needed a
session could not tell "signed out" from "database gone". It answers 200 with
`{ ok, status: "ok", checkedAt, checks: { db, model } }` or 503 with
`status: "degraded"` and an error code per failing check (`db_unbound`,
`db_no_answer`, `db_unreachable`, `assets_unbound`, `model_asset_<status>`,
`model_asset_unreachable`). It never echoes exception text, because the route is
public and SQL errors carry query fragments.

The checks are deliberately cheap: one `SELECT 1` and one status read of
`/model/weights.json`, with the asset body cancelled rather than downloaded, and
a 2.5s timeout on each so a hung binding fails the check instead of the request.
The model is never parsed on this path. `cache-control: no-store`. `robots.txt`
disallows `/health`.

## Error capture

`worker/alerts.js`. Every unhandled exception and every 5xx response is captured
once, in the entry's `fetch`: the thrown path in the `catch`, and the handled path
after `harden(...)` when `response.status >= 500` (a route that folds a failure
into `shared_learning_not_initialized` used to be quieter than a thrown one).

Each capture writes one JSON line to `console.error` for Workers Logs:
`event: "worker_error"`, status, method, path, error name, message (300 chars),
stack (1500 chars), `cf-ray`. The path is logged without its query string;
headers, cookies and bodies are never included.

With `ERROR_WEBHOOK_URL` set (a secret; Slack `text` and Discord `content` are
both sent), the same event is POSTed through `ctx.waitUntil` with a 3s timeout so
the reply is not delayed. Alerts are throttled per isolate: five a minute overall
and one per identical signature (status+method+path+error) per five minutes;
logs are never throttled. `captureError` is wrapped so it cannot escalate: a
throwing env proxy, a throwing console and a rejected webhook all leave the 500
reply intact — an existing production test passes a Proxy env that throws on
every read and it still gets the branded 500.

## Evidence

`tests/health-route.test.mjs` (12): healthy 200 shape and headers; missing DB,
throwing DB (code only, message not leaked), 404 asset, missing ASSETS, HEAD,
405; throttle window and signature dedupe; log line with a `?token=` query
stripped; webhook POST body; end-to-end 500 from a signed session with a broken
learning table arriving as an alert; end-to-end 503 that the route handled itself
also alerting. Full suite 538/538. In `wrangler dev` on 2026-11-29,
`GET /health` answered 200 with both checks true and `cache-control: no-store`,
`HEAD` answered 200 with no body, `POST` answered 405.


## Timeline

- time: 2026-11-29T13:14:13
  kind: decision
  summary: "Created this page: Health route and error capture for production failures"
  source: created via brain create-page
  affects: [health-and-error-alerts]

- time: 2026-11-29T13:14:13
  kind: decision
  summary: "Health contract, 5xx capture, alert throttling and evidence"
  source: "worker/health.js, worker/alerts.js, worker/index.js, tests/health-route.test.mjs, 2026-11-29"
  affects: [health-and-error-alerts]
