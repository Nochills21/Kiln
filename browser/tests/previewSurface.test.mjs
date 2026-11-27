import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import { createBrowserServiceClient, createLivePreviewTelemetry } from '../../agent/qa-client.mjs';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const publicRoot = path.join(projectRoot, 'public');
const previewBundle = path.join(publicRoot, 'preview', 'kiln-preview.js');

const MIME = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

// Mirrors the browser service's bounded transit buffer. The agent's live feed
// below drains this into the real PreviewTelemetry receiver, so the test never
// replays events captured from the page.
const telemetryBuffer = [];
let telemetryCursor = 0;

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    request.on('data', (chunk) => {
      total += chunk.length;
      if (total > 256_000) {
        reject(new Error('body too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

const surface = await new Promise((resolve) => {
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/api/preview/telemetry') {
      if (request.method === 'POST') {
        try {
          const body = JSON.parse(await readBody(request));
          for (const event of Array.isArray(body.events) ? body.events.slice(0, 25) : []) {
            telemetryCursor += 1;
            telemetryBuffer.push({ seq: telemetryCursor, event });
            if (telemetryBuffer.length > 240) telemetryBuffer.shift();
          }
          response.writeHead(202, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ ok: true, cursor: telemetryCursor }));
        } catch {
          response.writeHead(400, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: 'bad_json' }));
        }
        return;
      }
      if (request.method === 'GET') {
        const after = Math.max(0, Number(url.searchParams.get('after')) || 0);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            cursor: telemetryCursor,
            events: telemetryBuffer.filter((entry) => entry.seq > after).map((entry) => entry.event),
          }),
        );
        return;
      }
    }
    const pathname = decodeURIComponent(url.pathname);
    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const file = path.resolve(publicRoot, relative);
    if (!file.startsWith(`${publicRoot}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
      return;
    }
    response.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    fs.createReadStream(file).pipe(response);
  });
  server.listen(0, '127.0.0.1', () => {
    resolve({ server, origin: `http://127.0.0.1:${server.address().port}` });
  });
});

let browser = null;

async function launchBrowser() {
  const options = { headless: true };
  try {
    return await chromium.launch({ ...options, channel: process.env.KILN_BROWSER_CHANNEL || 'chrome' });
  } catch {
    return chromium.launch(options);
  }
}

after(async () => {
  await browser?.close().catch(() => {});
  await new Promise((resolve) => surface.server.close(resolve));
});

test(
  'the real Kiln preview surface injects the bridge and its telemetry reaches the pane and receiver',
  { timeout: 120_000 },
  async () => {
    const build = process.platform === 'win32'
      ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm run studio:build'], {
          cwd: projectRoot,
          encoding: 'utf8',
        })
      : spawnSync('npm', ['run', 'studio:build'], {
          cwd: projectRoot,
          encoding: 'utf8',
        });
    assert.equal(
      build.status,
      0,
      `studio build failed\n${String(build.stdout || '').slice(-2_000)}\n${String(build.stderr || '').slice(-2_000)}`,
    );
    assert.ok(fs.existsSync(previewBundle), 'build the studio bundle before this test: npm run studio:build');
    browser = await launchBrowser();
    const page = await browser.newPage();
    await page.goto(`${surface.origin}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.KilnPreview), null, { timeout: 15_000 });

    const resources = await page.evaluate(() =>
      performance.getEntriesByType('resource').map((entry) => entry.name),
    );
    assert.ok(
      resources.some((name) => name.endsWith('/preview/kiln-preview.js')),
      'the real studio bundle loaded from public/index.html',
    );

    await page.evaluate(() => {
      window.__kilnSurfaceTelemetry = [];
      window.addEventListener('message', (event) => {
        if (event.data?.source === 'kiln-preview') window.__kilnSurfaceTelemetry.push(event.data);
      });
    });

    const live = createLivePreviewTelemetry({
      client: createBrowserServiceClient({ baseUrl: surface.origin }),
      sessionId: 'workspace',
      intervalMs: 100,
    });
    await live.ready;

    await page.evaluate(() => {
      window.KilnPreview.open({
        title: 'Surface telemetry',
        html: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Surface</title></head><body><main><h1>Surface telemetry</h1><p>This is a real preview-pane render.</p></main><script>console.error('surface bridge check'); throw new Error('surface runtime check');</script></body></html>`,
      });
    });

    const iframe = page.locator('iframe[title="Surface telemetry"]');
    await iframe.waitFor({ state: 'attached', timeout: 10_000 });
    const srcdoc = await iframe.getAttribute('srcdoc');
    assert.match(srcdoc || '', /data-kiln-preview-bridge="true"/, 'the pane injected the bridge into srcdoc');
    assert.match(srcdoc || '', /__kilnPreviewBridge/, 'the injected srcdoc contains the bridge implementation');

    let frame = null;
    for (let attempt = 0; attempt < 50 && !frame; attempt += 1) {
      frame = page.frames().find((entry) => entry !== page.mainFrame() && entry.url() === 'about:srcdoc') || null;
      if (!frame) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(frame, 'the preview iframe created a real browser frame');
    await frame.waitForFunction(() => window.__kilnPreviewBridge === true, null, { timeout: 10_000 });
    assert.equal(await frame.evaluate(() => window.__kilnPreviewTelemetry.events.length > 0), true);

    try {
      await page.waitForFunction(
        () =>
          window.__kilnSurfaceTelemetry.some(
            (event) =>
              (event.type === 'RUNTIME_EXCEPTION' || event.type === 'CONSOLE_ERROR') &&
              String(event.payload?.message || '').includes('surface'),
          ),
        null,
        { timeout: 10_000 },
      );

      // The pane is the live surface receiver: runtime exceptions open its issue drawer.
      await page.getByText('surface runtime check', { exact: false }).first().waitFor({ timeout: 10_000 });
      assert.equal(await page.locator('[data-testid="kiln-preview-pane"]').count(), 1);

      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && live.receiver.summary().counts.errors < 2) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const summary = live.receiver.summary();
      assert.equal(summary.status, 'error');
      assert.ok(summary.counts.errors >= 2, JSON.stringify(summary));
      assert.match(live.receiver.digest(), /surface runtime check/);
    } finally {
      live.stop();
    }
  },
);
