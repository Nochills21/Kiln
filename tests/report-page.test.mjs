import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import worker from './test-worker.mjs';
import { CONTACT, normalizePageUrl, reportMailto } from '../public/report.js';

const PUBLIC_DIR = path.join(import.meta.dirname, '..', 'public');
const read = (name) => fs.readFile(path.join(PUBLIC_DIR, name), 'utf8');

test('the published address is a real mailbox', () => {
  assert.equal(CONTACT, 'zaidthaersaadeh@gmail.com');
  assert.match(CONTACT, /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i);
});

test('a pasted link is normalised, and a non-web scheme is refused', () => {
  assert.equal(normalizePageUrl('https://kiln.test/s/abc123'), 'https://kiln.test/s/abc123');
  assert.equal(
    normalizePageUrl('kiln.zaidthaersaadeh.workers.dev/s/abc123'),
    'https://kiln.zaidthaersaadeh.workers.dev/s/abc123',
  );
  assert.equal(normalizePageUrl('javascript:alert(1)'), '');
  assert.equal(normalizePageUrl('mailto:someone@example.com'), '');
  assert.equal(normalizePageUrl(''), '');
});

test('the report draft carries the page link in the subject', () => {
  const href = reportMailto({
    url: 'https://kiln.test/s/abc123',
    reason: 'Private information about a person',
    details: 'It shows a home address.',
  });
  assert.match(href, /^mailto:zaidthaersaadeh@gmail\.com\?subject=/);
  const params = new URLSearchParams(href.slice(href.indexOf('?') + 1));
  assert.equal(params.get('subject'), 'Kiln report: https://kiln.test/s/abc123');
  const body = params.get('body');
  assert.match(body, /Private information about a person/);
  assert.match(body, /It shows a home address\./);
  assert.match(body, /https:\/\/kiln\.test\/s\/abc123/);
});

test('a report without a link still opens a usable draft', () => {
  const href = reportMailto({ reason: 'Something else' });
  const params = new URLSearchParams(href.slice(href.indexOf('?') + 1));
  assert.equal(params.get('subject'), 'Kiln report');
  assert.match(params.get('body'), /paste the link/);
});

test('the report page is public and says what it does', async () => {
  const body = await read('report.html');
  const assets = {
    async fetch(request) {
      return new URL(request.url).pathname === '/report.html'
        ? new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } })
        : new Response('not found', { status: 404 });
    },
  };
  for (const pathname of ['/report', '/report.html']) {
    const response = await worker.fetch(new Request(`https://kiln.test${pathname}`), { ASSETS: assets });
    assert.equal(response.status, 200, pathname);
    assert.match(response.headers.get('content-type') || '', /text\/html/);
    const html = await response.text();
    assert.match(html, /data-report-form/);
    assert.match(html, /zaidthaersaadeh@gmail\.com/);
    assert.match(html, /href="\/terms"/);
    assert.match(html, /does not send anything and stores nothing/);
  }
});

test('the legal pages point at the address and the report path', async () => {
  for (const page of ['privacy.html', 'terms.html']) {
    const html = await read(page);
    assert.match(html, /mailto:zaidthaersaadeh@gmail\.com/, `${page} mailto`);
    assert.match(html, /href="\/report"/, `${page} report link`);
    assert.doesNotMatch(html, /contact the operator of this deployment/, `${page} placeholder removed`);
  }
  const privacy = await read('privacy.html');
  assert.match(privacy, /Changes, access and deletion/);
  assert.match(privacy, /<strong>Delete account<\/strong> in <a href="\/settings">/);
  assert.match(privacy, /session_cutoffs<\/code> row holding your\s+email address/);
  const terms = await read('terms.html');
  assert.match(terms, /<h2>Reporting content<\/h2>/);
  assert.match(terms, /delete your account from <a href="\/settings">/);
});
