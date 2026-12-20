import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RuntimeError,
  checkRuntime,
  chatRuntime,
  isLoopbackHost,
  modelUnavailableMessage,
  resolveRuntimeConfig,
  streamRuntimeChat,
} from '../runtime/client.mjs';
import { budgetFor, classifyTask } from '../runtime/budgets.mjs';

function sseResponse(lines) {
  const body = lines.map((line) => `data: ${typeof line === 'string' ? line : JSON.stringify(line)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const jsonResponse = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

test('runtime endpoint must be loopback HTTP', () => {
  assert.equal(resolveRuntimeConfig({}).baseUrl, 'http://127.0.0.1:18080/v1');
  assert.equal(resolveRuntimeConfig({ KILN_RUNTIME_URL: 'http://localhost:9000/v1/' }).baseUrl, 'http://localhost:9000/v1');
  assert.throws(() => resolveRuntimeConfig({ KILN_RUNTIME_URL: 'https://api.openai.com/v1' }), (e) => e.code === 'invalid_endpoint');
  assert.throws(() => resolveRuntimeConfig({ KILN_RUNTIME_URL: 'http://192.168.1.10:8080/v1' }), (e) => e.code === 'invalid_endpoint');
  assert.throws(() => resolveRuntimeConfig({ KILN_RUNTIME_URL: 'http://user:pass@127.0.0.1:18080/v1' }), (e) => e.code === 'invalid_endpoint');
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('::1'), true);
  assert.equal(isLoopbackHost('example.com'), false);
});

test('checkRuntime reports ok with the model id and a clear error when unreachable', async () => {
  const ok = await checkRuntime({}, { fetchImpl: async () => jsonResponse({ data: [{ id: 'kiln-local' }] }) });
  assert.equal(ok.ok, true);
  assert.equal(ok.model, 'kiln-local');
  const down = await checkRuntime({}, { fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(down.ok, false);
  assert.equal(down.error, 'runtime_unreachable');
  assert.match(down.message, /not running/);
  assert.match(down.message, /runtime:serve/);
  const bad = await checkRuntime({ KILN_RUNTIME_URL: 'https://example.com/v1' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'invalid_endpoint');
});

test('streamRuntimeChat yields streamed text, usage and done', async () => {
  const fetchImpl = async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:18080/v1/chat/completions');
    const body = JSON.parse(options.body);
    assert.equal(body.stream, true);
    assert.equal(body.model, 'kiln-local');
    return sseResponse([
      { choices: [{ delta: { content: 'Hel' } }] },
      { choices: [{ delta: { content: 'lo' }, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } },
      '[DONE]',
    ]);
  };
  const events = [];
  for await (const chunk of streamRuntimeChat({ messages: [{ role: 'user', content: 'hi' }], fetchImpl })) {
    events.push(chunk);
  }
  const text = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  assert.equal(text, 'Hello');
  assert.equal(events.find((e) => e.type === 'usage').usage.total_tokens, 5);
  assert.equal(events.at(-1).type, 'done');
  assert.equal(events.at(-1).finishReason, 'stop');
});

test('streamRuntimeChat separates reasoning content and ignores reasoning-only text', async () => {
  const fetchImpl = async () =>
    sseResponse([
      { choices: [{ delta: { reasoning_content: 'thinking...' } }] },
      { choices: [{ delta: { content: 'Answer' }, finish_reason: 'stop' }] },
    ]);
  const events = [];
  for await (const chunk of streamRuntimeChat({ messages: [{ role: 'user', content: 'q' }], fetchImpl })) events.push(chunk);
  assert.equal(events.find((e) => e.type === 'reasoning').text, 'thinking...');
  assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'Answer');
});

test('runtime errors map to clear codes and messages', async () => {
  await assert.rejects(
    async () => {
      for await (const _chunk of streamRuntimeChat({
        messages: [],
        fetchImpl: async () => new Response('failed to load model: file missing', { status: 500 }),
      })) { /* noop */ }
    },
    (error) => error instanceof RuntimeError && error.code === 'model_missing' && /model:fetch-gguf/.test(error.message),
  );
  await assert.rejects(
    async () => {
      for await (const _chunk of streamRuntimeChat({
        messages: [],
        fetchImpl: async () => { throw new TypeError('fetch failed'); },
      })) { /* noop */ }
    },
    (error) => error.code === 'runtime_unreachable',
  );
  assert.match(modelUnavailableMessage('model_missing'), /missing/);
});

test('chatRuntime returns a non-streamed completion', async () => {
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.stream, false);
    return jsonResponse({ model: 'kiln-local', choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }], usage: { total_tokens: 2 } });
  };
  const result = await chatRuntime({ messages: [{ role: 'user', content: 'hello' }], fetchImpl });
  assert.equal(result.text, 'Hi');
  assert.equal(result.usage.total_tokens, 2);
});

test('task budgets adapt to the request', () => {
  assert.equal(classifyTask([{ role: 'user', content: 'Hi there' }]), 'chat');
  assert.equal(classifyTask([{ role: 'user', content: '```js\nconst x = 1\n```' }]), 'code');
  assert.equal(classifyTask([{ role: 'user', content: 'Build a website and write the code for a landing page' }]), 'build');
  assert.equal(classifyTask([{ role: 'user', content: 'Prove that the square root of 2 is irrational step by step' }]), 'reasoning');
  const chat = budgetFor([{ role: 'user', content: 'hello' }]);
  const code = budgetFor([{ role: 'user', content: 'Write a python function' }]);
  assert.ok(code.maxTokens > chat.maxTokens);
  assert.ok(code.contextTokens > chat.contextTokens);
  const capped = budgetFor([{ role: 'user', content: 'hello' }], { KILN_RUNTIME_MAX_TOKENS: '128' });
  assert.equal(capped.maxTokens, 128);
});
