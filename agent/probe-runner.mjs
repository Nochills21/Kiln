#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

/**
 * Headless runtime probe.
 *
 * Spawned by agent/runtime-probe.mjs. The page is served from its own
 * directory over loopback so built module scripts and relative assets load
 * exactly as they would in a preview. The browser is isolated and only the
 * loopback origin is allowed to make requests.
 *
 * Reported diagnostics:
 *   RUNTIME_THROWN              an uncaught exception reached the page
 *   RUNTIME_UNHANDLED_REJECTION a promise rejected with no handler
 *   RUNTIME_CONSOLE             console.error was called
 *   RUNTIME_BLANK_ROOT          the render root is missing or empty
 *   RUNTIME_PROBE               the probe could not run or exceeded its timeout
 */

const args = process.argv.slice(2);
const pagePath = args[0];
const flag = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const rootSelector = flag('--root', '#root, #app, #__next, [data-root]');
const settleMs = Math.max(0, Math.min(5000, Number(flag('--settle', 100)) || 0));
const timeoutMs = Math.max(1000, Math.min(120000, Number(flag('--timeout', 30000)) || 30000));
const file = pagePath ? path.resolve(pagePath) : '';

const diagnostics = [];
let browser = null;
let server = null;

function add(code, message, error) {
  diagnostics.push({
    stage: 'runtime',
    file: file || '?',
    line: 1,
    column: 1,
    code,
    message: String(message == null ? code : message).replace(/\s+/g, ' ').slice(0, 500),
  });
}

function closeServer() {
  if (!server) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => resolve();
    server.close(done);
    server.closeAllConnections?.();
    setTimeout(done, 1000).unref();
  });
}

function contentType(extension) {
  return (
    {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.mjs': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.woff': 'font/woff',
      '.woff2': 'font/woff2',
      '.map': 'application/json; charset=utf-8',
    }[extension] || 'application/octet-stream'
  );
}

async function startServer() {
  const root = path.dirname(file);
  const origin = await new Promise((resolve, reject) => {
    const instance = http.createServer((request, response) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405);
        response.end();
        return;
      }
      let pathname;
      try {
        pathname = decodeURIComponent(new URL(request.url || '/', 'http://127.0.0.1').pathname);
      } catch {
        response.writeHead(400);
        response.end();
        return;
      }
      if (pathname === '/') pathname = '/index.html';
      let absolute = path.resolve(root, `.${pathname}`);
      if (absolute !== root && !absolute.startsWith(root + path.sep)) {
        response.writeHead(403);
        response.end();
        return;
      }
      try {
        if (fs.statSync(absolute).isDirectory()) absolute = path.join(absolute, 'index.html');
        const body = fs.readFileSync(absolute);
        response.writeHead(200, {
          'content-type': contentType(path.extname(absolute).toLowerCase()),
          'cache-control': 'no-store',
        });
        if (request.method === 'HEAD') response.end();
        else response.end(body);
      } catch {
        response.writeHead(404);
        response.end('Not found');
      }
    });
    server = instance;
    instance.once('error', reject);
    instance.listen(0, '127.0.0.1', () => {
      instance.off('error', reject);
      resolve(`http://127.0.0.1:${instance.address().port}`);
    });
  });
  return origin;
}

async function launchBrowser() {
  const channel = process.env.KILN_BROWSER_CHANNEL || 'chrome';
  const launchOptions = {
    headless: true,
    timeout: timeoutMs,
    args: ['--disable-dev-shm-usage', '--no-first-run', '--disable-background-networking'],
  };
  try {
    return await chromium.launch({ ...launchOptions, channel });
  } catch (channelError) {
    try {
      return await chromium.launch(launchOptions);
    } catch (fallbackError) {
      const first = channelError instanceof Error ? channelError.message.split('\n')[0] : String(channelError);
      const second = fallbackError instanceof Error ? fallbackError.message.split('\n')[0] : String(fallbackError);
      throw new Error(
        `headless browser unavailable (${channel}): ${first}; bundled Chromium: ${second}. Install Chrome or run "npx playwright install chromium".`,
      );
    }
  }
}

