/**
 * GET /health — the checks a monitor can run without a session.
 *
 * It answers for the two things the Worker cannot serve without: the D1 binding
 * (sites, shared learning, limits) and the model asset the engine loads from
 * `public/model`. Both are checked cheaply on every call: one indexed query and
 * one asset status, no model parse, no body download.
 *
 * A failure is answered with 503 and an error code, never with the exception
 * text: SQL errors and asset errors can carry paths and query fragments, and
 * /health is public.
 */

import { methodNotAllowed } from './http.js';

const CHECK_TIMEOUT_MS = 2500;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** A hung binding must not hang the monitor: fail the check, not the request. */
async function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function checkDatabase(env) {
  if (!env?.DB) return { ok: false, error: 'db_unbound' };
  try {
    const row = await withTimeout(env.DB.prepare('SELECT 1 AS ok').first(), CHECK_TIMEOUT_MS);
    return row ? { ok: true } : { ok: false, error: 'db_no_answer' };
  } catch (error) {
    console.error('health: database check failed:', error?.message || error);
    return { ok: false, error: 'db_unreachable' };
  }
}

async function checkModelAsset(env, request) {
  if (!env?.ASSETS) return { ok: false, error: 'assets_unbound' };
  try {
    const response = await withTimeout(
      env.ASSETS.fetch(new Request(new URL('/model/weights.json', request.url))),
      CHECK_TIMEOUT_MS,
    );
    // Only the status matters. Dropping the body keeps a monitor that polls
    // every minute from pulling the whole weights file each time.
    await response.body?.cancel?.();
    if (!response.ok) return { ok: false, error: `model_asset_${response.status}` };
    return { ok: true };
  } catch (error) {
    console.error('health: model asset check failed:', error?.message || error);
    return { ok: false, error: 'model_asset_unreachable' };
  }
}

export async function health(request, env) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed();

  const [db, model] = await Promise.all([checkDatabase(env), checkModelAsset(env, request)]);
  const ok = db.ok && model.ok;
  const body = {
    ok,
    status: ok ? 'ok' : 'degraded',
    checkedAt: new Date().toISOString(),
    checks: { db, model },
  };

  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  };
  // HEAD asks the same question and carries the same status, without a body.
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(body), {
    status: ok ? 200 : 503,
    headers,
  });
}
