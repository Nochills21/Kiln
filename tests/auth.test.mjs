import test from 'node:test';
import assert from 'node:assert/strict';

import worker from './test-worker.mjs';
import {
  accessUser,
  isLocalRequest,
  isOwner,
  isSessionRevoked,
  localUser,
  ownerEmails,
  revokedAccounts,
} from '../worker/auth.js';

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

async function startFlow(env = ENV) {
  const response = await worker.fetch(
    new Request('https://kiln.test/api/auth/google/start'),
    env,
  );
  const location = new URL(response.headers.get('location'));
  return {
    response,
    state: location.searchParams.get('state'),
    oauthCookie: cookieFor(response, 'kiln_oauth'),
  };
}

/** Completes the OAuth callback and returns a signed session cookie. */
async function signedInSession(email = 'ada@example.com') {
  const { state, oauthCookie } = await startFlow();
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
  return cookieFor(callback, 'kiln_session');
}

test('an unconfigured deployment explains what is missing without leaking values', async () => {
  const me = await worker.fetch(new Request('https://kiln.test/api/auth/me'), {});
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), {
    configured: false,
    missing: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'AUTH_SECRET'],
    user: null,
    owner: false,
    ownerConfigured: false,
    claimConfigured: false,
  });

  const start = await worker.fetch(
    new Request('https://kiln.test/api/auth/google/start'),
    {},
  );
  assert.equal(start.status, 503);
  const body = await start.json();
  assert.equal(body.error, 'auth_not_configured');
  assert.deepEqual(body.missing, ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'AUTH_SECRET']);
  assert.doesNotMatch(JSON.stringify(body), /test-client-secret|test-auth-secret/);
});

test('a direct loopback request opens a local owner without sign-in', async () => {
  const local = await worker.fetch(new Request('http://127.0.0.1:8787/api/auth/me'), {});
  assert.equal(local.status, 200);
  assert.deepEqual(await local.json(), {
    configured: false,
    missing: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'AUTH_SECRET'],
    user: {
      sub: 'local',
      email: 'local@localhost',
      name: 'Local',
      picture: '',
      local: true,
    },
    owner: true,
    ownerConfigured: false,
    claimConfigured: false,
  });

  const localHost = await worker.fetch(new Request('http://localhost:8788/api/auth/me'), {});
  assert.equal((await localHost.json()).user?.local, true);

  for (const host of ['https://kiln.test', 'http://192.168.1.4:8787', 'http://[::2]:8787']) {
    const remote = await worker.fetch(new Request(`${host}/api/auth/me`), {});
    const body = await remote.json();
    assert.equal(body.user, null, host);
    assert.equal(body.owner, false, host);
  }
});

test('a forwarded or edge request cannot borrow local mode', async () => {
  for (const header of [
    'cf-ray',
    'cf-visitor',
    'forwarded',
    'x-forwarded-for',
    'x-forwarded-host',
  ]) {
    const request = new Request('http://127.0.0.1:8787/api/auth/me', {
      headers: { [header]: 'x' },
    });
    assert.equal(isLocalRequest(request), false, header);
    assert.equal(localUser(request), null, header);
    assert.equal(await accessUser(request, {}), null, header);

    const body = await (await worker.fetch(request, {})).json();
    assert.equal(body.user, null, header);
    assert.equal(body.owner, false, header);
  }

  const spoofed = new Request('https://kiln.test/api/auth/me', {
    headers: { host: 'localhost' },
  });
  assert.equal(isLocalRequest(spoofed), false, 'the URL host wins over the Host header');
});

test('sign-in redirects to Google with state, PKCE and the exact callback', async () => {
  const { response, state, oauthCookie } = await startFlow();
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('cache-control'), 'no-store');

  const location = new URL(response.headers.get('location'));
  assert.equal(location.origin, 'https://accounts.google.com');
  assert.equal(location.pathname, '/o/oauth2/v2/auth');
  assert.equal(location.searchParams.get('client_id'), ENV.GOOGLE_CLIENT_ID);
  assert.equal(
    location.searchParams.get('redirect_uri'),
    'https://kiln.test/api/auth/google/callback',
  );
  assert.equal(location.searchParams.get('response_type'), 'code');
  assert.equal(location.searchParams.get('scope'), 'openid email profile');
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(location.searchParams.get('prompt'), 'select_account');
  assert.match(state, /^[A-Za-z0-9_-]{32}$/);
  assert.match(location.searchParams.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/);
  assert.match(oauthCookie, /^kiln_oauth=/);
  assert.match(setCookies(response).join(' '), /HttpOnly/);
  assert.match(setCookies(response).join(' '), /SameSite=Lax/);
});

