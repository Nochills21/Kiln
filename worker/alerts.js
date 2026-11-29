/**
 * Error capture for the deployed Worker.
 *
 * Every unhandled exception produces one structured JSON line on
 * `console.error`, which Workers Logs indexes, and — when `ERROR_WEBHOOK_URL`
 * is set — one POST to that endpoint through `ctx.waitUntil`, so the alert goes
 * out after the reply without delaying it. Slack (`text`) and Discord
 * (`content`) both accept the payload.
 *
 * What leaves the Worker: the method, the path (never the query string, which
 * can carry tokens), the error name and a truncated message and stack, and the
 * Cloudflare ray id. No headers, no cookies, no request or response body.
 *
 * Alerts are throttled per isolate: at most five a minute overall, and the same
 * signature at most once every five minutes, so one repeating bug cannot page
 * anyone a hundred times. Logs are never throttled.
 */

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 5;
const REPEAT_MS = 5 * 60_000;
const TRACKED_SIGNATURES = 200;

let windowStart = 0;
let windowCount = 0;
const lastSent = new Map();

/** The identity of a failure: same status, method, path and error = one alert. */
export function errorSignature({ status, method, path, error }) {
  const name = error?.name || 'Error';
  const message = String(error?.message ?? error ?? '').slice(0, 120);
  return `${status} ${method} ${path} ${name}: ${message}`;
}

/** True when this failure should be sent now. Mutates the throttle window. */
export function shouldSendAlert(signature, now = Date.now()) {
  if (now - windowStart >= WINDOW_MS) {
    windowStart = now;
    windowCount = 0;
  }
  if (windowCount >= MAX_PER_WINDOW) return false;
  const previous = lastSent.get(signature) || 0;
  if (previous && now - previous < REPEAT_MS) return false;

  windowCount += 1;
  lastSent.set(signature, now);
  if (lastSent.size > TRACKED_SIGNATURES) {
    for (const [key, at] of lastSent) {
      if (now - at > REPEAT_MS) lastSent.delete(key);
    }
  }
  return true;
}

/** Tests only: forget the throttle window. */
export function resetAlertState() {
  windowStart = 0;
  windowCount = 0;
  lastSent.clear();
}

/**
 * Capture never escalates: a broken env, a throwing console or a rejected
 * webhook must still leave the 500 reply intact. Errors here are swallowed on
 * purpose, with one last line to the log when even that works.
 */
export async function captureError(options) {
  try {
    return await reportError(options);
  } catch (failure) {
    try {
      console.error('alert capture failed:', failure?.message || failure);
    } catch {
      // Nothing left to report with.
    }
    return null;
  }
}

async function reportError({ request, env, ctx, error, status = 500 }) {
  let path = '(unparsed)';
  try {
    path = new URL(request.url).pathname;
  } catch {
    // A malformed URL is itself worth reporting; keep the placeholder path.
  }
  const method = request?.method || 'GET';
  const detail = {
    event: 'worker_error',
    status,
    method,
    path,
    name: error?.name || 'Error',
    message: String(error?.message ?? error ?? '').slice(0, 300),
    stack: typeof error?.stack === 'string' ? error.stack.slice(0, 1500) : null,
    ray: request?.headers?.get?.('cf-ray') || null,
  };
  console.error(JSON.stringify(detail));

  const endpoint = env?.ERROR_WEBHOOK_URL;
  if (!endpoint) return null;
  if (!shouldSendAlert(errorSignature({ status, method, path, error }))) return null;

  const text =
    `Kiln ${status} ${method} ${path}: ${detail.name}: ${detail.message}` +
    (detail.ray ? ` (ray ${detail.ray})` : '');
  const send = fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, content: text }),
    signal: AbortSignal.timeout(3000),
  })
    .then((response) => {
      if (!response.ok) console.error(`alert webhook returned ${response.status}`);
    })
    .catch((failure) => console.error(`alert webhook failed: ${failure?.message || failure}`));

  if (ctx?.waitUntil) {
    ctx.waitUntil(send);
    return send;
  }
  return send;
}
