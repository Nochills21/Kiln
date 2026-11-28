import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import worker from './test-worker.mjs';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const read = (name) => fs.readFile(path.join(PUBLIC_DIR, name), 'utf8');

const assetEnv = () => ({
  ASSETS: {
    fetch: async (request) => new Response(`asset:${new URL(request.url).pathname}`, { status: 200 }),
  },
});

test('signed-out visitors can read the legal pages', async () => {
  for (const [route, asset] of [
    ['/privacy', '/privacy.html'],
    ['/privacy.html', '/privacy.html'],
    ['/terms', '/terms.html'],
    ['/terms.html', '/terms.html'],
  ]) {
    const response = await worker.fetch(new Request(`https://kiln.test${route}`), assetEnv());
    assert.equal(response.status, 200, route);
    assert.equal(await response.text(), `asset:${asset}`, route);
  }
});

test('the privacy page says what is stored and where', async () => {
  const html = await read('privacy.html');

  assert.match(html, /Continue with Google/);
  assert.match(html, /kiln_session/, 'session cookie');
  assert.match(html, /session_cutoffs/, 'sign-out record');
  assert.match(html, /localStorage/, 'device storage');
  assert.match(html, /learned_pairs/, 'shared learning table');
  assert.match(html, /learning_opt_in/, 'shared learning opt-in table');
  assert.match(html, /<code>sites<\/code>/, 'published pages table');
  assert.match(html, /<code>rate_limits<\/code>/, 'request-limit counters');
  assert.match(html, /search provider/i, 'page fetching');
  assert.match(html, /Brave Search/, 'the web search processor is named');
  assert.match(html, /CyReSearch/, 'the scholarly index processor is named');
  assert.match(html, /Without a provider/, 'a deployment may have none');

  // Legally this has to stay true of the implementation, so the page must not
  // claim tracking it does not do, or omit the third parties it does use.
  assert.match(html, /no advertising or analytics cookies/i);
  assert.match(html, /Google<\/strong>/, 'Google processor');
  assert.match(html, /Cloudflare<\/strong>/, 'Cloudflare processor');
});

test('the terms cover content, shared learning and acceptable use', async () => {
  const html = await read('terms.html');

  assert.match(html, /What Kiln is/);
  assert.match(html, /Acceptable use/);
  assert.match(html, /shared learning/i);
  assert.match(html, /rate-limited per connection and account/);
  assert.match(html, /href="\/privacy"/);
});

test('the landing footer and the studio both link to the legal pages', async () => {
  for (const page of ['landing.html', 'index.html']) {
    const html = await read(page);
    assert.match(html, /href="\/privacy"/, `${page}: privacy link`);
    assert.match(html, /href="\/terms"/, `${page}: terms link`);
  }
});