test('a valid callback exchanges the code and creates a signed session', async () => {
  const { state, oauthCookie } = await startFlow();
  let tokenBody = null;

  globalThis.fetch = async (url, init) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      tokenBody = new URLSearchParams(String(init.body));
      return new Response(JSON.stringify({ access_token: 'access-1', token_type: 'Bearer' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (String(url) === 'https://openidconnect.googleapis.com/v1/userinfo') {
      assert.equal(init.headers.authorization, 'Bearer access-1');
      return new Response(
        JSON.stringify({
          sub: 'google-123',
          email: 'ada@example.com',
          email_verified: true,
          name: 'Ada Lovelace',
          picture: 'https://lh3.googleusercontent.com/a/ada',
        }),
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

  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('location'), '/app');
  assert.equal(tokenBody.get('grant_type'), 'authorization_code');
  assert.equal(tokenBody.get('code'), 'code-1');
  assert.equal(tokenBody.get('client_id'), ENV.GOOGLE_CLIENT_ID);
  assert.equal(tokenBody.get('client_secret'), ENV.GOOGLE_CLIENT_SECRET);
  assert.equal(
    tokenBody.get('redirect_uri'),
    'https://kiln.test/api/auth/google/callback',
  );
  assert.ok(tokenBody.get('code_verifier'), 'the PKCE verifier must be sent');

  const sessionCookie = cookieFor(callback, 'kiln_session');
  assert.match(sessionCookie, /^kiln_session=/);
  assert.match(setCookies(callback).join('\n'), /kiln_oauth=;.*Max-Age=0/);

  const me = await worker.fetch(
    new Request('https://kiln.test/api/auth/me', { headers: { cookie: sessionCookie } }),
    ENV,
  );
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), {
    configured: true,
    missing: [],
    owner: false,
    ownerConfigured: false,
    claimConfigured: false,
    user: {
      sub: 'google-123',
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      picture: 'https://lh3.googleusercontent.com/a/ada',
    },
  });
});

test('a tampered session is rejected', async () => {
  const { state, oauthCookie } = await startFlow();
  globalThis.fetch = async (url) => {
    if (String(url).includes('token')) {
      return new Response(JSON.stringify({ access_token: 'access-1' }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        sub: 'google-123',
        email: 'ada@example.com',
        email_verified: true,
        name: 'Ada',
      }),
      { status: 200 },
    );
  };

  const callback = await worker.fetch(
    new Request(`https://kiln.test/api/auth/google/callback?code=code-1&state=${state}`, {
      headers: { cookie: oauthCookie },
    }),
    ENV,
  );
  const sessionCookie = cookieFor(callback, 'kiln_session');
  const [name, value] = sessionCookie.split('=');
  const [payload, signature] = value.split('.');
  const tampered = `${name}=${payload}.${(signature[0] === 'A' ? 'B' : 'A') + signature.slice(1)}`;

  const me = await worker.fetch(
    new Request('https://kiln.test/api/auth/me', { headers: { cookie: tampered } }),
    ENV,
  );
  assert.equal((await me.json()).user, null);
});

test('a mismatched state is refused before any token exchange', async () => {
  const { oauthCookie } = await startFlow();
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('state failure must not reach Google');
  };

  const callback = await worker.fetch(
    new Request('https://kiln.test/api/auth/google/callback?code=code-1&state=wrong', {
      headers: { cookie: oauthCookie },
    }),
    ENV,
  );
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('location'), '/app?auth_error=state');
  assert.equal(called, 0);
});

test('a denied consent returns to the app without exchanging a code', async () => {
  const { state, oauthCookie } = await startFlow();
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('denied consent must not reach Google');
  };

  const callback = await worker.fetch(
    new Request(
      `https://kiln.test/api/auth/google/callback?error=access_denied&state=${state}`,
      { headers: { cookie: oauthCookie } },
    ),
    ENV,
  );
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('location'), '/app?auth_error=denied');
  assert.equal(called, 0);
});

test('logout clears the session and refuses a foreign origin', async () => {
  const logout = await worker.fetch(
    new Request('https://kiln.test/api/auth/logout', {
      method: 'POST',
      headers: { origin: 'https://kiln.test' },
    }),
    ENV,
  );
  assert.equal(logout.status, 200);
  assert.deepEqual(await logout.json(), { ok: true });
  assert.match(setCookies(logout).join(' '), /kiln_session=;.*Max-Age=0/);

  const foreign = await worker.fetch(
    new Request('https://kiln.test/api/auth/logout', {
      method: 'POST',
      headers: { origin: 'https://evil.test' },
    }),
    ENV,
  );
  assert.equal(foreign.status, 403);
});

test('the owner allowlist tolerates spaces, case and blanks', () => {
  assert.deepEqual(
    ownerEmails({ KILN_OWNER_EMAILS: ' Ada@Example.com , , eve@example.com ' }),
    ['ada@example.com', 'eve@example.com'],
  );
  assert.deepEqual(ownerEmails({}), []);
  assert.deepEqual(ownerEmails({ KILN_OWNER_EMAILS: '   ' }), []);
});

