import test from 'node:test';
import assert from 'node:assert/strict';

import worker from './test-worker.mjs';
import { createEngine } from '../worker/engine.js';
import weightsModule from '../model/weights.js';
import {
  approvedPairs,
  isOptedIn,
  moderatePair,
  pairCounts,
  pendingPairs,
  prepareSharedPair,
  setOptIn,
  sharePair,
} from '../worker/learning-store.js';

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

/** A signed-in session without reaching Google at request time. */
async function signedInSession(email = 'ada@example.com', sub = 'google-123') {
  const start = await worker.fetch(
    new Request('https://kiln.test/api/auth/google/start'),
    ENV,
  );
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
      return new Response(
        JSON.stringify({ sub, email, email_verified: true, name: 'Ada' }),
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
  globalThis.fetch = originalFetch;
  return cookieFor(callback, 'kiln_session');
}

/**
 * The few D1 statements the store uses, over arrays. SQL itself is verified
 * against a real local D1 database with `npm run db:local`; this keeps the
 * route and redaction tests fast and dependency-free.
 */
function fakeDb() {
  const optIns = new Map();
  const pairs = [];
  let nextId = 1;

  const api = (sql, args) => ({
    bind(...values) {
      return api(sql, values);
    },
    async first() {
      if (sql.includes('FROM learning_opt_in')) {
        return optIns.get(args[0]) || null;
      }
      if (sql.includes('FROM learned_pairs') && sql.includes('prompt_hash')) {
        const pair = pairs.find((entry) => entry.prompt_hash === args[0]);
        return pair ? { id: pair.id, user_sub: pair.user_sub } : null;
      }
      return null;
    },
    async all() {
      if (sql.includes('FROM learned_pairs') && sql.includes('WHERE user_sub = ?')) {
        const [sub, limit] = args;
        return {
          results: pairs
            .filter((pair) => pair.user_sub === sub)
            .slice()
            .reverse()
            .slice(0, Number(limit) || 200),
        };
      }
      if (sql.includes('FROM learned_pairs') && sql.includes("status = 'approved'")) {
        const limit = Number(args[0]) || 500;
        return {
          results: pairs
            .filter((pair) => pair.status === 'approved')
            .slice()
            .reverse()
            .slice(0, limit),
        };
      }
      if (sql.includes('FROM learned_pairs') && sql.includes("status = 'pending'")) {
        const limit = Number(args[0]) || 100;
        return { results: pairs.filter((pair) => pair.status === 'pending').slice(0, limit) };
      }
      if (sql.includes('GROUP BY status')) {
        const counts = { pending: 0, approved: 0, rejected: 0 };
        for (const pair of pairs) counts[pair.status] += 1;
        return { results: Object.entries(counts).map(([status, total]) => ({ status, total })) };
      }
      return { results: [] };
    },
    async run() {
      if (sql.includes('INSERT INTO learning_opt_in')) {
        optIns.set(args[0], { enabled: args[2] });
        return { meta: { changes: 1 } };
      }
      if (sql.includes('DELETE FROM learned_pairs')) {
        const [id, sub] = args;
        const index = pairs.findIndex(
          (pair) => pair.id === Number(id) && (!sql.includes('user_sub') || pair.user_sub === sub),
        );
        if (index === -1) return { meta: { changes: 0 } };
        pairs.splice(index, 1);
        return { meta: { changes: 1 } };
      }
      if (sql.includes('INSERT INTO learned_pairs')) {
        const [sub, email, prompt, answer, hash, createdAt] = args;
        if (pairs.some((pair) => pair.prompt_hash === hash)) return { meta: { changes: 0 } };
        const id = nextId;
        pairs.push({
          id,
          user_sub: sub,
          user_email: email,
          prompt,
          answer,
          prompt_hash: hash,
          status: 'pending',
          created_at: createdAt,
        });
        nextId += 1;
        return { meta: { changes: 1, last_row_id: id } };
      }
      if (sql.includes('UPDATE learned_pairs')) {
        const [status, , , id] = args;
        const pair = pairs.find((entry) => entry.id === Number(id) && entry.status === 'pending');
        if (!pair) return { meta: { changes: 0 } };
        pair.status = status;
        return { meta: { changes: 1 } };
      }
      return { meta: { changes: 0 } };
    },
  });

  return {
    prepare(sql) {
      return api(sql, []);
    },
  };
}

function events(text) {
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((block) => JSON.parse(block.replace(/^data:\s*/, '')));
}

const request = (path, { session, body, method = 'GET', origin } = {}) =>
  new Request(`https://kiln.test${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(session ? { cookie: session } : {}),
      ...(origin ? { origin } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

test('server-side redaction happens before a pair is stored', () => {
  const prepared = prepareSharedPair({
    prompt: 'My Stripe key is sk_live_abcdefghijklmnop1234. How do I rotate it safely?',
    answer: 'Revoke the old key, deploy the new one, then watch traffic.',
  });
  assert.match(prepared.pair.prompt, /\[redacted\]/);
  assert.doesNotMatch(prepared.pair.prompt, /sk_live/);

  assert.equal(
    prepareSharedPair({ prompt: 'make it shorter', answer: 'Shorter.' }).error,
    'not_self_contained',
  );
  assert.equal(
    prepareSharedPair({ prompt: 'x'.repeat(2_001), answer: 'ok' }).error,
    'pair_too_long',
  );
  assert.equal(prepareSharedPair({ prompt: '', answer: 'ok' }).error, 'pair_required');
});

test('sharing needs sign-in and an explicit opt-in', async () => {
  const db = fakeDb();
  const env = { ...ENV, DB: db };
  const pair = {
    prompt: 'How do I collect good training examples from real users?',
    answer: 'Save the questions people actually type, then write the answer you wish you had sent.',
  };

  const signedOut = await worker.fetch(request('/api/learn', { method: 'POST', body: pair }), env);
  assert.equal(signedOut.status, 401);

  const session = await signedInSession();
  const me = await worker.fetch(request('/api/learning/me', { session }), env);
  assert.deepEqual(await me.json(), { available: true, optedIn: false });

  const before = await worker.fetch(
    request('/api/learn', { session, method: 'POST', body: pair }),
    env,
  );
  assert.equal(before.status, 409);
  assert.equal((await before.json()).error, 'not_opted_in');

  const optedIn = await worker.fetch(
    request('/api/learning/opt-in', { session, method: 'POST', body: { enabled: true } }),
    env,
  );
  assert.equal(optedIn.status, 200);
  assert.equal((await optedIn.json()).optedIn, true);
  assert.equal(await isOptedIn(db, 'google-123'), true);

  const shared = await worker.fetch(
    request('/api/learn', { session, method: 'POST', body: pair }),
    env,
  );
  assert.equal(shared.status, 200);
  const sharedBody = await shared.json();
  assert.equal(sharedBody.status, 'pending');
  assert.ok(Number.isInteger(sharedBody.id) && sharedBody.id > 0, 'the new pair id is returned');

  const repeat = await worker.fetch(
    request('/api/learn', { session, method: 'POST', body: pair }),
    env,
  );
  const repeatBody = await repeat.json();
  assert.equal(repeatBody.status, 'exists');
  assert.equal(repeatBody.id, sharedBody.id, 'a repeat identifies the same pair');

  const pending = await pendingPairs(db);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].prompt, pair.prompt);
});

test('a member lists their own pairs and deletes one by the returned id', async () => {
  const db = fakeDb();
  const env = { ...ENV, DB: db };
  const ada = await signedInSession('ada@example.com', 'google-ada');
  const eve = await signedInSession('eve@example.com', 'google-eve');
  await setOptIn(db, { sub: 'google-ada', email: 'ada@example.com' }, true);

  const body = {
    prompt: 'How do I withdraw a pair I shared by mistake?',
    answer: 'List your pairs, then delete the id you want removed.',
  };
  const shared = await worker.fetch(request('/api/learn', { session: ada, method: 'POST', body }), env);
  assert.equal(shared.status, 200);
  const { id } = await shared.json();
  assert.ok(Number.isInteger(id));

  const mine = await worker.fetch(request('/api/learn', { session: ada }), env);
  assert.equal(mine.status, 200);
  const listed = await mine.json();
  assert.equal(listed.pairs.length, 1);
  assert.equal(listed.pairs[0].id, id);
  assert.equal(listed.pairs[0].prompt, body.prompt);
  assert.equal(listed.pairs[0].status, 'pending');

  const others = await worker.fetch(request('/api/learn', { session: eve }), env);
  assert.deepEqual((await others.json()).pairs, [], 'another account sees none of these pairs');

  const signedOut = await worker.fetch(request('/api/learn'), env);
  assert.equal(signedOut.status, 401);

  const removed = await worker.fetch(
    request(`/api/learn?id=${id}`, { session: ada, method: 'DELETE' }),
    env,
  );
  assert.equal(removed.status, 200);
  const after = await worker.fetch(request('/api/learn', { session: ada }), env);
  assert.deepEqual((await after.json()).pairs, []);
});

test('a shared pair is deleted by its author or the owner, never by another account', async () => {
  const db = fakeDb();
  const env = { ...ENV, DB: db };
  const ada = await signedInSession('ada@example.com', 'google-ada');
  const eve = await signedInSession('eve@example.com', 'google-eve');
  await setOptIn(db, { sub: 'google-ada', email: 'ada@example.com' }, true);

  const body = {
    prompt: 'How do I stop a shared pair from lingering?',
    answer: 'Delete it and clear the cache.',
  };
  const shared = await worker.fetch(request('/api/learn', { session: ada, method: 'POST', body }), env);
  assert.equal(shared.status, 200);
  const [pending] = await pendingPairs(db);
  assert.ok(pending);

  const foreign = await worker.fetch(
    request(`/api/learn?id=${pending.id}`, { session: eve, method: 'DELETE' }),
    env,
  );
  assert.equal(foreign.status, 404, 'another account cannot see or remove the pair');
  assert.equal((await pendingPairs(db)).length, 1);

  const own = await worker.fetch(
    request(`/api/learn?id=${pending.id}`, { session: ada, method: 'DELETE' }),
    env,
  );
  assert.equal(own.status, 200);
  assert.equal((await pendingPairs(db)).length, 0);

  // An approved pair is still withdrawable, and the owner can remove any row.
  await sharePair(db, {
    sub: 'google-ada',
    email: 'ada@example.com',
    prompt: 'How do I withdraw an approved pair?',
    answer: 'Delete it.',
  });
  const [second] = await pendingPairs(db);
  await moderatePair(db, { id: second.id, decision: 'approve', reviewer: 'owner' });
  assert.equal((await approvedPairs(db)).length, 1);

  const owner = await worker.fetch(
    request(`/api/learn?id=${second.id}`, { session: ada, method: 'DELETE' }),
    { ...ENV, DB: db, KILN_OWNER_EMAILS: 'ada@example.com' },
  );
  assert.equal(owner.status, 200);
  assert.equal((await approvedPairs(db)).length, 0);

  const signedOut = await worker.fetch(request('/api/learn?id=1', { method: 'DELETE' }), env);
  assert.equal(signedOut.status, 401);
});

test('a database without the shared tables fails clearly instead of 500', async () => {
  const session = await signedInSession();
  const brokenDb = {
    prepare() {
      throw new Error('D1_ERROR: no such table: learning_opt_in: SQLITE_ERROR');
    },
  };
  const env = { ...ENV, DB: brokenDb, KILN_OWNER_EMAILS: 'ada@example.com' };
  const ownerRequest = (path, options = {}) =>
    new Request(`http://127.0.0.1:8787${path}`, {
      ...options,
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      headers: {
        cookie: session,
        ...(options.body ? { 'content-type': 'application/json' } : {}),
      },
    });

  const cases = [
    ['me', request('/api/learning/me', { session })],
    [
      'opt-in',
      request('/api/learning/opt-in', { session, method: 'POST', body: { enabled: true } }),
    ],
    ['list', request('/api/learn', { session })],
    ['pending', ownerRequest('/api/learning/pending')],
    [
      'moderate',
      ownerRequest('/api/learning/moderate', { method: 'POST', body: { id: 1, decision: 'approve' } }),
    ],
  ];

  for (const [name, req] of cases) {
    const response = await worker.fetch(req, env);
    assert.equal(response.status, 503, name);
    const body = await response.json();
    assert.equal(body.error, 'shared_learning_not_initialized', name);
    assert.match(body.message, /npm run db:local/, name);
  }
});