async function collect() {
  if (!file || !fs.existsSync(file)) {
    add('RUNTIME_PROBE', `page not found: ${file || '?'}`);
    return;
  }

  const origin = await startServer();
  browser = await launchBrowser();
  const context = await browser.newContext({
    serviceWorkers: 'block',
    acceptDownloads: false,
    javaScriptEnabled: true,
    viewport: { width: 1280, height: 800 },
  });
  await context.route('**/*', async (route) => {
    const requestUrl = route.request().url();
    if (requestUrl.startsWith(`${origin}/`) || requestUrl.startsWith('data:') || requestUrl.startsWith('blob:')) {
      await route.continue();
    } else {
      await route.abort('blockedbyclient');
    }
  });

  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (error) => {
    const message = error instanceof Error ? error.message : String(error);
    // Chromium may surface a rejected promise as a page error too; the
    // unhandledrejection listener below gives it the more specific code.
    if (/uncaught\s*\(in promise\)/i.test(message)) return;
    pageErrors.push(message);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text() || 'console.error');
  });
  await page.addInitScript(() => {
    window.__kilnRejections = [];
    window.addEventListener('unhandledrejection', (event) => {
      let message = 'unhandled promise rejection';
      let stack = '';
      try {
        if (event.reason instanceof Error) {
          message = event.reason.message;
          stack = event.reason.stack || '';
        } else {
          message = String(event.reason);
        }
      } catch {
        // Keep the generic message for an unprintable rejection reason.
      }
      window.__kilnRejections.push({ message, stack });
    });
  });

  let navigationError = '';
  try {
    await page.goto(`${origin}/${encodeURIComponent(path.basename(file))}`, {
      waitUntil: 'load',
      timeout: timeoutMs,
    });
    await page.waitForTimeout(settleMs);
  } catch (error) {
    navigationError = error instanceof Error ? error.message : String(error);
  }

  const rejections = await page
    .evaluate(() => window.__kilnRejections || [])
    .catch(() => []);
  let rootState = { empty: false, explicit: false };
  try {
    rootState = await page.evaluate((selector) => {
      const selectors = String(selector)
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      const explicit = selectors.map((part) => document.querySelector(part)).find(Boolean) || null;
      const root = explicit || document.querySelector('main, [role="main"]') || document.body;
      if (!root) return { empty: true, explicit: Boolean(explicit) };
      const clone = root.cloneNode(true);
      clone.querySelectorAll?.('script, style, template').forEach((node) => node.remove());
      const text = (clone.textContent || '').replace(/\s+/g, ' ').trim();
      const media = root.querySelectorAll('img, svg, canvas, input, button, select, textarea, video, iframe, hr').length;
      return { empty: text.length === 0 && media === 0, explicit: Boolean(explicit) };
    }, rootSelector);
  } catch (error) {
    add('RUNTIME_PROBE', `could not inspect the page root: ${error instanceof Error ? error.message : String(error)}`);
  }

  for (const message of pageErrors) add('RUNTIME_THROWN', message);
  for (const rejection of rejections) add('RUNTIME_UNHANDLED_REJECTION', rejection.message || 'unhandled promise rejection');
  for (const message of consoleErrors) add('RUNTIME_CONSOLE', message);
  if (navigationError) add('RUNTIME_PROBE', `navigation failed: ${navigationError}`);
  if (rootState.empty) {
    add(
      'RUNTIME_BLANK_ROOT',
      rootState.explicit
        ? `render root ${rootSelector} is empty after load`
        : 'no render root found and the page body is empty after load',
    );
  }

}

let watchdog;
try {
  await Promise.race([
    collect(),
    new Promise((_, reject) => {
      watchdog = setTimeout(
        () => reject(new Error(`headless runtime check exceeded ${timeoutMs}ms`)),
        timeoutMs,
      );
    }),
  ]);
} catch (error) {
  add('RUNTIME_PROBE', error instanceof Error ? error.message : String(error));
} finally {
  clearTimeout(watchdog);
  await browser?.close().catch(() => {});
  await closeServer();
}

process.stdout.write(`${JSON.stringify({ ok: diagnostics.length === 0, diagnostics })}\n`);
process.exit(diagnostics.length ? 1 : 0);
