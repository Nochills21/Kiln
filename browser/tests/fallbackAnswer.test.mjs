import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import {
  answerFallback,
  FallbackTimeoutError,
} from '../dist/fallbackAnswer.js';

const evidence = [
  {
    prompt: 'How do warranties work?',
    answer: 'They cover specified defects for a set period, usually with proof of purchase.',
  },
];

async function withServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('the fallback client sends grounded messages and returns the local answer', async () => {
  let seen = null;
  await withServer(
    async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      seen = { url: request.url, body: JSON.parse(body) };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          model: 'qwen3-0.6b',
          choices: [{ message: { content: 'They cover specified defects for a set period.' } }],
        }),
      );
    },
    async (url) => {
      const result = await answerFallback('How do warranties work?', evidence, {
        env: { KILN_FALLBACK_URL: url, KILN_FALLBACK_MODEL_LABEL: 'test local model' },
      });
      assert.equal(result.mode, 'fallback');
      assert.match(result.answer, /specified defects/);
      assert.equal(result.model, 'test local model');
      assert.ok(result.latencyMs >= 0);
      assert.equal(seen.url, '/v1/chat/completions');
      assert.equal(seen.body.temperature, 0);
      assert.equal(seen.body.max_tokens, 120);
      assert.match(seen.body.messages[1].content, /How do warranties work/);
      assert.match(seen.body.messages[0].content, /INSUFFICIENT/);
    },
  );
});

test('the model can decline instead of inventing an answer', async () => {
  await withServer(
    async (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: 'INSUFFICIENT' } }] }));
    },
    async (url) => {
      const result = await answerFallback('What is the capital of Iceland?', evidence, {
        env: { KILN_FALLBACK_URL: url },
      });
      assert.equal(result.answer, null);
      assert.equal(result.mode, 'insufficient');
      assert.equal(result.reason, 'model_declined');
    },
  );
});

test('an answer with no evidence overlap is rejected', async () => {
  await withServer(
    async (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: 'Bananas are yellow.' } }] }));
    },
    async (url) => {
      const result = await answerFallback('How do warranties work?', evidence, {
        env: { KILN_FALLBACK_URL: url },
      });
      assert.equal(result.answer, null);
      assert.equal(result.mode, 'insufficient');
      assert.equal(result.reason, 'ungrounded');
    },
  );
});

test('a missing sidecar fails clearly instead of hanging the route', async () => {
  await withServer(
    async (_request, response) => {
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'loading' }));
    },
    async (url) => {
      await assert.rejects(
        () =>
          answerFallback('How do warranties work?', evidence, {
            env: { KILN_FALLBACK_URL: url },
          }),
        /HTTP 503/,
      );
    },
  );
});

test('a slow sidecar times out with a typed error', async () => {
  await withServer(
    async () => {
      // Deliberately leave the response open; the client aborts it.
    },
    async (url) => {
      await assert.rejects(
        () =>
          answerFallback('How do warranties work?', evidence, {
            env: { KILN_FALLBACK_URL: url },
            timeoutMs: 30,
          }),
        FallbackTimeoutError,
      );
    },
  );
});
