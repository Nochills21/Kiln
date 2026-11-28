import assert from 'node:assert/strict';
import test from 'node:test';

import worker from '../worker/index.js';
import {
  MAX_SITE_BYTES,
  SITE_CSP,
  isSiteId,
  listSites,
  newSiteId,
  prepareSite,
  publishSite,
  readSite,
  unpublishSite,
} from '../worker/sites.js';

/**
 * A published site is one HTML document, owned by an account and served at
 * /s/<id>. These tests pin the contract the studio relies on: ownership is the
 * signed-in account, an id another account does not own is not its to touch,
 * and the served document can never run as Kiln.
 */

const PAGE = '<!doctype html><title>A page</title><h1>Hello</h1>';

/** The four statements the store issues, over an in-memory row list. */
function fakeDb(seed = []) {
  const rows = seed.map((row) => ({ ...row }));

  const select = (sql, args, mode) => {
    if (/^SELECT id, title, bytes, created_at, updated_at FROM sites WHERE user_sub = \?/.test(sql)) {
      const owned = rows
        .filter((row) => row.user_sub === args[0])
        .sort((a, b) => b.updated_at - a.updated_at)
        .slice(0, args[1])
        .map(({ id, title, bytes, created_at, updated_at }) => ({ id, title, bytes, created_at, updated_at }));
      return mode === 'all' ? { results: owned } : owned[0] || null;
    }
    if (/^SELECT id, title, html FROM sites WHERE id = \?/.test(sql)) {
      return rows.find((row) => row.id === args[0]) || null;
    }
    if (/^SELECT id FROM sites WHERE id = \?/.test(sql)) {
      return rows.find((row) => row.id === args[0]) || null;
    }
    if (/^SELECT COUNT\(\*\) AS count FROM sites WHERE user_sub = \?/.test(sql)) {
      return { count: rows.filter((row) => row.user_sub === args[0]).length };
    }
    throw new Error(`unexpected query: ${sql}`);
  };

  return {
    rows,
    prepare(sql) {
      const run = (args, mode) => {
        if (/^INSERT INTO sites/.test(sql)) {
          const [id, user_sub, title, html, bytes, created_at, updated_at] = args;
          rows.push({ id, user_sub, title, html, bytes, created_at, updated_at });
          return { meta: { changes: 1 } };
        }
        if (/^UPDATE sites SET/.test(sql)) {
          const [title, html, bytes, updated_at, id, user_sub] = args;
          const row = rows.find((entry) => entry.id === id && entry.user_sub === user_sub);
          if (!row) return { meta: { changes: 0 } };
          Object.assign(row, { title, html, bytes, updated_at });
          return { meta: { changes: 1 } };
        }
        if (/^DELETE FROM sites WHERE id = \?/.test(sql)) {
          const index = rows.findIndex((entry) => entry.id === args[0] && entry.user_sub === args[1]);
          if (index < 0) return { meta: { changes: 0 } };
          rows.splice(index, 1);
          return { meta: { changes: 1 } };
        }
        return select(sql, args, mode);
      };
      return {
        bind(...args) {
          return {
            first: async () => run(args, 'first'),
            all: async () => run(args, 'all'),
            run: async () => run(args, 'run'),
          };
        },
      };
    },
  };
}

const seeded = (overrides = {}) => ({
  id: 'abcdefghij',
  user_sub: 'user-1',
  title: 'A page',
  html: PAGE,
  bytes: PAGE.length,
  created_at: 1,
  updated_at: 1,
  ...overrides,
});

test('a site needs real HTML and a bounded size', () => {
  assert.equal(prepareSite({ html: '' }).error, 'html_required');
  assert.equal(prepareSite({ html: '   ' }).error, 'html_required');
  assert.equal(prepareSite({ html: 'just text' }).error, 'html_required');
  assert.equal(prepareSite({ html: `<p>${'x'.repeat(MAX_SITE_BYTES)}</p>` }).error, 'site_too_large');
  assert.equal(prepareSite({}).error, 'html_required');

  const { site } = prepareSite({ html: PAGE, title: '  Checkout   tune-up  ' });
  assert.equal(site.title, 'Checkout tune-up');
  assert.equal(site.bytes, Buffer.byteLength(PAGE));
});

test('the title falls back to the template and is capped', () => {
  assert.equal(prepareSite({ html: PAGE, fallbackTitle: 'data app' }).site.title, 'data app');
  assert.equal(prepareSite({ html: PAGE }).site.title, 'Untitled site');
  assert.equal(prepareSite({ html: PAGE, title: 'x'.repeat(200) }).site.title.length, 80);
});

test('ids are short, unambiguous and URL-safe', () => {
  const id = newSiteId();
  assert.match(id, /^[a-z0-9]{10}$/);
  assert.doesNotMatch(id, /[ilo01]/);
  assert.ok(isSiteId(id));
  assert.equal(isSiteId('ABCDEFGHIJ'), false);
  assert.equal(isSiteId('short'), false);
  assert.equal(isSiteId('../etc/passwd'), false);
});

