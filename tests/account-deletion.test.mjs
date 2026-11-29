import test from 'node:test';
import assert from 'node:assert/strict';

import worker from './test-worker.mjs';

/**
 * The deletion route is the one place a request empties tables, so these tests
 * run it as a real signed-in account: a session minted through the OAuth flow
 * with a mocked Google, and a fake D1 that keeps rows per table.
 */

const ENV = {
  GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  AUTH_SECRET: 'test-auth-secret-0123456789',
};

const originalFetch = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

function setCookies(response) {
  if (typeof response.headers.getSetCookie === 'function') return response.headers.getSetCookie();
  const value = response.headers.get('set-cookie');
  return value ? [value] : [];
}

function cookieFor(response, name) {
  const entry = setCookies(response).find((value) => value.startsWith(`${name}=`));
  return entry ? entry.split(';')[0] : '';
}

async function signedInSession(email = 'ada@example.com', sub = 'google-ada') {
  const start = await worker.fetch(new Request('https://kiln.test/api/auth/google/start'), ENV);
  const location = new URL(start.headers.get('location'));
  const state = location.searchParams.get('state');
  const oauthCookie = cookieFor(start, 'kiln_oauth');

  globalThis.fetch = async (url) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'access-1', token_type: 'Bearer' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (String(url) === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return new Response(JSON.stringify({ sub, email, email_verified: true, name: 'Ada' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  const callback = await worker.fetch(
    new Request(
      `https://kiln.test/api/auth/google/callback?code=code-1&state=${encodeURIComponent(state)}`,
      { headers: { cookie: oauthCookie } },
    ),
    ENV,
  );
  globalThis.fetch = originalFetch;
  return cookieFor(callback, 'kiln_session');
}

/** One table per delete statement, with the Worker's SQL shape. */
function fakeDb(seed = {}) {
  const tables = {
    learned_pairs: [...(seed.pairs || [])],
    learning_opt_in: [...(seed.optIn || [])],
    sites: [...(seed.sites || [])],
    rate_limits: [...(seed.limits || [])],
    session_cutoffs: [...(seed.cutoffs || [])],
  };
  const log = [];

  function runOne(sql, args) {
    const statement = String(sql);
    let removed = 0;
    if (statement.startsWith('DELETE FROM learned_pairs WHERE user_sub')) {
      const sub = args[0];
      for (let index = tables.learned_pairs.length - 1; index >= 0; index -= 1) {
        if (tables.learned_pairs[index].user_sub === sub) {
          tables.learned_pairs.splice(index, 1);
          removed += 1;
        }
      }
    } else if (statement.startsWith('DELETE FROM learning_opt_in WHERE user_sub')) {
      const sub = args[0];
      for (let index = tables.learning_opt_in.length - 1; index >= 0; index -= 1) {
        if (tables.learning_opt_in[index].user_sub === sub) {
          tables.learning_opt_in.splice(index, 1);
          removed += 1;
        }
      }
    } else if (statement.startsWith('DELETE FROM sites WHERE user_sub')) {
      const sub = args[0];
      for (let index = tables.sites.length - 1; index >= 0; index -= 1) {
        if (tables.sites[index].user_sub === sub) {
          tables.sites.splice(index, 1);
          removed += 1;
        }
      }
    } else if (statement.startsWith('DELETE FROM rate_limits WHERE key')) {
      const key = args[0];
      for (let index = tables.rate_limits.length - 1; index >= 0; index -= 1) {
        if (tables.rate_limits[index].key === key) {
          tables.rate_limits.splice(index, 1);
          removed += 1;
        }
      }
    } else if (statement.includes('INSERT INTO session_cutoffs')) {
      const [email, cutoff] = args;
      const existing = tables.session_cutoffs.find((row) => row.email === email);
      if (existing) existing.cutoff = cutoff;
      else tables.session_cutoffs.push({ email, cutoff });
      removed = 1;
    }
    return { meta: { changes: removed } };
  }

  return {
    tables,
    log,
    prepare(sql) {
      const statement = String(sql);
      // sql/args are carried on the statement so batch() can replay it.
      const api = (args) => ({
        sql: statement,
        args,
        bind: (...bound) => api(bound),
        run: async () => {
          log.push(statement);
          return runOne(statement, args);
        },
        all: async () => ({ results: [] }),
        first: async () => {
          // The cutoff read is what makes the deletion revoke, so the fake has
          // to answer it rather than return an empty row.
          if (statement.includes('FROM session_cutoffs')) {
            const row = tables.session_cutoffs.find((entry) => entry.email === args[0]);
            return row ? { cutoff: Number(row.cutoff) } : null;
          }
          return null;
        },
      });
      return api([]);
    },
    async batch(statements) {
      // D1 runs a batch as one transaction; the fake applies it all or nothing.
      const snapshot = structuredClone(tables);
      try {
        return statements.map((statement) => {
          const args = statement.args || [];
          return runOne(statement.sql, args);
        });
      } catch (error) {
        for (const key of Object.keys(tables)) tables[key] = snapshot[key];
        throw error;
      }
    },
  };
}

const deletion = (session, body, extra = {}) =>
  new Request('https://kiln.test/api/account/delete', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(session ? { cookie: session } : {}),
      origin: 'https://kiln.test',
      ...extra,
    },
    body: JSON.stringify(body ?? {}),
  });

const SEED = () => ({
  pairs: [
    { id: 1, user_sub: 'google-ada', prompt: 'a' },
    { id: 2, user_sub: 'google-ada', prompt: 'b' },
    { id: 3, user_sub: 'google-eve', prompt: 'c' },
  ],
  optIn: [
    { user_sub: 'google-ada', enabled: 1 },
    { user_sub: 'google-eve', enabled: 1 },
  ],
  sites: [
    { id: 'ada-site', user_sub: 'google-ada' },
    { id: 'eve-site', user_sub: 'google-eve' },
  ],
  limits: [
    { key: 'share:google-ada', day: '2026-11-28', count: 3 },
    { key: 'share:google-eve', day: '2026-11-28', count: 1 },
    { key: '127.0.0.1', day: '2026-11-28', count: 80 },
  ],
});

test('a signed-out request cannot delete anything', async () => {
  const db = fakeDb(SEED());
  const response = await worker.fetch(deletion('', { confirmEmail: 'ada@example.com' }), {
    ...ENV,
    DB: db,
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'sign_in_required');
  assert.equal(db.tables.learned_pairs.length, 3);
});

test('a cross-origin post is refused', async () => {
  const session = await signedInSession();
  const db = fakeDb(SEED());
  const response = await worker.fetch(
    deletion(session, { confirmEmail: 'ada@example.com' }, { origin: 'https://evil.test' }),
    { ...ENV, DB: db },
  );
  assert.equal(response.status, 403);
  assert.equal(db.tables.learned_pairs.length, 3);
});

test('the account email has to be typed back', async () => {
  const session = await signedInSession();
  const db = fakeDb(SEED());
  for (const confirmEmail of [undefined, '', 'eve@example.com']) {
    const response = await worker.fetch(deletion(session, { confirmEmail }), { ...ENV, DB: db });
    assert.equal(response.status, 400, String(confirmEmail));
    assert.equal((await response.json()).error, 'confirmation_mismatch');
  }
  assert.equal(db.tables.learned_pairs.length, 3, 'nothing was deleted');
});

test('deletion removes only that account’s rows and keeps a cutoff', async () => {
  const session = await signedInSession('ada@example.com', 'google-ada');
  const db = fakeDb(SEED());
  const response = await worker.fetch(deletion(session, { confirmEmail: 'Ada@Example.com ' }), {
    ...ENV,
    DB: db,
  });

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.deleted, { pairs: 2, optIn: 1, sites: 1, shareLimits: 1 });
  assert.equal(body.storage, true);

  assert.deepEqual(
    db.tables.learned_pairs.map((row) => row.user_sub),
    ['google-eve'],
    'the other account keeps its pairs',
  );
  assert.deepEqual(
    db.tables.sites.map((row) => row.id),
    ['eve-site'],
  );
  assert.deepEqual(
    db.tables.learning_opt_in.map((row) => row.user_sub),
    ['google-eve'],
  );
  assert.deepEqual(
    db.tables.rate_limits.map((row) => row.key),
    ['share:google-eve', '127.0.0.1'],
    'the account’s share counter goes, network counters stay',
  );

  assert.equal(db.tables.session_cutoffs.length, 1);
  assert.equal(db.tables.session_cutoffs[0].email, 'ada@example.com');
  assert.ok(db.tables.session_cutoffs[0].cutoff > 0);

  const cookies = setCookies(response).join('\n');
  assert.match(cookies, /kiln_session=;/);
  assert.match(cookies, /Max-Age=0/);
});

test('the deleted account’s session stops authenticating afterwards', async () => {
  const session = await signedInSession('ada@example.com', 'google-ada');
  const db = fakeDb(SEED());

  const before = await worker.fetch(
    new Request('https://kiln.test/api/auth/me', { headers: { cookie: session } }),
    { ...ENV, DB: db },
  );
  assert.equal((await before.json()).user.email, 'ada@example.com');

  await worker.fetch(deletion(session, { confirmEmail: 'ada@example.com' }), { ...ENV, DB: db });

  // The cookie the browser still holds by itself is now dead: the cutoff is
  // what ends a stateless session that was copied before the deletion.
  const after = await worker.fetch(
    new Request('https://kiln.test/api/auth/me', { headers: { cookie: session } }),
    { ...ENV, DB: db },
  );
  assert.equal((await after.json()).user, null);
});

test('without a database the session is still ended', async () => {
  const session = await signedInSession();
  const response = await worker.fetch(deletion(session, { confirmEmail: 'ada@example.com' }), ENV);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.storage, false);
  assert.deepEqual(body.deleted, { pairs: 0, optIn: 0, sites: 0, shareLimits: 0 });
  assert.match(setCookies(response).join('\n'), /Max-Age=0/);
});

test('a failed delete keeps the session and the rows', async () => {
  const session = await signedInSession();
  const db = fakeDb(SEED());
  db.batch = async () => {
    throw new Error('d1 unavailable');
  };
  const response = await worker.fetch(deletion(session, { confirmEmail: 'ada@example.com' }), {
    ...ENV,
    DB: db,
  });
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, 'delete_failed');
  assert.equal(db.tables.learned_pairs.length, 3);
  assert.equal(setCookies(response).length, 0, 'the session cookie is not cleared');
});
