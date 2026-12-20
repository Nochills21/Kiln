import test from 'node:test';
import assert from 'node:assert/strict';

import worker from './test-worker.mjs';

/**
 * Sign-out has to end the session, not just ask the browser to forget it. A
 * stateless cookie that still verifies afterwards is a session that leaks past
 * sign-out: anyone who copied it keeps the account.
 */

/** The only table sign-out touches: the per-account cutoff. */
function fakeDb() {
  const cutoffs = new Map();
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            first: async () => {
              if (/SELECT cutoff FROM session_cutoffs/.test(sql)) {
                return cutoffs.has(args[0]) ? { cutoff: cutoffs.get(args[0]) } : null;
              }
              throw new Error(`unexpected query: ${sql}`);
            },
            run: async () => {
              if (/INSERT INTO session_cutoffs/.test(sql)) {
                cutoffs.set(args[0], args[1]);
                return { meta: { changes: 1 } };
              }
              throw new Error(`unexpected query: ${sql}`);
            },
          };
        },
      };
    },
  };
}

const ENV = {
  GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  AUTH_SECRET: 'test-auth-secret-0123456789',
  KILN_OWNER_EMAILS: 'ada@example.com',
  DB: fakeDb(),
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

/** Completes the OAuth callback against stubbed Google endpoints. */
async function signedInSession(email = 'ada@example.com') {
  const start = await worker.fetch(new Request('https://kiln.test/api/auth/google/start'), ENV);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const oauthCookie = cookieFor(start, 'kiln_oauth');

  globalThis.fetch = async (url) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'access-1', token_type: 'Bearer' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (String(url) === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return new Response(
        JSON.stringify({ sub: 'google-123', email, email_verified: true, name: 'Ada' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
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
  return { cookie: cookieFor(callback, 'kiln_session'), callback };
}

const get = (path, cookie) =>
  worker.fetch(new Request(`https://kiln.test${path}`, { headers: cookie ? { cookie } : {} }), ENV);

test('a session opens the owner routes, and sign-out closes them for the same cookie', async () => {
  const { cookie } = await signedInSession('ada@example.com');
  assert.match(cookie, /^kiln_session=/, 'the callback issues a session');

  const me = await get('/api/auth/me', cookie);
  const identity = await me.json();
  assert.equal(identity.user?.email, 'ada@example.com');
  assert.equal(identity.owner, true);

  // Legacy retrieval and memory-corpus routes were removed in v0.0.1.
  for (const path of ['/api/knowledge', '/api/memories']) {
    assert.equal((await get(path, cookie)).status, 404, `${path} must be gone`);
  }

  const logout = await worker.fetch(
    new Request('https://kiln.test/api/auth/logout', {
      method: 'POST',
      headers: { cookie, origin: 'https://kiln.test' },
    }),
    ENV,
  );
  assert.equal(logout.status, 200);
  const clearing = setCookies(logout).find((value) => value.startsWith('kiln_session='));
  assert.match(clearing || '', /Max-Age=0/, 'the browser is told to drop the cookie');

  // The browser drops the cookie, but the cookie itself must be dead too.
  const replay = await (await get('/api/auth/me', cookie)).json();
  assert.equal(replay.user, null, 'a session replayed after sign-out must not authenticate');

  for (const path of ['/api/knowledge', '/api/memories']) {
    assert.equal((await get(path, cookie)).status, 404, `${path} stays gone after sign-out`);
  }
});

test('sign-out does not end a session issued after it', async () => {
  const first = await signedInSession('ada@example.com');
  await worker.fetch(
    new Request('https://kiln.test/api/auth/logout', {
      method: 'POST',
      headers: { cookie: first.cookie, origin: 'https://kiln.test' },
    }),
    ENV,
  );

  // A fresh sign-in after the sign-out has to work; a cutoff must not be a ban.
  const second = await signedInSession('ada@example.com');
  const me = await (await get('/api/auth/me', second.cookie)).json();
  assert.equal(me.user?.email, 'ada@example.com');
  assert.equal(me.owner, true);
});
