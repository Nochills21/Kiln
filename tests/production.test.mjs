import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import worker from '../worker/index.js';
import { harden } from '../worker/http.js';

/**
 * The production surface: headers every response carries, the documents bad
 * URLs get, the crawler files, and the error boundary. These are the parts a
 * deployment is judged on before anyone reads the copy.
 */

const root = path.join(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const html = (body, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

/** A static-assets binding with a fixed file map. */
const assets = (files) => ({
  async fetch(request) {
    const file = files[new URL(request.url).pathname];
    if (file === undefined) return new Response('not found', { status: 404 });
    if (file instanceof Error) throw file;
    return typeof file === 'function' ? file() : html(file);
  },
});

const landing = '<!doctype html><html lang="en"><title>Site</title></html>';

test('every page response carries the security headers', async () => {
  const response = await worker.fetch(new Request('https://kiln.example/'), {
    ASSETS: assets({ '/landing.html': landing }),
  });
  const csp = response.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.doesNotMatch(csp, /huggingface|jsdelivr|wasm-unsafe-eval/, 'no legacy browser-model hosts in the CSP');
  assert.match(csp, /connect-src 'self'/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(response.headers.get('permissions-policy').includes('camera=()'), true);
  assert.match(response.headers.get('strict-transport-security'), /max-age=31536000/);
});

test('HSTS is not sent over plain HTTP, so local development is not pinned', async () => {
  const response = await worker.fetch(new Request('http://127.0.0.1:8787/'), {
    ASSETS: assets({ '/landing.html': landing }),
  });
  assert.equal(response.headers.get('strict-transport-security'), null);
});

test('an unknown path is a 404 document, not the landing page with 200', async () => {
  const response = await worker.fetch(new Request('https://kiln.example/no-such-page'), {
    ASSETS: assets({ '/landing.html': landing, '/404.html': '<h1>missing</h1>' }),
  });
  assert.equal(response.status, 404);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(await response.text(), /missing/);
});

test('a direct request for the 404 document is served, not redirected to the gate', async () => {
  const response = await worker.fetch(new Request('https://kiln.example/404.html'), {
    ASSETS: assets({ '/404.html': '<h1>missing</h1>', '/index.html': '<h1>app</h1>' }),
  });
  assert.equal(response.status, 200, 'the document should be served as a document');
  assert.equal(response.headers.get('location'), null, 'signed-out visitors must not be redirected');
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(await response.text(), /missing/);
});

test('a missing asset is a plain 404, not HTML a script cannot parse', async () => {
  const response = await worker.fetch(new Request('https://kiln.example/model/missing.json'), {
    ASSETS: assets({ '/404.html': '<h1>missing</h1>' }),
  });
  assert.equal(response.status, 404);
  assert.match(response.headers.get('content-type'), /text\/plain/);
});

test('an unknown API route stays JSON', async () => {
  const response = await worker.fetch(new Request('https://kiln.example/api/nope'), { ASSETS: assets({}) });
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: 'not_found' });
});

test('robots.txt keeps the app out of the index and names the sitemap', async () => {
  const response = await worker.fetch(new Request('https://kiln.example/robots.txt'), { ASSETS: assets({}) });
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.match(body, /Disallow: \/app/);
  assert.match(body, /Disallow: \/api\//);
  assert.match(body, /Sitemap: https:\/\/kiln\.example\/sitemap\.xml/);
});

test('sitemap.xml is absolute on the origin that served it', async () => {
  const response = await worker.fetch(new Request('https://kiln.example/sitemap.xml'), { ASSETS: assets({}) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /xml/);
  const body = await response.text();
  assert.match(body, /<loc>https:\/\/kiln\.example\/<\/loc>/);
});

test('a thrown handler is a branded 500 that echoes no error text', async () => {
  const response = await worker.fetch(new Request('https://kiln.example/'), {
    ASSETS: assets({ '/landing.html': new Error('secret-internal-detail') }),
  });
  assert.equal(response.status, 500);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const body = await response.text();
  assert.doesNotMatch(body, /secret-internal-detail/);
  assert.match(body, /Something went wrong/);
});

test('a thrown API handler is a JSON 500 with no error text', async () => {
  // Reading any variable from this env throws, which is what a missing or
  // broken binding looks like from inside a handler.
  const broken = new Proxy({}, { get() { throw new Error('secret-internal-detail'); } });
  const original = console.error;
  console.error = () => {};
  try {
    const response = await worker.fetch(new Request('https://kiln.example/api/status'), broken);
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    const body = await response.text();
    assert.deepEqual(JSON.parse(body), { error: 'internal' });
    assert.doesNotMatch(body, /secret-internal-detail/);
  } finally {
    console.error = original;
  }
});

test('the header rewrite keeps separate cookies separate', async () => {
  const response = new Response(null, {
    status: 302,
    headers: [
      ['location', '/app'],
      ['set-cookie', 'kiln_session=a; Path=/'],
      ['set-cookie', 'kiln_oauth=b; Path=/'],
    ],
  });
  const hardened = harden(response, new Request('https://kiln.example/api/auth/google/callback'));
  assert.equal(hardened.status, 302);
  assert.equal(hardened.headers.get('location'), '/app');
  assert.deepEqual(hardened.headers.getSetCookie(), [
    'kiln_session=a; Path=/',
    'kiln_oauth=b; Path=/',
  ]);
});

test('each shipped HTML page has a language, viewport, title and description', () => {
  for (const file of ['public/landing.html', 'public/index.html', 'public/home.html', 'public/memories.html', 'public/settings.html', 'public/404.html']) {
    const page = read(file);
    assert.match(page, /<html[^>]*\blang="en"/, `${file} has no language`);
    assert.match(page, /name="viewport"/, `${file} has no viewport`);
    assert.match(page, /<title>[^<]+<\/title>/, `${file} has no title`);
    assert.match(page, /name="description"/, `${file} has no description`);
  }
});

test('app pages are noindex and the landing page is not', () => {
  for (const file of ['public/index.html', 'public/home.html', 'public/memories.html', 'public/settings.html']) {
    assert.match(read(file), /name="robots"\s+content="noindex"/, `${file} is indexable`);
  }
  assert.doesNotMatch(read('public/landing.html'), /name="robots"/);
});

test('the landing page is shareable', () => {
  const page = read('public/landing.html');
  assert.match(page, /property="og:title"/);
  assert.match(page, /property="og:description"/);
  assert.match(page, /name="twitter:card"/);
});

test('the 404 page offers a way back to both surfaces', () => {
  const page = read('public/404.html');
  assert.match(page, /href="\/"/);
  assert.match(page, /href="\/app"/);
});

test('the deploy configuration does not fall back to the app shell', () => {
  const config = read('wrangler.jsonc');
  assert.doesNotMatch(config, /"not_found_handling"\s*:\s*"single-page-application"/);
  assert.match(config, /"run_worker_first"\s*:\s*true/);
  // The default rewrites /404.html to /404, so a direct request for the error
  // document would redirect even though the Worker no longer gates it.
  assert.match(config, /"html_handling"\s*:\s*"none"/);
});