test('publishing, listing and unpublishing belong to one account', async () => {
  const db = fakeDb();
  const published = await publishSite(db, 'user-1', { html: PAGE, title: 'Landing' });
  assert.equal(published.error, undefined);
  const id = published.site.id;
  assert.ok(isSiteId(id));

  assert.deepEqual(
    (await listSites(db, 'user-1')).map((site) => site.id),
    [id],
  );
  assert.deepEqual(await listSites(db, 'user-2'), [], 'another account sees nothing');
  assert.equal((await readSite(db, id)).html, PAGE);

  assert.equal((await unpublishSite(db, 'user-2', id)).error, 'not_found');
  assert.equal(db.rows.length, 1, 'a stranger cannot remove it');
  assert.deepEqual(await unpublishSite(db, 'user-1', id), { ok: true });
  assert.equal(db.rows.length, 0);
  assert.equal(await readSite(db, id), null);
});

test('publishing over an existing site edits it in place', async () => {
  const db = fakeDb([seeded()]);
  const result = await publishSite(db, 'user-1', { id: 'abcdefghij', html: '<p>v2</p>', title: 'v2', now: 99 });
  assert.equal(result.site.id, 'abcdefghij');
  assert.equal(db.rows.length, 1);
  assert.equal(db.rows[0].html, '<p>v2</p>');
  assert.equal(db.rows[0].updated_at, 99);

  assert.equal((await publishSite(db, 'user-2', { id: 'abcdefghij', html: PAGE })).error, 'not_found');
  assert.equal((await publishSite(db, 'user-1', { id: 'nope', html: PAGE })).error, 'bad_id');
});

test('a full account is refused before it can grow the database', async () => {
  const db = fakeDb(Array.from({ length: 50 }, (_, index) => seeded({ id: `abcdefghi${index % 10}` })));
  assert.equal((await publishSite(db, 'user-1', { html: PAGE })).error, 'too_many_sites');
});

test('the published document is served in an opaque origin, never as Kiln', async () => {
  const { siteDocument } = await import('../worker/sites.js');
  const response = siteDocument({ html: PAGE });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);

  const csp = response.headers.get('content-security-policy');
  assert.equal(csp, SITE_CSP);
  assert.match(csp, /^sandbox /);
  assert.doesNotMatch(csp, /allow-same-origin/, 'same-origin access would let a build read Kiln cookies');
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(await response.text(), PAGE);

  const head = siteDocument({ html: PAGE }, 'HEAD');
  assert.equal(await head.text(), '');
});

/* ── Through the Worker ─────────────────────────────────── */

const env = (db) => ({ DB: db });

test('the site API needs an account and a same-origin request', async () => {
  const db = fakeDb();
  const list = await worker.fetch(new Request('https://kiln.example/api/sites'), env(db));
  assert.equal(list.status, 401);
  assert.equal((await list.json()).error, 'sign_in_required');

  // Signed out cannot publish either, and a foreign origin is refused before
  // the handler runs at all.
  const crossOrigin = await worker.fetch(
    new Request('https://kiln.example/api/sites', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ html: PAGE }),
    }),
    env(db),
  );
  assert.equal(crossOrigin.status, 403);
  assert.equal(db.rows.length, 0);
});

test('loopback can publish, open and unpublish its own site', async () => {
  const db = fakeDb();
  const origin = 'http://localhost:8787';

  const published = await worker.fetch(
    new Request(`${origin}/api/sites`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ html: PAGE, pageTemplate: 'landing page' }),
    }),
    env(db),
  );
  assert.equal(published.status, 201);
  const body = await published.json();
  assert.equal(body.site.title, 'landing page');
  assert.equal(body.url, `${origin}/s/${body.site.id}`);

  const page = await worker.fetch(new Request(body.url), env(db));
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /^sandbox /);
  assert.equal(await page.text(), PAGE);

  const listed = await worker.fetch(new Request(`${origin}/api/sites`), env(db));
  assert.deepEqual(
    (await listed.json()).sites.map((site) => site.id),
    [body.site.id],
  );

  assert.equal((await worker.fetch(new Request(body.url, { method: 'POST' }), env(db))).status, 405);

  const removed = await worker.fetch(new Request(`${origin}/api/sites/${body.site.id}`, { method: 'DELETE' }), env(db));
  assert.equal(removed.status, 200);
  const gone = await worker.fetch(new Request(body.url), env(db));
  assert.equal(gone.status, 404);
});

test('a bad id is a miss, not a database query', async () => {
  const db = fakeDb();
  for (const path of ['/s/ABCDEFGHIJ', '/s/../schema', '/s/abcdefghij']) {
    const response = await worker.fetch(new Request(`http://localhost:8787${path}`), env(db));
    assert.equal(response.status, 404, path);
  }
  assert.equal(db.rows.length, 0);
});

test('publishing without a database says what is missing', async () => {
  const response = await worker.fetch(
    new Request('http://localhost:8787/api/sites', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ html: PAGE }),
    }),
    {},
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'sites_unavailable');
});
