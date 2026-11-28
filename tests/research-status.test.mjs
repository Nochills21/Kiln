import test from 'node:test';
import assert from 'node:assert/strict';

import worker from './test-worker.mjs';
import { AUTH_ENV, sessionCookie, withSession } from './test-auth.mjs';

const SESSION = sessionCookie();
const LOOPBACK_SIDECAR = { BROWSER_SERVICE_URL: 'http://127.0.0.1:8790' };

function status(url, env) {
  return worker.fetch(withSession(new Request(url), SESSION), { ...AUTH_ENV, ...env });
}

test('status does not advertise a loopback sidecar from a deployed origin', async () => {
  const body = await (await status('https://kiln.test/api/status', LOOPBACK_SIDECAR)).json();
  assert.equal(body.research, false);
});

test('status keeps a loopback sidecar on a loopback origin', async () => {
  const body = await (await status('http://127.0.0.1:8787/api/status', LOOPBACK_SIDECAR)).json();
  assert.equal(body.research, true);
});

test('status advertises a sidecar the deployment can actually reach', async () => {
  const body = await (
    await status('https://kiln.test/api/status', {
      BROWSER_SERVICE_URL: 'https://sidecar.example.internal',
    })
  ).json();
  assert.equal(body.research, true);
});

test('status reports research off when no sidecar is configured', async () => {
  const body = await (await status('https://kiln.test/api/status', {})).json();
  assert.equal(body.research, false);
});

test('a loopback sidecar refuses research instead of forwarding to a dead address', async () => {
  const response = await worker.fetch(
    withSession(
      new Request('https://kiln.test/api/research/answer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'what is kiln' }),
      }),
      SESSION,
    ),
    { ...AUTH_ENV, ...LOOPBACK_SIDECAR },
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'research_unavailable');
});

test('a loopback sidecar refuses fix requests from a deployed origin', async () => {
  const response = await worker.fetch(
    withSession(
      new Request('https://kiln.test/api/fix', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ error: { message: 'boom' } }),
      }),
      SESSION,
    ),
    { ...AUTH_ENV, ...LOOPBACK_SIDECAR },
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'browser_service_unavailable');
});