test('the owner approves a pair before any account can retrieve it', async () => {
  const db = fakeDb();
  const ownerSession = await signedInSession('ada@example.com', 'google-ada');
  await setOptIn(db, { sub: 'google-123', email: 'ada@example.com' }, true);
  await sharePair(db, {
    sub: 'google-123',
    email: 'ada@example.com',
    prompt: 'How much does it cost to run a small model on CPU?',
    answer: 'A small model on a modern CPU costs far less than a rented GPU for low traffic.',
  });
  const [pair] = await pendingPairs(db);

  const env = { ...ENV, DB: db, KILN_OWNER_EMAILS: 'ada@example.com' };
  const ownerRequest = (path, options = {}) =>
    new Request(`http://127.0.0.1:8787${path}`, {
      method: options.method || 'GET',
      headers: {
        cookie: ownerSession,
        ...(options.body ? { 'content-type': 'application/json' } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });

  assert.equal((await approvedPairs(db)).length, 0, 'pending pairs are not retrievable');

  const queue = await worker.fetch(ownerRequest('/api/learning/pending'), env);
  assert.equal(queue.status, 200);
  const queueBody = await queue.json();
  assert.equal(queueBody.pending.length, 1);
  assert.equal(queueBody.counts.pending, 1);

  const approve = await worker.fetch(
    ownerRequest('/api/learning/moderate', { method: 'POST', body: { id: pair.id, decision: 'approve' } }),
    env,
  );
  assert.equal(approve.status, 200);
  assert.deepEqual(await approve.json(), { ok: true, status: 'approved' });

  assert.equal((await approvedPairs(db)).length, 1);
  assert.equal((await pairCounts(db)).approved, 1);

  const again = await worker.fetch(
    ownerRequest('/api/learning/moderate', { method: 'POST', body: { id: pair.id, decision: 'approve' } }),
    env,
  );
  assert.equal(again.status, 409, 'a reviewed pair cannot be reviewed twice');

  assert.equal(
    (await moderatePair(db, { id: pair.id, decision: 'maybe', reviewer: 'owner' })).error,
    'bad_decision',
  );
});

test('moderation is owner-only and degrades without D1', async () => {
  const db = fakeDb();
  const session = await signedInSession();
  const ownerSession = await signedInSession('ada@example.com', 'google-ada');

  const member = await worker.fetch(
    request('/api/learning/pending', { session }),
    { ...ENV, DB: db },
  );
  assert.equal(member.status, 403);

  // An owner without D1 gets the configuration error; a member gets 403
  // before learning whether the deployment has a database at all.
  const noDb = await worker.fetch(
    request('/api/learning/pending', { session: ownerSession }),
    { ...ENV, KILN_OWNER_EMAILS: 'ada@example.com' },
  );
  assert.equal(noDb.status, 503);
  assert.equal((await noDb.json()).error, 'shared_learning_unavailable');

  const noDbShare = await worker.fetch(
    request('/api/learning/opt-in', { session, method: 'POST', body: { enabled: true } }),
    ENV,
  );
  assert.equal(noDbShare.status, 503);

  const foreign = await worker.fetch(
    request('/api/learning/opt-in', {
      session,
      method: 'POST',
      body: { enabled: true },
      origin: 'https://evil.test',
    }),
    { ...ENV, DB: db },
  );
  assert.equal(foreign.status, 403);
});

test('one account teaches an approved pair and another account receives the answer', async () => {
  const db = fakeDb();
  const env = { ...ENV, DB: db };
  const ada = await signedInSession('ada@example.com', 'google-ada');
  const eve = await signedInSession('eve@example.com', 'google-eve');
  const question = 'What should the shared kiln glaze be called?';

  const chatAsEve = async () => {
    const response = await worker.fetch(
      new Request('https://kiln.test/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: eve },
        body: JSON.stringify({ messages: [{ role: 'user', content: question }] }),
      }),
      env,
    );
    assert.equal(response.status, 200);
    const streamed = events(await response.text());
    return {
      meta: streamed.find((event) => event.meta)?.meta,
      text: streamed.filter((event) => event.text).map((event) => event.text).join(''),
    };
  };

  // Account A opts in and shares. Eve never opts in and sends no persona.
  const optedIn = await worker.fetch(
    request('/api/learning/opt-in', { session: ada, method: 'POST', body: { enabled: true } }),
    env,
  );
  assert.equal(optedIn.status, 200);
  const shared = await worker.fetch(
    request('/api/learn', {
      session: ada,
      method: 'POST',
      body: {
        prompt: 'What is the shared kiln glaze called?',
        answer: 'Ash glaze.',
      },
    }),
    env,
  );
  assert.equal(shared.status, 200);

  // Pending is not evidence: the other account gets no recall.
  const before = await chatAsEve();
  assert.notEqual(before.meta.mode, 'recalled');
  assert.doesNotMatch(before.text, /Ash glaze/);

  // The owner approves, and the same question now crosses accounts.
  const [pending] = await pendingPairs(db);
  const approved = await worker.fetch(
    request('/api/learning/moderate', {
      session: ada,
      method: 'POST',
      body: { id: pending.id, decision: 'approve' },
    }),
    { ...ENV, DB: db, KILN_OWNER_EMAILS: 'ada@example.com' },
  );
  assert.equal(approved.status, 200);

  const after = await chatAsEve();
  assert.equal(after.meta.mode, 'recalled');
  assert.match(after.text, /Ash glaze/);
  assert.equal(after.meta.why.winner.teacher, 'shared learning');
  assert.equal(after.meta.why.winner.prompt, '[shared example]');
});

test('approved pairs are retrieved as ordinary memories and their prompts stay hidden', () => {
  const engine = createEngine(weightsModule.default, {});
  const question = 'What should I call the shared kiln glaze?';

  const reply = engine.createReply({
    messages: [{ role: 'user', content: question }],
    shared: [{ prompt: question, answer: 'Ash glaze.' }],
  });

  assert.equal(reply.mode, 'recalled');
  assert.match(reply.chunks.join(''), /Ash glaze/);
  assert.equal(reply.why.winner.prompt, '[shared example]');
  assert.equal(reply.why.winner.teacher, 'shared learning');
});
