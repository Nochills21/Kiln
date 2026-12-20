import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import worker from './test-worker.mjs';
import { captureError, errorSignature, resetAlertState, shouldSendAlert } from '../worker/alerts.js';

const ENV = {
  GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  AUTH_SECRET: 'test-auth-secret-0123456789',
};

const healthyDb = { prepare: () => ({ first: async () => ({ ok: 1 }) }) };
const healthRequest = (method = 'GET') => new Request('https://kiln.test/health', { method });
const runtimeUp = async (url) => {
  if (String(url).startsWith('http://127.0.0.1')) {
    return new Response(JSON.stringify({ data: [{ id: 'kiln-local' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  throw new Error(`unexpected fetch: ${url}`);
};
const runtimeDown = async () => {
  throw new TypeError('fetch failed');
};

test('a deployment with a database and a healthy local runtime is healthy', async () => {
  globalThis.fetch = runtimeUp;
  const response = await worker.fetch(healthRequest(), { DB: healthyDb });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/json/);
  assert.equal(response.headers.get('cache-control'), 'no-store');

  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.status, 'ok');
  assert.deepEqual(body.checks.db, { ok: true });
  assert.equal(body.checks.model.ok, true);
  assert.equal(body.checks.model.model, 'kiln-local');
  assert.match(body.checkedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('a missing database binding degrades the deployment', async () => {
  globalThis.fetch = runtimeUp;
  const response = await worker.fetch(healthRequest(), { DB: undefined });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.status, 'degraded');
  assert.deepEqual(body.checks.db, { ok: false, error: 'db_unbound' });
  assert.equal(body.checks.model.ok, true);
});

test('a database that throws is reported by code, not by message', async () => {
  globalThis.fetch = runtimeUp;
  const db = {
    prepare() {
      throw new Error('D1_ERROR: no such table: sites at /secret/path');
    },
  };
  const response = await worker.fetch(healthRequest(), { DB: db });
  assert.equal(response.status, 503);

  const body = await response.json();
  assert.deepEqual(body.checks.db, { ok: false, error: 'db_unreachable' });
  const text = JSON.stringify(body);
  assert.doesNotMatch(text, /D1_ERROR|no such table|\/secret\/path/);
});

test('a local runtime that is not running degrades the deployment', async () => {
  globalThis.fetch = runtimeDown;
  const response = await worker.fetch(healthRequest(), { DB: healthyDb });
  assert.equal(response.status, 503);

  const body = await response.json();
  assert.equal(body.checks.db.ok, true);
  assert.equal(body.checks.model.ok, false);
  assert.equal(body.checks.model.error, 'runtime_unreachable');
});

test('HEAD answers the same status without a body', async () => {
  globalThis.fetch = runtimeUp;
  const response = await worker.fetch(healthRequest('HEAD'), { DB: healthyDb });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '');

  globalThis.fetch = runtimeDown;
  const failed = await worker.fetch(healthRequest('HEAD'), { DB: undefined });
  assert.equal(failed.status, 503);
  assert.equal(await failed.text(), '');
});

test('other methods are refused', async () => {
  const response = await worker.fetch(healthRequest('POST'), { DB: healthyDb });
  assert.equal(response.status, 405);
});

test('alerts are throttled per signature and per minute', () => {
  resetAlertState();
  const first = errorSignature({ status: 500, method: 'GET', path: '/api/x', error: new TypeError('a') });
  const second = errorSignature({ status: 500, method: 'GET', path: '/api/x', error: new TypeError('b') });
  assert.notEqual(first, second);

  const now = 1_000_000;
  assert.equal(shouldSendAlert(first, now), true);
  assert.equal(shouldSendAlert(first, now + 1), false, 'the same failure is not sent twice');
  assert.equal(shouldSendAlert(second, now + 2), true);

  // A fresh window allows five, and the sixth waits even for new signatures.
  for (let index = 0; index < 5; index += 1) {
    assert.equal(shouldSendAlert(`sig-${index}`, now + 61_000 + index), true);
  }
  assert.equal(shouldSendAlert('sig-6', now + 61_010), false);
  resetAlertState();
});

test('captureError logs the path without the query string', async () => {
  resetAlertState();
  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args.map(String).join(' '));
  try {
    await captureError({
      request: new Request('https://kiln.test/api/chat?token=super-secret'),
      env: {},
      error: new TypeError('boom'),
      status: 500,
    });
  } finally {
    console.error = original;
  }

  assert.equal(lines.length, 1);
  const detail = JSON.parse(lines[0]);
  assert.equal(detail.event, 'worker_error');
  assert.equal(detail.path, '/api/chat');
  assert.equal(detail.name, 'TypeError');
  assert.equal(detail.message, 'boom');
  assert.doesNotMatch(lines[0], /super-secret|token=/);
});

test('captureError posts to the webhook when one is configured', async () => {
  resetAlertState();
  const received = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      received.push(JSON.parse(body));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const original = console.error;
  console.error = () => {};
  try {
    await captureError({
      request: new Request('https://kiln.test/api/chat'),
      env: { ERROR_WEBHOOK_URL: `http://127.0.0.1:${port}/hook` },
      error: new Error('the model exploded'),
      status: 500,
    });
  } finally {
    console.error = original;
    await new Promise((resolve) => server.close(resolve));
  }

  assert.equal(received.length, 1);
  assert.match(received[0].text, /^Kiln 500 GET \/api\/chat: Error: the model exploded/);
  assert.equal(received[0].content, received[0].text);
});

/** Mint a real session through the OAuth flow with a mocked Google. */
const originalFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

function cookieFor(response, name) {
  const values =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')].filter(Boolean);
  const entry = values.find((value) => value.startsWith(`${name}=`));
  return entry ? entry.split(';')[0] : '';
}

async function signedInSession() {
  const start = await worker.fetch(new Request('https://kiln.test/api/auth/google/start'), ENV);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const oauthCookie = cookieFor(start, 'kiln_oauth');

  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'access-1', token_type: 'Bearer' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (target === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return new Response(
        JSON.stringify({ sub: 'google-ada', email: 'ada@example.com', email_verified: true, name: 'Ada' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const callback = await worker.fetch(
    new Request(`https://kiln.test/api/auth/google/callback?code=code-1&state=${encodeURIComponent(state)}`, {
      headers: { cookie: oauthCookie },
    }),
    ENV,
  );
  globalThis.fetch = originalFetch;
  return cookieFor(callback, 'kiln_session');
}

async function withWebhook(run) {
  const received = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      received.push(JSON.parse(body));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const original = console.error;
  console.error = () => {};
  try {
    await run(`http://127.0.0.1:${port}/hook`);
  } finally {
    console.error = original;
    await new Promise((resolve) => server.close(resolve));
  }
  return received;
}

/** A database whose session lookups work and whose learning table fails. */
function brokenLearningDb(message) {
  return {
    prepare(sql) {
      if (String(sql).includes('learning_opt_in')) throw new Error(message);
      const api = {
        bind: () => api,
        first: async () => null,
        all: async () => ({ results: [] }),
        run: async () => ({ meta: { changes: 0 } }),
      };
      return api;
    },
  };
}

test('a thrown route failure is captured and alerted', async () => {
  resetAlertState();
  const session = await signedInSession();

  const received = await withWebhook(async (webhookUrl) => {
    const response = await worker.fetch(
      new Request('https://kiln.test/api/learning/me', { headers: { cookie: session } }),
      { ...ENV, DB: brokenLearningDb('D1_ERROR: network unreachable'), ERROR_WEBHOOK_URL: webhookUrl },
    );
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'internal' });
  });

  assert.equal(received.length, 1);
  assert.match(received[0].text, /^Kiln 500 GET \/api\/learning\/me/);
  assert.match(received[0].text, /D1_ERROR: network unreachable/);
});

test('a 5xx a route handled itself is captured too', async () => {
  resetAlertState();
  const session = await signedInSession();

  // A missing learning schema is answered as 503 by the route, not thrown.
  const received = await withWebhook(async (webhookUrl) => {
    const response = await worker.fetch(
      new Request('https://kiln.test/api/learning/me', { headers: { cookie: session } }),
      {
        ...ENV,
        DB: brokenLearningDb('D1_ERROR: no such table: learning_opt_in'),
        ERROR_WEBHOOK_URL: webhookUrl,
      },
    );
    assert.equal(response.status, 503);
  });

  assert.equal(received.length, 1);
  assert.match(received[0].text, /^Kiln 503 GET \/api\/learning\/me/);
});
