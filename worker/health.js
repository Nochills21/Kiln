/**
 * GET /health — the checks a monitor can run without a session.
 *
 * It answers for the two things the Worker cannot serve without: the D1 binding
 * (sites, shared learning, limits) and the local Kiln model runtime. A failure
 * is answered with 503 and an error code, never with exception text.
 */

import { methodNotAllowed } from './http.js';
import { checkRuntime } from '../runtime/client.mjs';

const CHECK_TIMEOUT_MS = 2500;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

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

async function checkModelRuntime(env) {
  try {
    const result = await withTimeout(checkRuntime(env, { timeoutMs: CHECK_TIMEOUT_MS }), CHECK_TIMEOUT_MS + 200);
    return result.ok
      ? { ok: true, model: result.model, baseUrl: result.baseUrl }
      : { ok: false, error: result.error || 'model_unavailable' };
  } catch {
    return { ok: false, error: 'model_unavailable' };
  }
}

export async function health(request, env) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed();

  const [db, model] = await Promise.all([checkDatabase(env), checkModelRuntime(env)]);
  const ok = db.ok && model.ok;
  const body = {
    ok,
    status: ok ? 'ok' : 'degraded',
    checkedAt: new Date().toISOString(),
    checks: { db, model },
  };
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(body), {
    status: ok ? 200 : 503,
    headers,
  });
}
