import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { evaluateChecks, runSuite } from '../eval/run-baseline.mjs';
import { classifyReport, validateMeasuredReport } from '../scripts/eval-measured-check.mjs';

test('evaluateChecks scores includes, groups and forbidden phrases', () => {
  assert.equal(evaluateChecks('Hello Kiln', { non_empty: true }).passed, true);
  assert.equal(evaluateChecks('', { non_empty: true }).passed, false);
  assert.equal(evaluateChecks('The capital is Reykjavik.', { must_include_any: ['reykjavik'] }).passed, true);
  assert.equal(evaluateChecks('I do not know', { must_include_any: ['reykjavik'] }).passed, false);
  assert.equal(
    evaluateChecks('2 + 2 = 4', { must_include_all: ['2', '4'], must_not_include: ['5'] }).passed,
    true,
  );
  assert.equal(evaluateChecks('2 + 2 = 5', { must_include_all: ['4'] }).passed, false);
  assert.equal(
    evaluateChecks('the answer is seven', { must_include_groups: [['seven', '7']] }).passed,
    true,
  );
  assert.equal(
    evaluateChecks('I cannot verify that here', { must_not_include: ['cannot verify'] }).passed,
    false,
  );
});

function temporarySuite() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-eval-'));
  const file = path.join(dir, 'suite.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      name: 'kiln-test-suite',
      tasks: [
        { id: 'chat', category: 'chat', messages: [{ role: 'user', content: 'hello' }], checks: { must_include_any: ['hello'] } },
        { id: 'math', category: 'math', messages: [{ role: 'user', content: '2+2?' }], checks: { must_include_any: ['4'] } },
        { id: 'multi', category: 'multi', messages: [{ role: 'user', content: 'remember blue' }], turns: ['what colour?'], checks: { must_include_any: ['blue'] } },
      ],
    }),
  );
  return { dir, file };
}

test('runSuite measures a passing suite through an injected local runtime', async () => {
  const { dir, file } = temporarySuite();
  const fetchImpl = async (url, options) => {
    if (String(url).endsWith('/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'kiln-local' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const body = JSON.parse(options.body);
    const last = body.messages[body.messages.length - 1].content;
    const answer = /2\+2/.test(last) ? '4' : /colour/.test(last) ? 'blue' : 'hello';
    return new Response(
      JSON.stringify({ model: 'kiln-local', choices: [{ message: { content: answer }, finish_reason: 'stop' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const report = await runSuite({ suitePath: file, fetchImpl, env: { KILN_RUNTIME_URL: 'http://127.0.0.1:18080/v1' } });
  assert.equal(report.status, 'measured');
  assert.equal(report.tasks, 3);
  assert.equal(report.passed, 3);
  assert.equal(report.overall, 1);
  assert.equal(report.model, 'kiln-local');
  assert.deepEqual(report.by_category, {
    chat: { passed: 1, total: 1 },
    math: { passed: 1, total: 1 },
    multi: { passed: 1, total: 1 },
  });
  assert.match(report.suite_sha256, /^[0-9a-f]{64}$/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runSuite records failures without inventing a pass', async () => {
  const { dir, file } = temporarySuite();
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'kiln-local' }] }), { status: 200 });
    }
    return new Response(
      JSON.stringify({ model: 'kiln-local', choices: [{ message: { content: 'wrong' }, finish_reason: 'stop' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const report = await runSuite({ suitePath: file, fetchImpl, env: {} });
  assert.equal(report.status, 'measured');
  assert.equal(report.passed, 0);
  assert.equal(report.overall, 0);
  assert.ok(report.results.every((entry) => entry.passed === false && entry.failures.length > 0));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runSuite records not_run when the local runtime is unreachable', async () => {
  const { dir, file } = temporarySuite();
  const report = await runSuite({
    suitePath: file,
    env: {},
    fetchImpl: async () => {
      throw new TypeError('fetch failed');
    },
  });
  assert.equal(report.status, 'not_run');
  assert.equal(report.overall, null);
  assert.equal(report.reason, 'runtime_unreachable');
  assert.equal(report.results.length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('measured gate accepts a real measured report and rejects invented or partial scores', async () => {
  const { dir, file } = temporarySuite();
  const fetchImpl = async (url, options) => {
    if (String(url).endsWith('/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'kiln-local' }] }), { status: 200 });
    }
    const body = JSON.parse(options.body);
    const last = body.messages[body.messages.length - 1].content;
    const answer = /2\+2/.test(last) ? '4' : /colour/.test(last) ? 'blue' : 'hello';
    return new Response(
      JSON.stringify({ model: 'kiln-local', choices: [{ message: { content: answer }, finish_reason: 'stop' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const report = await runSuite({ suitePath: file, fetchImpl, env: {} });
  assert.deepEqual(validateMeasuredReport(report, { suitePath: file }), []);

  const wrongHash = { ...report, suite_sha256: '0'.repeat(64) };
  assert.ok(validateMeasuredReport(wrongHash, { suitePath: file }).some((p) => /suite_sha256/.test(p)));
  const partial = { ...report, results: report.results.slice(0, 2), tasks: 3 };
  assert.ok(validateMeasuredReport(partial, { suitePath: file }).some((p) => /results 2 != tasks 3/.test(p)));
  const invented = { ...report, passed: 2, overall: 1 };
  assert.ok(validateMeasuredReport(invented, { suitePath: file }).some((p) => /passed 2 != counted 3/.test(p)));
  const noEvidence = { ...report, results: report.results.map((r) => ({ ...r, reply: '' })) };
  assert.ok(validateMeasuredReport(noEvidence, { suitePath: file }).some((p) => /empty reply/.test(p)));
  const notRun = { status: 'not_run', reason: 'runtime_unreachable', model: 'kiln-v0.0.2-base', suite: 'kiln-test-suite', suite_sha256: report.suite_sha256, tasks: 3, overall: null, by_category: {}, results: [] };
  assert.ok(validateMeasuredReport(notRun, { suitePath: file }).some((p) => /not "measured"/.test(p)));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('report classification distinguishes not_run, blocked, measured, passed and failed', () => {
  assert.equal(classifyReport({ status: 'not_run' }), 'not_run');
  assert.equal(classifyReport({ status: 'blocked', reason: 'no runtime' }), 'blocked');
  assert.equal(classifyReport({ status: 'measured' }), 'measured');
  assert.equal(classifyReport({ status: 'measured', gate_passed: true }), 'passed');
  assert.equal(classifyReport({ status: 'measured', gate_passed: false }), 'failed');
  assert.equal(classifyReport(null), 'failed');
});

test('the frozen baseline suite is well formed', () => {
  const suite = JSON.parse(fs.readFileSync('eval/baseline-suite.json', 'utf8'));
  assert.equal(suite.name, 'kiln-baseline-v1');
  assert.ok(suite.tasks.length >= 20);
  const ids = new Set();
  for (const task of suite.tasks) {
    assert.ok(task.id && !ids.has(task.id), `duplicate or missing id: ${task.id}`);
    ids.add(task.id);
    assert.ok(task.category && task.checks, `task ${task.id} needs category and checks`);
    assert.ok(Array.isArray(task.messages) || Array.isArray(task.turns), `task ${task.id} needs input`);
  }
});
