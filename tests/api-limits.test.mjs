import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { worker } from './test-worker.mjs';
import { consumeDailyLimit, rateLimited } from '../worker/index.js';

const chat = (body, headers = { content: 'type' }) =>
  new Request('http://127.0.0.1:8787/api/chat', {
    method: 'POST',
    // A loopback origin is the local owner, so the size gate is what answers.
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });

test('a body over the limit is refused without being parsed', async () => {
  const oversized = JSON.stringify({ messages: [{ role: 'user', content: 'x'.repeat(1024 * 1024) }] });
  const response = await worker.fetch(chat(oversized));

  assert.equal(response.status, 413);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.equal(body.error, 'payload_too_large');
  assert.match(body.message, /512 KB/);
});

test('a declared length over the limit is refused before the body is read', async () => {
  const response = await worker.fetch(
    chat(JSON.stringify({ messages: [] }), { 'content-length': String(8 * 1024 * 1024) }),
  );
  assert.equal(response.status, 413);
});

test('a normal body still reaches the route that parses it', async () => {
  const response = await worker.fetch(chat(JSON.stringify({ messages: [] })));
  assert.equal(response.status, 400, 'the size gate must not answer for ordinary requests');
  assert.equal((await response.json()).error, 'empty_conversation');
});

test('a rate limit says when to come back', async () => {
  const response = rateLimited('Daily message limit reached for this network.');

  assert.equal(response.status, 429);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const retryAfter = Number(response.headers.get('retry-after'));
  assert.ok(retryAfter >= 60 && retryAfter <= 86_400, `retry-after is a day bound: ${retryAfter}`);
  assert.deepEqual(await response.json(), {
    error: 'rate_limited',
    message: 'Daily message limit reached for this network.',
  });
});

test('every 429 in the Worker carries the retry contract', () => {
  const source = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
  const builders = source.match(/json\(\{ error: 'rate_limited'[\s\S]*?\}\)/g) || [];
  const limited = source.match(/rateLimited\(/g) || [];
  // Exactly one place builds a 429, and it is the helper that adds retry-after;
  // every limit site calls it instead of writing its own response.
  assert.equal(builders.length, 1, 'only the helper builds a rate limit response');
  assert.match(builders[0], /retry-after/);
  assert.ok(limited.length >= 3, `the helper is used by each limit: ${limited.length}`);
});

/** The two statements the limiter runs, against a Map standing in for D1. */
function rateLimitDb(seed = []) {
  const rows = new Map(seed.map((row) => [row.key, { ...row }]));
  return {
    rows,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            run: async () => {
              if (/^INSERT INTO rate_limits/.test(sql)) {
                const [key, day, , limit] = args;
                const existing = rows.get(key);
                if (!existing || existing.day !== day) rows.set(key, { key, day, count: 1 });
                else if (existing.count < limit) existing.count += 1;
                return { meta: { changes: 1 } };
              }
              if (/^DELETE FROM rate_limits WHERE day < \?/.test(sql)) {
                return { meta: { changes: 0 } };
              }
              throw new Error(`unexpected run: ${sql}`);
            },
            first: async () => {
              if (/^SELECT day, count FROM rate_limits WHERE key = \?/.test(sql)) {
                const row = rows.get(args[0]);
                return row ? { day: row.day, count: row.count } : null;
              }
              throw new Error(`unexpected query: ${sql}`);
            },
          };
        },
      };
    },
  };
}

test('the daily cap counts past one isolate', async () => {
  const db = rateLimitDb();
  for (let index = 0; index < 80; index += 1) {
    assert.equal(await consumeDailyLimit({ DB: db }, '198.51.100.7'), true, `request ${index + 1}`);
  }
  assert.equal(await consumeDailyLimit({ DB: db }, '198.51.100.7'), false, 'the 81st is refused');

  // A recycled isolate is a new env object over the same database: the count is
  // in D1, so it does not start over.
  assert.equal(await consumeDailyLimit({ DB: db }, '198.51.100.7'), false, 'still refused after a recycle');
  assert.equal(db.rows.get('198.51.100.7').count, 80, 'a refusal does not write');
});

test('a new UTC day starts the count over', async () => {
  const db = rateLimitDb([{ key: '198.51.100.8', day: '2000-01-01', count: 80 }]);
  assert.equal(await consumeDailyLimit({ DB: db }, '198.51.100.8'), true);
  assert.equal(db.rows.get('198.51.100.8').count, 1);
});

test('one key cannot spend another key\'s limit', async () => {
  const db = rateLimitDb();
  for (let index = 0; index < 3; index += 1) {
    assert.equal(await consumeDailyLimit({ DB: db }, 'research:198.51.100.9', 3), true);
  }
  assert.equal(await consumeDailyLimit({ DB: db }, 'research:198.51.100.9', 3), false);
  assert.equal(await consumeDailyLimit({ DB: db }, '198.51.100.9', 3), true, 'a different bucket');
});

test('without D1 an isolate still enforces the cap', async () => {
  for (let index = 0; index < 2; index += 1) {
    assert.equal(await consumeDailyLimit({}, '198.51.100.10', 2), true);
  }
  assert.equal(await consumeDailyLimit({}, '198.51.100.10', 2), false);
});

test('every limit site awaits the shared counter with the environment', () => {
  const source = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
  const calls = source.match(/await consumeDailyLimit\(env,/g) || [];
  assert.ok(calls.length >= 3, `each remaining limit consumes the shared counter: ${calls.length}`);
  // The Map is a fallback, not the store: the Worker never reads it directly.
  assert.doesNotMatch(source, /buckets\.get\(key\)[\s\S]{0,200}const day/);
});
