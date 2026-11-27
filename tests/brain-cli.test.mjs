import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * End-to-end CLI check: the runtime must be reachable from the documented
 * entry point, not only from a unit test. This exercises plan -> apply ->
 * verify -> synthesize through `agent/cli.mjs` with the dry-run adapter, a
 * persisted trace, and no checkpoints (so it does not depend on git).
 */

const CLI = path.join(import.meta.dirname, '..', 'agent', 'cli.mjs');
const ROOT = path.join(import.meta.dirname, '..');

function tempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-cli-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'smoke',
      private: true,
      scripts: { build: 'node -e "process.exit(0)"' },
    }),
  );
  fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(
    path.join(dir, 'turns.json'),
    JSON.stringify({
      brief: 'Add the b module next to src/a.ts',
      planner: `<kiln_blueprint>${JSON.stringify({
        goal: 'Add src/b.ts',
        acceptance: ['src/b.ts exists'],
        files: [{ path: 'src/b.ts', action: 'create', why: 'new module' }],
        contracts: [],
        dependencies: { add: [], remove: [] },
      })}</kiln_blueprint>`,
      builder: '<file_write path="src/b.ts">export const b = 1;</file_write>',
    }),
  );
  return dir;
}

test('the CLI runs the cognitive loop end to end and writes a trace', () => {
  const dir = tempProject();
  try {
    const tracePath = path.join(dir, 'trace.jsonl');
    const run = spawnSync(
      process.execPath,
      [
        CLI,
        'run',
        dir,
        '--adapter',
        'dry-run',
        '--turns',
        path.join(dir, 'turns.json'),
        '--trace',
        tracePath,
        '--no-checkpoints',
      ],
      { cwd: ROOT, encoding: 'utf8', timeout: 120_000 },
    );

    const output = `${run.stdout || ''}\n${run.stderr || ''}`;
    assert.equal(run.status, 0, output);
    assert.match(output, /states: perceive -> route -> recall -> plan -> execute -> verify -> synthesize -> done/);
    assert.match(output, /Applied and locally checked: Add src\/b\.ts/);
    assert.match(output, /^builder: fast$/m, 'the default run records the fast builder');
    assert.match(output, /build passed/);
    assert.match(output, /browser QA was not run/, 'the report states what was not checked');
    assert.equal(fs.readFileSync(path.join(dir, 'src', 'b.ts'), 'utf8'), 'export const b = 1;');

    const trace = fs.readFileSync(tracePath, 'utf8').trim().split('\n');
    assert.ok(trace.length >= 5);
    const types = trace.map((line) => JSON.parse(line).type);
    for (const type of ['perception', 'route', 'plan', 'apply', 'synthesis']) {
      assert.ok(types.includes(type), `trace records ${type}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI only opts into the strong builder with --strong-builder', () => {
  function deepRun(extra = []) {
    const dir = tempProject();
    try {
      const run = spawnSync(
        process.execPath,
        [
          CLI,
          'run',
          dir,
          '--adapter',
          'dry-run',
          '--turns',
          path.join(dir, 'turns.json'),
          '--effort',
          'deep',
          '--no-checkpoints',
          ...extra,
        ],
        { cwd: ROOT, encoding: 'utf8', timeout: 120_000 },
      );
      const output = `${run.stdout || ''}\n${run.stderr || ''}`;
      const resultLine = output.split(/\r?\n/).find((line) => line.startsWith('result: '));
      return { run, output, result: resultLine ? JSON.parse(resultLine.slice('result: '.length)) : null };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  const plain = deepRun();
  assert.equal(plain.run.status, 0, plain.output);
  assert.match(plain.output, /^builder: fast$/m);
  assert.deepEqual(plain.result.builtBy, ['fast']);

  const strong = deepRun(['--strong-builder']);
  assert.equal(strong.run.status, 0, strong.output);
  assert.match(strong.output, /^builder: strong$/m);
  assert.deepEqual(strong.result.builtBy, ['strong']);
});

test('the CLI validates UI QA controls before running anything', () => {
  const dir = tempProject();
  try {
    for (const args of [
      ['--viewports', 'desktop,watch'],
      ['--visual-threshold', '12'],
      ['--interaction-limit', '-1'],
    ]) {
      const run = spawnSync(
        process.execPath,
        [
          CLI,
          'run',
          dir,
          '--adapter',
          'dry-run',
          '--turns',
          path.join(dir, 'turns.json'),
          '--no-checkpoints',
          ...args,
        ],
        { cwd: ROOT, encoding: 'utf8', timeout: 120_000 },
      );
      assert.equal(run.status, 2, `${args.join(' ')}: ${run.stdout}\n${run.stderr}`);
      assert.match(`${run.stdout || ''}${run.stderr || ''}`, /viewports|visual-threshold|interaction-limit/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI refuses a plan that names a missing file before it builds', () => {
  const dir = tempProject();
  try {
    const tracePath = path.join(dir, 'rejected.jsonl');
    fs.writeFileSync(
      path.join(dir, 'turns.json'),
      JSON.stringify({
        brief: 'Modify the missing checkout module',
        planner: `<kiln_blueprint>${JSON.stringify({
          goal: 'Update src/missing.ts',
          acceptance: ['the module changes'],
          files: [{ path: 'src/missing.ts', action: 'modify', why: 'not in the tree' }],
          contracts: [],
          dependencies: { add: [], remove: [] },
        })}</kiln_blueprint>`,
        // Must never run: pre-flight rejects the plan before execution.
        builder: '<file_write path="src/should-not-exist.ts">export const nope = 1;</file_write>',
      }),
    );

    const run = spawnSync(
      process.execPath,
      [
        CLI,
        'run',
        dir,
        '--adapter',
        'dry-run',
        '--turns',
        path.join(dir, 'turns.json'),
        '--trace',
        tracePath,
        '--no-checkpoints',
      ],
      { cwd: ROOT, encoding: 'utf8', timeout: 120_000 },
    );

    const output = `${run.stdout || ''}\n${run.stderr || ''}`;
    assert.equal(run.status, 1, output);
    assert.match(output, /Not verified: Modify the missing checkout module/);
    assert.doesNotMatch(output, /Applied and locally checked/, 'nothing was built or applied');

    const trace = fs
      .readFileSync(tracePath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const rejection = trace.find((event) => event.type === 'plan-rejected');
    assert.ok(rejection, 'the trace records the workspace pre-flight rejection');
    assert.equal(rejection.data.issues[0].code, 'PLAN_FILE_MISSING');
    assert.equal(rejection.data.issues[0].file, 'src/missing.ts');
    assert.equal(
      trace.some((event) => event.type === 'apply'),
      false,
      'a rejected plan must not reach execution',
    );
    assert.equal(fs.existsSync(path.join(dir, 'src', 'should-not-exist.ts')), false);
    assert.equal(fs.readFileSync(path.join(dir, 'src', 'a.ts'), 'utf8'), 'export const a = 1;\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI reports a rewrite that drops an export as a regression diagnostic', () => {
  const dir = tempProject();
  try {
    fs.writeFileSync(
      path.join(dir, 'src', 'a.ts'),
      'export const a = 1;\nexport const keep = 2;\n',
    );
    const rewrite = `<file_patch path="src/a.ts">
<<<<<<< SEARCH
export const a = 1;
export const keep = 2;
=======
export const keep = 2;
>>>>>>> REPLACE
</file_patch>`;
    fs.writeFileSync(
      path.join(dir, 'turns.json'),
      JSON.stringify({
        brief: 'Refactor src/a.ts and keep the rest of its exports',
        planner: `<kiln_blueprint>${JSON.stringify({
          goal: 'Refactor src/a.ts',
          acceptance: ['src/a.ts still exports its public surface'],
          files: [{ path: 'src/a.ts', action: 'modify', why: 'refactor the module' }],
          contracts: [],
          dependencies: { add: [], remove: [] },
        })}</kiln_blueprint>`,
        builder: rewrite,
        // The debugger repeats the same lossy rewrite, so the run cannot
        // quietly pass: the dropped export has to stay visible in the report.
        debugger: rewrite,
      }),
    );

    const run = spawnSync(
      process.execPath,
      [
        CLI,
        'run',
        dir,
        '--adapter',
        'dry-run',
        '--turns',
        path.join(dir, 'turns.json'),
        '--no-checkpoints',
      ],
      { cwd: ROOT, encoding: 'utf8', timeout: 120_000 },
    );

    const output = `${run.stdout || ''}\n${run.stderr || ''}`;
    assert.equal(run.status, 1, output);
    assert.match(output, /REGRESSION_DROPPED_EXPORT/);
    assert.match(output, /rewrite dropped a from src\/a\.ts/);
    assert.match(output, /Blocked by/);

    const resultLine = output.split(/\r?\n/).find((line) => line.startsWith('result: '));
    assert.ok(resultLine, output);
    const result = JSON.parse(resultLine.slice('result: '.length));
    assert.equal(result.ok, false);
    assert.ok(result.states.includes('verify'), 'acceptance ran against the rewritten file');
    assert.equal(result.states.includes('done'), false);
    assert.doesNotMatch(
      fs.readFileSync(path.join(dir, 'src', 'a.ts'), 'utf8'),
      /export const a\b/,
      'the lossy rewrite is what the report is judging',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI rejects an unknown effort before running anything', () => {
  const dir = tempProject();
  try {
    const run = spawnSync(
      process.execPath,
      [CLI, 'run', dir, '--adapter', 'dry-run', '--turns', path.join(dir, 'turns.json'), '--effort', 'turbo'],
      { cwd: ROOT, encoding: 'utf8', timeout: 30_000 },
    );
    assert.equal(run.status, 2);
    assert.match(`${run.stdout}${run.stderr}`, /--effort must be fast, standard or deep/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
