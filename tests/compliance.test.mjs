import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';

/**
 * The clean-room switch is a provenance contract, not a prompt instruction:
 * every appended pair must record the licence that governs its text, and a
 * clean-room run must refuse a teacher whose licence cannot be published.
 * These runs use a temporary corpus and state directory.
 */

const ROOT = process.cwd();
const GROW = path.join(ROOT, 'scripts', 'grow-corpus.mjs');

const OLD_PAIR = {
  prompt: 'What did a corpus pair look like before provenance fields existed?',
  answer:
    'It carried only a prompt, an answer, a teacher and a model, and it must stay byte-identical when new pairs are appended.',
  teacher: 'seed',
  model: 'seed',
};

const STUB_PROMPT = 'How should a clean-room build record where its text came from?';
const STUB_ANSWER =
  'It writes a licence identifier and a provenance label on every pair at generation time, so a later filter never has to guess.';

function startStub() {
  const state = { calls: 0 };
  const server = http.createServer((request, response) => {
    request.on('data', () => {});
    request.on('end', () => {
      state.calls += 1;
      const pairs = [
        { prompt: STUB_PROMPT, answer: STUB_ANSWER },
        { prompt: 'Why does a stored licence belong next to the pair itself?', answer: STUB_ANSWER },
      ];
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ success: true, result: { response: { pairs }, usage: { neurons: 0 } } }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port }));
  });
}

function fixture() {
  // .kiln/ is local state and is not in a fresh checkout, so the parent has to
  // exist before mkdtemp: without this the suite only passed on a warm machine.
  const stateRoot = path.join(ROOT, '.kiln');
  fs.mkdirSync(stateRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(stateRoot, 'compliance-test-'));
  const corpus = path.join(dir, 'corpus.json');
  fs.writeFileSync(corpus, `${JSON.stringify([OLD_PAIR], null, 2)}\n`);
  return {
    dir,
    corpus,
    env(stub) {
      return {
        KILN_WORKERS_AI_BASE: `http://127.0.0.1:${stub.port}`,
        KILN_CORPUS: corpus,
        KILN_STATE_DIR: path.join(dir, 'state'),
        CLOUDFLARE_API_TOKEN: 'test-token',
        CLOUDFLARE_ACCOUNT_ID: 'test-account',
      };
    },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function runGrow(args, env = {}) {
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

test('a clean-room run stamps licence and provenance and leaves old pairs untouched', async () => {
  const stub = await startStub();
  const f = fixture();
  try {
    const run = await runGrow(
      ['--source', 'workers-ai', '--compliance', 'cleanroom', '--count', '1', '--max-requests', '1', '--target', '99'],
      f.env(stub),
    );
    assert.equal(run.code, 0, run.stderr || run.stdout);

    const corpus = JSON.parse(fs.readFileSync(f.corpus, 'utf8'));
    assert.deepEqual(corpus[0], OLD_PAIR, 'an existing pair must not gain or lose fields');
    const added = corpus.slice(1);
    assert.ok(added.length > 0, 'the stub pairs should append');
    for (const pair of added) {
      assert.equal(pair.licence, 'llama-3.3-community');
      assert.equal(pair.provenance, 'open-weight-teacher');
      assert.equal(pair.teacher, 'Workers AI');
      assert.match(pair.model, /llama/);
    }
  } finally {
    stub.server.close();
    f.cleanup();
  }
});

test('a clean-room run refuses an ineligible teacher before calling it', async () => {
  const stub = await startStub();
  const f = fixture();
  try {
    const before = fs.readFileSync(f.corpus, 'utf8');
    const run = await runGrow(['--source', 'gemini', '--compliance', 'cleanroom'], f.env(stub));
    assert.equal(run.code, 1);
    assert.match(run.stderr, /gemini-api-terms/);
    assert.match(run.stderr, /not clean-room eligible/);
    assert.equal(stub.state.calls, 0, 'the teacher must not be called');
    assert.equal(fs.readFileSync(f.corpus, 'utf8'), before, 'the corpus must be unchanged');
  } finally {
    stub.server.close();
    f.cleanup();
  }
});

test('an unrecognised teacher is recorded as unknown and excluded from clean-room builds', async () => {
  const stub = await startStub();
  const f = fixture();
  try {
    const run = await runGrow(
      ['--source', 'workers-ai', '--model', 'mystery-model-v1', '--compliance', 'cleanroom'],
      f.env(stub),
    );
    assert.equal(run.code, 1);
    assert.match(run.stderr, /unknown/);
    assert.equal(stub.state.calls, 0);
  } finally {
    stub.server.close();
    f.cleanup();
  }
});

test('a standard run still records the licence without filtering', async () => {
  const stub = await startStub();
  const f = fixture();
  try {
    const run = await runGrow(
      ['--source', 'workers-ai', '--count', '1', '--max-requests', '1', '--target', '99'],
      f.env(stub),
    );
    assert.equal(run.code, 0, run.stderr || run.stdout);
    const corpus = JSON.parse(fs.readFileSync(f.corpus, 'utf8'));
    assert.deepEqual(corpus[0], OLD_PAIR);
    for (const pair of corpus.slice(1)) {
      assert.equal(pair.licence, 'llama-3.3-community');
      assert.equal(pair.provenance, 'open-weight-teacher');
    }
  } finally {
    stub.server.close();
    f.cleanup();
  }
});