test('the owner is an allowlisted email, or a signed-in local door that is opt-in', () => {
  const remote = new Request('https://kiln.test/api/auth/me');
  const local = { KILN_LOCAL_OWNER: '1' };
  const localUser = { sub: 'google-local', email: 'local@example.com' };

  assert.equal(
    isOwner(remote, { email: 'Ada@Example.com' }, { KILN_OWNER_EMAILS: 'ada@example.com' }),
    true,
  );
  assert.equal(
    isOwner(remote, { email: 'eve@example.com' }, { KILN_OWNER_EMAILS: 'ada@example.com' }),
    false,
  );
  assert.equal(isOwner(remote, null, { KILN_OWNER_EMAILS: 'ada@example.com' }), false);
  assert.equal(isOwner(remote, null, {}), false);

  // The machine door needs an explicit opt-in and a signed-in account.
  for (const host of ['http://127.0.0.1:8787', 'http://localhost:8788', 'http://[::1]:8790']) {
    assert.equal(isOwner(new Request(`${host}/api/knowledge`), localUser, local), true, host);
    assert.equal(
      isOwner(new Request(`${host}/api/knowledge`), null, local),
      false,
      `${host} without sign-in`,
    );
    assert.equal(
      isOwner(new Request(`${host}/api/knowledge`), localUser, {}),
      false,
      `${host} without KILN_LOCAL_OWNER`,
    );
    const guest = { sub: 'local', email: 'local@localhost', local: true };
    assert.equal(isOwner(new Request(`${host}/api/knowledge`), guest, {}), true, host);
    assert.equal(
      isOwner(
        new Request(`${host}/api/knowledge`, { headers: { 'x-forwarded-for': '10.0.0.2' } }),
        guest,
        {},
      ),
      false,
      `${host} forwarded`,
    );
  }

  // A tunnel forwarding Host: localhost still carries edge headers.
  for (const header of ['cf-ray', 'cf-visitor']) {
    assert.equal(
      isOwner(
        new Request('http://127.0.0.1:8787/api/knowledge', { headers: { [header]: 'x' } }),
        localUser,
        local,
      ),
      false,
      header,
    );
  }

  // A spoofed Host header never beats the request URL.
  assert.equal(
    isOwner(
      new Request('https://kiln.test/api/knowledge', { headers: { host: 'localhost' } }),
      localUser,
      local,
    ),
    false,
  );
});

test('KILN_LOCAL_OWNER accepts common truthy spellings only', () => {
  const user = { sub: 'google-local', email: 'local@example.com' };
  const at = (flag) =>
    isOwner(new Request('http://localhost:8788/api/status'), user, { KILN_LOCAL_OWNER: flag });
  for (const on of ['1', 'true', 'TRUE', 'on', 'yes']) assert.equal(at(on), true, on);
  for (const off of ['', '0', 'false', 'off', 'no', 'enabled']) assert.equal(at(off), false, off);
});

const CLAIM = 'operator-claim-token-123456';

