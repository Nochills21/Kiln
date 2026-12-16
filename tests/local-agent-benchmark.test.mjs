import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseBenchmarkTestCounts,
  parseModelList,
  runLocalAgentBenchmark,
  summarizeBenchmarkRows,
  validateBenchmarkSuite,
} from '../agent/benchmark/local-agent.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-local-benchmark-tests-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('benchmark model list trims and deduplicates model ids', () => {
  assert.deepEqual(parseModelList(' qwen-fast, qwen-strong,qwen-fast '), ['qwen-fast', 'qwen-strong']);
  assert.throws(() => parseModelList(' , , '), /at least one local model/);
  assert.throws(() => parseModelList(Array.from({ length: 13 }, (_, index) => `model-${index}`)), /at most 12/);
});

test('benchmark suite validates task ids, fixture paths and test file membership', () => {
  const valid = {
    version: 1,
    tasks: [{
      id: 'sample-task',
      brief: 'Make the sample function return the expected value.',
      testFile: 'tests/sample.test.mjs',
      files: {
        'src/sample.mjs': 'export const sample = 1;',
        'tests/sample.test.mjs': 'import test from "node:test";',
      },
    }],
  };
  assert.equal(validateBenchmarkSuite(valid).tasks.length, 1);
  assert.throws(() => validateBenchmarkSuite({
    ...valid,
    tasks: [{ ...valid.tasks[0], files: { '../escape.mjs': 'unsafe', 'tests/sample.test.mjs': '' } }],
  }), /unsafe path/);
  assert.throws(() => validateBenchmarkSuite({
    ...valid,
    tasks: [{ ...valid.tasks[0], testFile: 'missing.test.mjs' }],
  }), /must name one of its fixture files/);
  const windowsTraversal = '..' + String.fromCharCode(92) + 'escape.mjs';
  assert.throws(() => validateBenchmarkSuite({
    ...valid,
    tasks: [{ ...valid.tasks[0], files: { [windowsTraversal]: 'unsafe' } }],
  }), /unsafe path/);
  assert.throws(() => validateBenchmarkSuite({
    ...valid,
    tasks: [valid.tasks[0], valid.tasks[0]],
  }), /duplicate id/);
});

test('benchmark summary ranks successful models then reports latency and call cost', () => {
  const summary = summarizeBenchmarkRows([
    { model: 'slow', ok: false, durationMs: 9000, modelCalls: 4 },
    { model: 'fast', ok: true, durationMs: 3000, modelCalls: 3 },
    { model: 'fast', ok: true, durationMs: 5000, modelCalls: 5 },
  ]);
  assert.deepEqual(summary.map((entry) => entry.model), ['fast', 'slow']);
  assert.equal(summary[0].successRate, 1);
  assert.equal(summary[0].medianDurationMs, 3000);
  assert.equal(summary[0].averageModelCalls, 4);
  assert.equal(summary[1].successRate, 0);
});

test('benchmark runs the real Kiln orchestration loop in a fresh fixture without a server', async () => {
  const suite = {
    version: 1,
    tasks: [{
      id: 'greeting-change',
      brief: 'Update the greeting function to return Hello, Kiln! and keep its exported name.',
      effort: 'fast',
      maxAttempts: 1,
      maxModelCalls: 6,
      testFile: 'tests/greeting.test.mjs',
      files: {
        'src/greeting.mjs': "export function greeting() {\n  return 'hello';\n}\n",
        'tests/greeting.test.mjs': [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { greeting } from '../src/greeting.mjs';",
          "test('greeting returns the benchmark contract', () => {",
          "  assert.equal(greeting(), 'Hello, Kiln!');",
          '});',
          '',
        ].join('\n'),
      },
    }],
  };
  const blueprint = {
    goal: 'Update the exported greeting function.',
    acceptance: ['greeting returns Hello, Kiln!'],
    files: [{ path: 'src/greeting.mjs', action: 'modify', why: 'change the greeting result' }],
    contracts: [],
    dependencies: { add: [], remove: [] },
  };
  const planText = `<kiln_blueprint>${JSON.stringify(blueprint)}</kiln_blueprint>`;
  const buildText = [
    '<file_patch path="src/greeting.mjs">',
    '<<<<<<< SEARCH',
    "  return 'hello';",
    '=======',
    "  return 'Hello, Kiln!';",
    '>>>>>>> REPLACE',
    '</file_patch>',
  ].join('\n');
  let adapterConfig;
  const report = await runLocalAgentBenchmark({
    models: ['fixture-local-model'],
    suite,
    workspaceParent: TMP,
    outputFile: path.join(TMP, 'reports', 'latest.json'),
    timeoutMs: 5_000,
    createAdapters: (options) => {
      adapterConfig = options;
      return {
        planner: async () => ({ text: planText, model: 'fixture-local-model', tier: 'fast' }),
        builder: async () => ({ text: buildText, model: 'fixture-local-model', tier: 'fast' }),
        debugger: async () => ({ text: buildText, model: 'fixture-local-model', tier: 'fast' }),
      };
    },
  });

  assert.equal(adapterConfig.mode, 'local');
  assert.equal(adapterConfig.env.KILN_LOCAL_FAST_MODEL, 'fixture-local-model');
  assert.equal(adapterConfig.env.KILN_LOCAL_STRONG_MODEL, 'fixture-local-model');
  assert.equal(report.results.length, 1);
  assert.equal(report.results[0].ok, true, report.results[0].reason || report.results[0].error);
  assert.ok(report.results[0].modelCalls >= 2);
  assert.equal(report.results[0].verification[0].name, 'benchmark-tests');
  assert.equal(report.results[0].verification[0].ok, true);
  assert.deepEqual(
    parseBenchmarkTestCounts(['TAP version 13', '# tests 1', '# pass 1', '# fail 0'].join(String.fromCharCode(10))),
    { tests: 1, passed: 1, failed: 0 },
  );
  assert.deepEqual(
    parseBenchmarkTestCounts(['ℹ tests 2', 'ℹ pass 2', 'ℹ fail 0'].join(String.fromCharCode(10))),
    { tests: 2, passed: 2, failed: 0 },
  );
  assert.ok(report.results[0].filesChanged.includes('src/greeting.mjs'));
  assert.equal(report.summary[0].successRate, 1);
  const saved = JSON.parse(fs.readFileSync(path.join(TMP, 'reports', 'latest.json'), 'utf8'));
  assert.equal(saved.inference.hostedFallback, false);
});
