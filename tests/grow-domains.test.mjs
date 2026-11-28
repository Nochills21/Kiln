import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';

/**
 * Domain routing is exercised against a local Workers AI stub. These runs use a
 * temporary corpus and state directory, so they prove real appends and resume
 * keys without touching model/corpus.json or .kiln/grow-*.json.
 */

const ROOT = process.cwd();
const GROW = path.join(ROOT, 'scripts', 'grow-corpus.mjs');

const STUB_PROMPTS = [
  'How should I tune a slow checkout for a small team?',
  'Why does an offline queue drop writes during a sync?',
  'When should I split a large form into several steps?',
  'What makes a billing webhook safe to retry later?',
  'Where should I cache a dashboard query result?',
  'Which layout keeps a data table readable on phones?',
  'How do I explain a price change to a customer?',
  'What should I say when a deadline slips badly?',
  'How do I plan a short trip with two children?',
  'Why does a cold email get ignored so often?',
];

function startStub() {
  const state = { calls: 0, requests: [] };
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      state.calls += 1;
      let parsed = {};
      try {
        parsed = JSON.parse(body);
      } catch {
        /* the assertion below will show the empty request */
      }
      state.requests.push(parsed);
      const pairs = [
        {
          prompt: STUB_PROMPTS[(state.calls - 1) % STUB_PROMPTS.length],
          answer:
            `Call ${state.calls} is answered by naming the goal first, then choosing the smallest step that ` +
            'can be checked, and writing down what changed so the next person can repeat it.',
        },
      ];
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          success: true,
          result: { response: { pairs }, usage: { neurons: 0 } },
        }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, state, port: server.address().port });
    });
  });
}

function fixture() {
  // .kiln/ is local state and is not in a fresh checkout, so the parent has to
  // exist before mkdtemp.
  const stateRoot = path.join(ROOT, '.kiln');
  fs.mkdirSync(stateRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(stateRoot, 'domain-test-'));
  const corpus = path.join(dir, 'corpus.json');
  fs.writeFileSync(corpus, '[]\n');
  return {
    dir,
    corpus,
    state: path.join(dir, 'state'),
    env(stub) {
      return {
        KILN_WORKERS_AI_BASE: `http://127.0.0.1:${stub.port}`,
        KILN_CORPUS: this.corpus,
        KILN_STATE_DIR: this.state,
        CLOUDFLARE_API_TOKEN: 'test-token',
        CLOUDFLARE_ACCOUNT_ID: 'test-account',
      };
    },
    cleanup() {
      fs.rmSync(this.dir, { recursive: true, force: true });
    },
  };
}

function runGrow(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [GROW, ...args], {
      cwd: ROOT,
      env: { ...process.env, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

const BASE = [
  '--source',
  'workers-ai',
  '--target',
  '9999',
  '--count',
  '1',
  '--concurrency',
  '1',
  '--max-requests',
  '1',
  '--max-neurons',
  '0',
];

function messages(request) {
  return request?.messages || [];
}

test('chat topics use the assistant prompt and store prefixed resume keys', async () => {
  const stub = await startStub();
  const f = fixture();
  try {
    const run = await runGrow([...BASE, '--domains', 'chat'], f.env(stub));
    assert.equal(run.code, 0, run.stderr || run.stdout);
    const request = stub.state.requests[0];
    assert.match(messages(request)[0].content, /general-purpose assistant/);
    assert.match(messages(request)[1].content, /general conversation and everyday assistance/);
    assert.doesNotMatch(messages(request)[0].content, /Everything must be about building websites/);

    const corpus = JSON.parse(fs.readFileSync(f.corpus, 'utf8'));
    assert.equal(corpus.length, 1);
    assert.equal(corpus[0].domain, 'chat');
    const state = JSON.parse(fs.readFileSync(path.join(f.state, 'grow-workers-ai.json'), 'utf8'));
    assert.ok(Object.keys(state.done).every((key) => key.startsWith('chat::')));
  } finally {
    stub.server.close();
    f.cleanup();
  }
});

test('app topics use the application-development prompt and store app keys', async () => {
  const stub = await startStub();
  const f = fixture();
  try {
    const run = await runGrow([...BASE, '--domains', 'app'], f.env(stub));
    assert.equal(run.code, 0, run.stderr || run.stdout);
    const request = stub.state.requests[0];
    assert.match(messages(request)[0].content, /building web applications/);
    assert.match(messages(request)[1].content, /web application development/);

    const corpus = JSON.parse(fs.readFileSync(f.corpus, 'utf8'));
    assert.equal(corpus[0].domain, 'app');
    const state = JSON.parse(fs.readFileSync(path.join(f.state, 'grow-workers-ai.json'), 'utf8'));
    assert.ok(Object.keys(state.done).every((key) => key.startsWith('app::')));
  } finally {
    stub.server.close();
    f.cleanup();
  }
});

test('web keeps its unprefixed keys and a second domain joins the same corpus', async () => {
  const stub = await startStub();
  const f = fixture();
  try {
    const first = await runGrow([...BASE, '--domains', 'web'], f.env(stub));
    assert.equal(first.code, 0, first.stderr || first.stdout);
    assert.match(messages(stub.state.requests[0])[0].content, /web development questions/);
    const webState = JSON.parse(fs.readFileSync(path.join(f.state, 'grow-workers-ai.json'), 'utf8'));
    assert.ok(
      Object.keys(webState.done).every((key) => !key.startsWith('app::') && !key.startsWith('chat::')),
      'web keys must stay in their original form',
    );

    const second = await runGrow([...BASE, '--domains', 'chat'], f.env(stub));
    assert.equal(second.code, 0, second.stderr || second.stdout);
    const corpus = JSON.parse(fs.readFileSync(f.corpus, 'utf8'));
    assert.deepEqual(
      corpus.map((pair) => pair.domain).sort(),
      ['chat', 'web'],
    );
    const state = JSON.parse(fs.readFileSync(path.join(f.state, 'grow-workers-ai.json'), 'utf8'));
    const keys = Object.keys(state.done);
    assert.ok(keys.some((key) => key.startsWith('chat::')));
    assert.ok(keys.some((key) => !key.startsWith('chat::') && !key.startsWith('app::')));
  } finally {
    stub.server.close();
    f.cleanup();
  }
});
