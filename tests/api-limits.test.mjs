import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { worker } from './test-worker.mjs';
import { rateLimited } from '../worker/index.js';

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
