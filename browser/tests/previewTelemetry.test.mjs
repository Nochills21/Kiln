import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

const app = await listen((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html' });
  response.end('<!doctype html><title>telemetry fixture</title>');
});
const port = await freePort();
process.env.KILN_BROWSER_PORT = String(port);
process.env.KILN_BROWSER_HOST = '127.0.0.1';
process.env.KILN_APP_ORIGINS = app.origin;
process.env.KILN_PREVIEW_ORIGINS = app.origin;

const { shutdown } = await import('../dist/server.js');
const base = `http://127.0.0.1:${port}`;

after(async () => {
  await shutdown();
  await new Promise((resolve) => app.server.close(resolve));
});

test('preview telemetry is buffered in bounded batches and drained by cursor', { timeout: 30_000 }, async () => {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const health = await fetch(`${base}/health/ui`);
      if (health.ok) break;
    } catch {
      // The service is still binding.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const events = Array.from({ length: 30 }, (_, index) => ({
    source: 'kiln-preview',
    type: 'CONSOLE_ERROR',
    route: '/',
    at: new Date().toISOString(),
    payload: { message: `bounded event ${index}` },
  }));
  const posted = await fetch(`${base}/api/preview/telemetry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'workspace', events }),
  });
  assert.equal(posted.status, 202);
  const receipt = await posted.json();
  assert.equal(receipt.accepted, 25, JSON.stringify(receipt));

  const first = await fetch(`${base}/api/preview/telemetry?sessionId=workspace&after=0`);
  assert.equal(first.status, 200);
  const drained = await first.json();
  assert.equal(drained.events.length, 25);
  assert.equal(drained.cursor, 25);

  const second = await fetch(
    `${base}/api/preview/telemetry?sessionId=workspace&after=${drained.cursor}`,
  );
  const empty = await second.json();
  assert.equal(empty.events.length, 0);
  assert.equal(empty.cursor, 25);
});