const claimRequest = (body, headers = {}) =>
  new Request('https://kiln.test/api/auth/claim', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

test('a claim needs a session, the right token and configured auth', async () => {
  const env = { ...ENV, KILN_OWNER_CLAIM: CLAIM };
  assert.equal((await worker.fetch(claimRequest({ token: CLAIM }), env)).status, 401);

  const session = await signedInSession();
  const wrong = await worker.fetch(
    claimRequest({ token: 'wrong-token-000000' }, { cookie: session }),
    env,
  );
  assert.equal(wrong.status, 403);

  const foreign = await worker.fetch(
    claimRequest({ token: CLAIM }, { cookie: session, origin: 'https://evil.test' }),
    env,
  );
  assert.equal(foreign.status, 403);

  const noClaim = await worker.fetch(claimRequest({ token: CLAIM }, { cookie: session }), ENV);
  assert.equal(noClaim.status, 503);
});

test('a valid claim makes its account the owner and opens owner routes', async () => {
  const env = { ...ENV, KILN_OWNER_CLAIM: CLAIM };
  const session = await signedInSession();

  const claim = await worker.fetch(claimRequest({ token: CLAIM }, { cookie: session }), env);
  assert.equal(claim.status, 200);
  const ownerCookie = cookieFor(claim, 'kiln_owner');
  assert.match(ownerCookie, /^kiln_owner=/);

  const cookie = `${session}; ${ownerCookie}`;
  const me = await (
    await worker.fetch(new Request('https://kiln.test/api/auth/me', { headers: { cookie } }), env)
  ).json();
  assert.equal(me.owner, true);
  assert.equal(me.ownerConfigured, false);
  assert.equal(me.claimConfigured, true);

  // Owner routes pass the owner gate; without a D1 binding they answer 503
  // shared_learning_unavailable, never 403.
  const owned = await worker.fetch(
    new Request('https://kiln.test/api/learning/pending', { headers: { cookie } }),
    env,
  );
  assert.equal(owned.status, 503);
  assert.equal((await owned.json()).error, 'shared_learning_unavailable');

  const member = await worker.fetch(
    new Request('https://kiln.test/api/learning/pending', { headers: { cookie: session } }),
    env,
  );
  assert.equal(member.status, 403, 'a session without the claim is not the owner');
});

test('the revocation list parses emails and cutoffs', () => {
  const map = revokedAccounts({
    KILN_REVOKED_SESSIONS:
      ' Ada@Example.com , eve@example.com:1763680000\n bob@example.com:not-a-number ',
  });
  assert.equal(map.get('ada@example.com'), Infinity);
  assert.equal(map.get('eve@example.com'), 1763680000);
  assert.equal(map.get('bob@example.com'), Infinity);
  assert.equal(map.size, 3);
  assert.equal(revokedAccounts({}).size, 0);

  assert.equal(isSessionRevoked({ email: 'ada@example.com' }, 100, { KILN_REVOKED_SESSIONS: 'ada@example.com' }), true);
  assert.equal(isSessionRevoked({ email: 'eve@example.com' }, 100, { KILN_REVOKED_SESSIONS: 'ada@example.com' }), false);
  assert.equal(isSessionRevoked({ email: 'ada@example.com' }, 200, { KILN_REVOKED_SESSIONS: 'ada@example.com:100' }), false);
  assert.equal(isSessionRevoked({ email: 'ada@example.com' }, 100, { KILN_REVOKED_SESSIONS: 'ada@example.com:100' }), true);
});

test('a revoked account cannot keep using its session', async () => {
  const session = await signedInSession();
  const env = { ...ENV, KILN_REVOKED_SESSIONS: 'ada@example.com' };

  const me = await (
    await worker.fetch(new Request('https://kiln.test/api/auth/me', { headers: { cookie: session } }), env)
  ).json();
  assert.equal(me.user, null, 'the session is dead');

  const chat = await worker.fetch(
    new Request('https://kiln.test/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: session },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] }),
    }),
    env,
  );
  assert.equal(chat.status, 401);

  const other = await signedInSession('eve@example.com');
  const otherMe = await (
    await worker.fetch(new Request('https://kiln.test/api/auth/me', { headers: { cookie: other } }), env)
  ).json();
  assert.equal(otherMe.user?.email, 'eve@example.com', 'other accounts are untouched');
});

test('a cutoff only kills sessions issued before it', async () => {
  const session = await signedInSession();
  const now = Math.floor(Date.now() / 1000);

  const alive = await (
    await worker.fetch(
      new Request('https://kiln.test/api/auth/me', { headers: { cookie: session } }),
      { ...ENV, KILN_REVOKED_SESSIONS: `ada@example.com:${now - 60}` },
    )
  ).json();
  assert.equal(alive.user?.email, 'ada@example.com');

  const dead = await (
    await worker.fetch(
      new Request('https://kiln.test/api/auth/me', { headers: { cookie: session } }),
      { ...ENV, KILN_REVOKED_SESSIONS: `ada@example.com:${now + 60}` },
    )
  ).json();
  assert.equal(dead.user, null);
});

test('the allowlist decides who can use owner routes, end to end', async () => {
  const { state, oauthCookie } = await startFlow();

  globalThis.fetch = async (url) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return new Response(
        JSON.stringify({ access_token: 'access-1', token_type: 'Bearer' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (String(url) === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return new Response(
        JSON.stringify({
          sub: 'google-123',
          email: 'ada@example.com',
          email_verified: true,
          name: 'Ada Lovelace',
        }),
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
  const session = cookieFor(callback, 'kiln_session');
  const get = (path, env) =>
    worker.fetch(new Request(`https://kiln.test${path}`, { headers: { cookie: session } }), env);

  assert.equal((await get('/api/learning/pending', { ...ENV, KILN_OWNER_EMAILS: 'ada@example.com' })).status, 503);
  assert.equal((await get('/api/learning/pending', { ...ENV, KILN_OWNER_EMAILS: 'eve@example.com' })).status, 403);
  assert.equal((await get('/api/learning/pending', ENV)).status, 403, 'no allowlist means no owner');

  const owned = await get('/api/auth/me', { ...ENV, KILN_OWNER_EMAILS: 'ada@example.com' });
  assert.deepEqual(
    { owner: (await owned.json()).owner },
    { owner: true },
    'the allowlisted account is the owner',
  );
});
