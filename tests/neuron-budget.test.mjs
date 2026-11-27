import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';

/**
 * The workers-ai neuron budget, exercised against a local stub of the
 * Cloudflare endpoint. These are real grower runs, so they cover the ledger,
 * the cap, the default and the overshoot bound together, without spending any
 * of the real allocation.
 */

const ROOT = process.cwd();
const GROW = path.join(ROOT, 'scripts', 'grow-corpus.mjs');
const NEURONS_PER_CALL = 50;

function startStub(onCall) {
  const state = { calls: 0 };
  const server = http.createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      state.calls += 1;
      onCall?.(state);
      const pairs = [
        {
          prompt: `How do I tune request ${state.calls} for a slow checkout?`,
          answer:
            `Request number ${state.calls} is tuned by measuring the slow path first, then caching the expensive lookup ` +
            'and yielding to the main thread between steps so the interface keeps painting.',
        },
      ];
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          success: true,
          result: { response: { pairs }, usage: { neurons: NEURONS_PER_CALL } },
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

function fixture() {
  fs.mkdirSync(path.join(ROOT, '.kiln'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(ROOT, '.kiln', 'neuron-test-'));
  // These are budget tests, not corpus tests. Point the grower at its own
  // tiny corpus and state dir so a live corpus at or past the 20,000 target
  // cannot stop it before it calls the stub, and so a run cannot read or
  // write the project's corpus or resume state.
  const corpus = path.join(dir, 'corpus.json');
  fs.writeFileSync(
    corpus,
    `${JSON.stringify(
      [
        {
          prompt: 'Why does a fixed budget need an isolated test corpus?',
          answer: 'Because a shared corpus changes under the test and stops the grower before it can exercise the budget.',
          teacher: 'seed',
          model: 'seed',
          domain: 'web',
        },
      ],
      null,
      2,
    )}\n`,
  );
  return {
    dir,
    ledger: path.join(dir, 'ledger.json'),
    env(stub) {
      return {
        KILN_WORKERS_AI_BASE: `http://127.0.0.1:${stub.port}`,
        KILN_NEURON_LEDGER: this.ledger,
        KILN_CORPUS: path.relative(ROOT, corpus),
        KILN_STATE_DIR: path.relative(ROOT, dir),
        CLOUDFLARE_API_TOKEN: 'test-token',
        CLOUDFLARE_ACCOUNT_ID: 'test-account',
      };
    },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const MEASURE = ['--source', 'workers-ai', '--measure', '--count', '1', '--concurrency', '1'];

test('a run stops at the daily cap and overshoots it by at most one call', async () => {
  const stub = await startStub();
  const f = fixture();
  try {
    const first = await runGrow([...MEASURE, '--max-requests', '10', '--max-neurons', '120'], f.env(stub));
    assert.equal(first.code, 0, first.stderr || first.stdout);
    assert.match(first.stdout, /neuron budget 120 \(0\.0 used today, 120\.0 left\)/);

    // 120 / 50 needs three calls; the fourth must never start.
    assert.equal(stub.state.calls, 3, `grower output:\n${first.stdout}${first.stderr}`);
    const saved = JSON.parse(fs.readFileSync(f.ledger, 'utf8'));
    assert.equal(saved.spent, 3 * NEURONS_PER_CALL);
    assert.ok(saved.spent >= 120, 'the cap must be reached');
    assert.ok(
      saved.spent <= 120 + NEURONS_PER_CALL,
      `overshoot must stay within one call, spent ${saved.spent}`,
    );
    assert.match(first.stdout, /daily neurons: 150\.0 of 120 used, 0\.0 left today\./);

    // A second run shares the ledger and refuses to spend past the cap.
    const callsBefore = stub.state.calls;
    const second = await runGrow([...MEASURE, '--max-requests', '10', '--max-neurons', '120'], f.env(stub));
    assert.equal(second.code, 3);
    assert.equal(stub.state.calls, callsBefore, 'an exhausted ledger must not call the API');
    assert.match(second.stdout, /already spent today: 150\.0 of 120 neurons/);
  } finally {
    stub.server.close();
    f.cleanup();
  }
});

test('workers-ai defaults to the 10,000-neuron daily allocation', async () => {
  const stub = await startStub();
  const f = fixture();
  try {
    const run = await runGrow([...MEASURE, '--max-requests', '1'], f.env(stub));
    assert.equal(run.code, 0, run.stderr || run.stdout);
    assert.match(run.stdout, /neuron budget 10000 \(0\.0 used today, 10000\.0 left\)/);
    assert.equal(stub.state.calls, 1);

    const saved = JSON.parse(fs.readFileSync(f.ledger, 'utf8'));
    assert.equal(saved.spent, NEURONS_PER_CALL);
    assert.equal(saved.runs, 1);
    assert.match(saved.date, /^\d{4}-\d{2}-\d{2}$/);
  } finally {
    stub.server.close();
    f.cleanup();
  }
});

test('a run that crosses UTC midnight charges the new day and its file', async () => {
  const f = fixture();
  const clock = path.join(f.dir, 'clock.txt');
  fs.writeFileSync(clock, '2026-11-21T23:59:30.000Z\n');
  const ledgerDir = path.join(f.dir, 'ledgers');
  fs.mkdirSync(ledgerDir);
  // The second response arrives after midnight, while the run is still going.
  const stub = await startStub((state) => {
    if (state.calls === 2) fs.writeFileSync(clock, '2026-11-22T00:00:30.000Z\n');
  });
  try {
    const env = {
      ...f.env(stub),
      KILN_NEURON_LEDGER: ledgerDir,
      KILN_NEURON_CLOCK_FILE: clock,
    };
    const run = await runGrow([...MEASURE, '--max-requests', '2', '--max-neurons', '500'], env);
    assert.equal(run.code, 0, run.stderr || run.stdout);
    assert.equal(stub.state.calls, 2);

    const yesterday = JSON.parse(
      fs.readFileSync(path.join(ledgerDir, 'neurons-2026-11-21.json'), 'utf8'),
    );
    assert.equal(yesterday.date, '2026-11-21');
    assert.equal(yesterday.spent, NEURONS_PER_CALL);

    const today = JSON.parse(fs.readFileSync(path.join(ledgerDir, 'neurons-2026-11-22.json'), 'utf8'));
    assert.equal(today.date, '2026-11-22');
    assert.equal(today.spent, NEURONS_PER_CALL, 'pre-midnight spend must not move to the new file');
    assert.equal(today.runs, 1);
    assert.match(run.stdout, /daily neurons: 50\.0 of 500 used/);

    // A later run on the new day must see that spend, not a fresh allocation.
    const callsBefore = stub.state.calls;
    const next = await runGrow([...MEASURE, '--max-requests', '1', '--max-neurons', '50'], env);
    assert.equal(next.code, 3);
    assert.equal(stub.state.calls, callsBefore);
    assert.match(next.stdout, /already spent today: 50\.0 of 50 neurons/);
  } finally {
    stub.server.close();
    f.cleanup();
  }
});

test('--max-neurons 0 removes the cap and writes no ledger', async () => {
  const stub = await startStub();
  const f = fixture();
  try {
    const run = await runGrow([...MEASURE, '--max-requests', '1', '--max-neurons', '0'], f.env(stub));
    assert.equal(run.code, 0, run.stderr || run.stdout);
    assert.equal(stub.state.calls, 1);
    assert.doesNotMatch(run.stdout, /neuron budget/);
    assert.equal(fs.existsSync(f.ledger), false, 'a paid run must not create a daily ledger');
  } finally {
    stub.server.close();
    f.cleanup();
  }
});
