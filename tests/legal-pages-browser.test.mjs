import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { chromium } from 'playwright';

/**
 * The legal pages were checked as markup; this looks at them as a reader does.
 * They reuse the marketing sheet, whose reset zeroes every margin, so styling
 * has to be proven rather than assumed.
 */

const PUBLIC_DIR = path.join(import.meta.dirname, '..', 'public');
const ROUTES = {
  '/': 'landing.html',
  '/privacy': 'privacy.html',
  '/terms': 'terms.html',
};
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json; charset=utf-8',
};

const LAUNCH_ARGS = ['--disable-dev-shm-usage', '--no-first-run', '--disable-background-networking'];

async function launchBrowser() {
  const attempts = [];
  const channels = [...new Set([process.env.KILN_BROWSER_CHANNEL, 'chrome', 'msedge'].filter(Boolean))];
  for (const channel of channels) {
    try {
      return await chromium.launch({ channel, headless: true, timeout: 20_000, args: LAUNCH_ARGS });
    } catch (error) {
      attempts.push(`${channel}: ${String(error?.message || error).split('\n')[0]}`);
    }
  }
  try {
    return await chromium.launch({ headless: true, timeout: 20_000, args: LAUNCH_ARGS });
  } catch (error) {
    attempts.push(`bundled Chromium: ${String(error?.message || error).split('\n')[0]}`);
    throw new Error(`No browser for the legal page checks. ${attempts.join(' | ')}`);
  }
}

async function startServer() {
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');

    if (url.pathname === '/api/status') {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(
        JSON.stringify({
          local: true,
          semantic: false,
          research: false,
          templates: 1,
          apps: 1,
          model: { name: 'Kiln-1', version: '1.0.0', pairs: 1, vocab: 1, local: true },
        }),
      );
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: 'not_found' }));
      return;
    }

    const name = ROUTES[url.pathname] || url.pathname.replace(/^\//, '');
    const file = path.join(PUBLIC_DIR, name);
    if (!file.startsWith(PUBLIC_DIR)) {
      response.writeHead(403);
      response.end();
      return;
    }
    try {
      const body = await fs.readFile(file);
      response.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      response.end(body);
    } catch {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

test('the legal pages render as styled pages, not default document text', async (t) => {
  const { server, origin } = await startServer();
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close();
    server.close();
  });

  const page = await browser.newPage();
  const problems = [];
  page.on('pageerror', (error) => problems.push(String(error?.message || error)));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });

  await page.goto(`${origin}/privacy`, { waitUntil: 'load' });

  const shape = await page.evaluate(() => {
    const size = (node, prop) => parseFloat(getComputedStyle(node)[prop]);
    const heading = document.querySelector('h1');
    const paragraph = document.querySelector('.legal p');
    const section = document.querySelector('.legal h2');
    return {
      title: document.title,
      heading: heading?.textContent.trim(),
      headingSize: size(heading, 'fontSize'),
      paragraphGap: size(paragraph, 'marginBottom'),
      sectionGap: size(section, 'marginTop'),
      ground: getComputedStyle(document.body).backgroundColor,
      sheets: document.styleSheets.length,
    };
  });

  assert.match(shape.title, /Privacy — Kiln/);
  assert.equal(shape.heading, 'Privacy');
  assert.ok(shape.sheets >= 1, 'the marketing sheet loaded');
  assert.notEqual(shape.ground, 'rgba(0, 0, 0, 0)', 'the page has the paper ground');
  assert.ok(shape.headingSize >= 28, `h1 keeps its scale: ${shape.headingSize}px`);
  assert.ok(shape.paragraphGap >= 8, `paragraphs keep their rhythm: ${shape.paragraphGap}px`);
  assert.ok(shape.sectionGap >= 20, `sections keep their spacing: ${shape.sectionGap}px`);

  await page.click('a[href="/terms"]');
  await page.waitForLoadState('load');
  assert.match(page.url(), /\/terms$/);
  assert.equal((await page.textContent('h1'))?.trim(), 'Terms');

  assert.deepEqual(problems, [], 'the pages run without console errors');
});

test('the landing footer lays out its legal column on one row', async (t) => {
  const { server, origin } = await startServer();
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close();
    server.close();
  });

  const page = await browser.newPage();
  await page.goto(`${origin}/`, { waitUntil: 'load' });

  const footer = await page.evaluate(() => {
    const grid = document.querySelector('.foot-grid');
    const columns = grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean) : [];
    const headings = [...document.querySelectorAll('.foot-col h3')].map((node) => node.textContent.trim());
    const links = [...document.querySelectorAll('.foot-col a')].map((node) => node.getAttribute('href'));
    return { columns: columns.length, headings, links };
  });

  assert.equal(footer.columns, 4, 'four footer columns, not a wrapped fourth one');
  assert.ok(footer.headings.includes('Legal'), 'the Legal column is present');
  assert.ok(footer.links.includes('/privacy'));
  assert.ok(footer.links.includes('/terms'));
});
