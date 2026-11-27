import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import test from 'node:test';

const TRUNCATED = '{"pairs":[{"prompt":"How do I cut a release';

const VALID = [
  {
    prompt: 'How do I cut a release safely?',
    answer: 'Run the full test suite against the exact commit you will tag, then write the release notes. Publish only after a backup and a rollback owner are in place.',
  },
  {
    prompt: 'What belongs on a release checklist?',
    answer: 'Version bump, changelog, tests, backup, and a named rollback owner. Check each item before the deploy starts.',
  },
];

async function runDistill(failures) {
  const requests = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      requests.push(JSON.parse(body));
      const content = requests.length <= failures ? TRUNCATED : JSON.stringify({ pairs: VALID });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const child = spawn(
    process.execPath,
    ['scripts/distill.mjs', '--teacher', 'openrouter', '--topic', 'release checklist', '--count', '24', '--dry-run'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        OPENROUTER_API_KEY: 'test-key',
        OPENROUTER_BASE_URL: `http://127.0.0.1:${port}`,
        OPENROUTER_MODEL: 'test-model',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  const timeout = setTimeout(() => child.kill(), 20_000);
  const code = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(timeout);
  await new Promise((resolve) => server.close(resolve));

  return { code, stdout, stderr, requests };
}

test('an unparseable answer retries with a larger token budget', async () => {
  const { code, stdout, requests } = await runDistill(1);

  assert.equal(code, 0, stdout);
  assert.equal(requests.length, 2, 'expected one fallback request');
  assert.equal(requests[0].max_tokens, 4000);
  assert.match(requests[0].messages[1].content, /Write 24 new/);
  assert.equal(requests[1].max_tokens, 8000, 'the retry must raise the token budget');
  assert.match(requests[1].messages[1].content, /Write 24 new/);
  assert.match(stdout, /larger token budget \(8000\)/);
});

test('a second malformed answer retries with half the pairs', async () => {
  const { code, stdout, requests } = await runDistill(2);

  assert.equal(code, 0, stdout);
  assert.equal(requests.length, 3, 'expected two fallback requests');
  assert.equal(requests[1].max_tokens, 8000);
  assert.equal(requests[2].max_tokens, 8000);
  assert.match(requests[2].messages[1].content, /Write 12 new/, 'the retry must ask for fewer pairs');
  assert.match(stdout, /half the pairs \(12\)/);
});
