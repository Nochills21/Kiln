import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

const artifactDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-ui-shutdown-'));
const preview = await listen((request, response) => {
  if (request.url === '/slow') {
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shutdown fixture</title><style>body{font-family:Georgia,serif;background:#fffdf8;color:#1d1b18;margin:0}main{padding:40px}h1{font-size:2rem}p{max-width:60ch}</style></head><body><main><h1>Shutdown fixture</h1><p>This page finishes after shutdown has started.</p></main></body></html>`);
    }, 700);
    return;
  }
  response.writeHead(404);
  response.end();
});

const port = await freePort();
process.env.KILN_BROWSER_PORT = String(port);
process.env.KILN_BROWSER_HOST = '127.0.0.1';
process.env.KILN_PREVIEW_ORIGINS = preview.origin;
process.env.KILN_APP_ORIGINS = preview.origin;
process.env.KILN_UI_ARTIFACT_DIR = artifactDir;
delete process.env.KILN_VISION_MODEL;
delete process.env.KILN_VISION_API_KEY;
delete process.env.OPENAI_API_KEY;

const { shutdown } = await import('../dist/server.js');
const base = `http://127.0.0.1:${port}`;

after(async () => {
  await shutdown();
  await new Promise((resolve) => preview.server.close(resolve));
  fs.rmSync(artifactDir, { recursive: true, force: true });
});

test('shutdown waits for an in-flight UI verification, then refuses new work', { timeout: 120_000 }, async () => {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const health = await fetch(`${base}/health/ui`);
      if (health.ok) break;
    } catch {
      // The service is still binding.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const request = fetch(`${base}/api/qa/ui`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      previewUrl: `${preview.origin}/slow`,
      viewports: ['desktop'],
      interactionLimit: 0,
    }),
    signal: AbortSignal.timeout(30_000),
  }).then(async (response) => ({ status: response.status, body: await response.json() }));

  await new Promise((resolve) => setTimeout(resolve, 250));
  await shutdown();
  const result = await request;
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.status, 'PASSED', JSON.stringify(result.body.defects));

  await shutdown(); // idempotent
  await assert.rejects(fetch(`${base}/health/ui`, { signal: AbortSignal.timeout(1_000) }));
});
