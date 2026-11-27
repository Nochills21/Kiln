import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  ShadowCheckpointManager,
} from '../src/core/verification/shadow-checkpoint.mjs';
import {
  StaticVerificationGate,
} from '../src/core/verification/static-verification.mjs';
import { createOrchestrator } from '../agent/orchestrator.mjs';

// These tests assert diagnostics, not latency. The product's interactive
// default is 1.5s, but tsc startup can exceed that when the full suite runs in
// parallel (and on slower CI runners), which silently skips tsc. Give every
// correctness test a budget that cannot be consumed by scheduling noise.
const STATIC_BUDGET_MS = 30_000;

const TMP = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-verification-'));

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function project(files) {
  const dir = fs.mkdtempSync(path.join(TMP, 'p-'));
  for (const [relative, body] of Object.entries(files)) {
    const absolute = path.join(dir, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, body);
  }
  return dir;
}

function fakeEslint(dir, messages) {
  const binDir = path.join(dir, 'node_modules', '.bin');
  fs.mkdirSync(binDir, { recursive: true });
  const script = path.join(dir, 'node_modules', 'fake-eslint.js');
  fs.writeFileSync(
    script,
    `process.stdout.write(${JSON.stringify(
      JSON.stringify([{ filePath: 'src/app.js', messages }]),
    )});\nprocess.exit(1);\n`,
  );
  if (process.platform === 'win32') {
    fs.writeFileSync(
      path.join(binDir, 'eslint.cmd'),
      `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`,
    );
  } else {
    const binary = path.join(binDir, 'eslint');
    fs.writeFileSync(binary, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    fs.chmodSync(binary, 0o755);
  }
  fs.writeFileSync(path.join(dir, 'eslint.config.js'), 'export default [];\n');
}

function fakeLinter(dir, name, payload) {
  const binDir = path.join(dir, 'node_modules', '.bin');
  fs.mkdirSync(binDir, { recursive: true });
  const script = path.join(dir, 'node_modules', `fake-${name}.js`);
  fs.writeFileSync(
    script,
    `process.stdout.write(${JSON.stringify(JSON.stringify(payload))});\nprocess.exit(1);\n`,
  );
  if (process.platform === 'win32') {
    fs.writeFileSync(
      path.join(binDir, `${name}.cmd`),
      `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`,
    );
  } else {
    const binary = path.join(binDir, name);
    fs.writeFileSync(binary, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    fs.chmodSync(binary, 0o755);
  }
}

test('shadow checkpoints are isolated, filtered, diffable and restorable', () => {
  const dir = project({
    'README.md': 'first\n',
    'src/app.js': 'export const state = "one";\n',
    '.env': 'SECRET=1\n',
    '.git/HEAD': 'ref: refs/heads/main\n',
    '.git/index': 'user-index-sentinel\n',
    '.git/refs/heads/main': 'user-head-sentinel\n',
    '.git/refs/stash': 'user-stash-sentinel\n',
  });
  const userGitBefore = Object.fromEntries(
    ['HEAD', 'index', 'refs/heads/main', 'refs/stash'].map((file) => [
      file,
      fs.readFileSync(path.join(dir, '.git', file), 'utf8'),
    ]),
  );
  fs.writeFileSync(path.join(dir, 'large.bin'), Buffer.alloc(5 * 1024 * 1024 + 1, 1));

  const checkpoints = new ShadowCheckpointManager({ workspaceRoot: dir, maxDiffChars: 500 });
  checkpoints.initialize();

  const exclude = fs.readFileSync(path.join(dir, '.kiln', 'shadow-git', 'info', 'exclude'), 'utf8');
  assert.match(exclude, /^\.kiln\/$/m);
  assert.match(exclude, /^\.git\/$/m);
  assert.match(exclude, /^node_modules\/$/m);
  assert.match(exclude, /^\.env\.\*$/m);

  const before = checkpoints.checkpoint({ turnId: 'turn-1', label: 'Before: add auth' });
  assert.match(before.id, /^cp_\d+_[a-f0-9]{6}$/);
  assert.equal(before.turnId, 'turn-1');
  assert.equal(before.label, 'Before: add auth');
  assert.equal(before.filesChangedCount, 2, JSON.stringify(before));
  assert.match(before.commitSha, /^[a-f0-9]{40}$/);
  assert.match(before.treeSha, /^[a-f0-9]{40}$/);

  const trackedAfterFirst = checkpoints.trackedFiles();
  assert.ok(trackedAfterFirst.includes('README.md'));
  assert.ok(trackedAfterFirst.includes('src/app.js'));
  assert.equal(trackedAfterFirst.includes('.env'), false, 'secrets are never staged');
  assert.equal(trackedAfterFirst.includes('large.bin'), false, 'large assets are never staged');
  assert.equal(trackedAfterFirst.some((file) => file.startsWith('.git/')), false);

  fs.writeFileSync(path.join(dir, 'src/app.js'), 'export const state = "two";\nexport const extra = true;\n');
  fs.writeFileSync(path.join(dir, 'src/new.js'), 'export const created = true;\n');
  fs.writeFileSync(
    path.join(dir, 'src/big.js'),
    Array.from({ length: 120 }, (_, index) => `export const value${index} = ${index};\n`).join(''),
  );
  fs.rmSync(path.join(dir, 'README.md'));
  const after = checkpoints.checkpoint({ turnId: 'turn-1', label: 'After verify' });

  const diff = checkpoints.diffTurn({ turnId: 'turn-1', baseCheckpointId: before.id, maxDiffChars: 500 });
  assert.equal(
    checkpoints.getTurnDiff({ turnId: 'turn-1', baseCheckpointId: before.id, maxDiffChars: 500 }),
    diff.unifiedDiff,
  );
  assert.equal(diff.truncated, true);
  assert.match(diff.unifiedDiff, /turn diff truncated/);
  assert.deepEqual(
    diff.changedFiles.map(({ path: file, status }) => ({ path: file, status })),
    [
      { path: 'README.md', status: 'deleted' },
      { path: 'src/app.js', status: 'modified' },
      { path: 'src/big.js', status: 'added' },
      { path: 'src/new.js', status: 'added' },
    ],
  );
  const appChange = diff.changedFiles.find((file) => file.path === 'src/app.js');
  assert.equal(appChange.insertions, 2);
  assert.equal(appChange.deletions, 1);

  checkpoints.restore(before.id);
  assert.equal(fs.readFileSync(path.join(dir, 'src/app.js'), 'utf8'), 'export const state = "one";\n');
  assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), 'first\n');
  assert.equal(fs.existsSync(path.join(dir, 'src/new.js')), false);
  assert.equal(fs.existsSync(path.join(dir, 'large.bin')), true, 'unmanaged large assets survive restore');
  assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'SECRET=1\n');

  for (const [file, expected] of Object.entries(userGitBefore)) {
    assert.equal(fs.readFileSync(path.join(dir, '.git', file), 'utf8'), expected, `user .git/${file} is untouched`);
  }
  assert.ok(after.commitSha);
});

test('the static gate catches syntax and missing imports without the browser', () => {
  const dir = project({
    'package.json': JSON.stringify({ type: 'module' }),
    'src/good.js': "import './present.js';\nexport const ok = true;\n",
    'src/present.js': 'export const present = true;\n',
    'src/bad.js': "import './missing.js';\nexport const bad = true;\n",
    'src/syntax.js': 'export const broken = ;\n',
    'src/comment.js': '// import "./not-real.js";\nexport const comment = true;\n',
    'src/css.js': "import './styles.css';\nexport const styled = true;\n",
    'src/styles.css': 'body { color: black; }\n',
  });
  const gate = new StaticVerificationGate({ root: dir, budgetMs: STATIC_BUDGET_MS, typecheck: false });
  const result = gate.check({
    files: ['src/bad.js', 'src/comment.js', 'src/css.js', 'src/syntax.js'],
  });

  assert.equal(result.passed, false);
  assert.ok(
    result.diagnostics.some(
      (entry) => /^TS(?:2307|2882)$/.test(entry.code) && entry.file === 'src/bad.js' && entry.tool === 'tsc',
    ),
    JSON.stringify(result.diagnostics),
  );
  assert.ok(
    result.diagnostics.some(
      (entry) => entry.code.startsWith('TS') && entry.file === 'src/syntax.js' && entry.tool === 'tsc',
    ),
    JSON.stringify(result.diagnostics),
  );
  assert.equal(
    result.diagnostics.some((entry) => entry.file === 'src/comment.js'),
    false,
    'an import example inside a comment is not a missing module',
  );
  assert.equal(
    result.diagnostics.some((entry) => entry.file === 'src/css.js'),
    false,
    'a stylesheet import is not a missing module',
  );
  assert.ok(result.diagnostics.length <= 15);
  assert.ok(result.totalRawErrors >= 2);
  assert.match(result.formattedPromptBlock, /Static verification failed/);
  assert.ok(result.skippedTools.some((entry) => entry.tool === 'tsc' && /tsconfig|typecheck/.test(entry.reason)));
});

test('the orchestrator skips the expensive verifier on a fast static failure and emits the diff timeline', async () => {
  const dir = project({ 'src/a.js': 'export const a = 1;\n' });
  const gate = new StaticVerificationGate({ root: dir, budgetMs: STATIC_BUDGET_MS, typecheck: false });
  const checkpoints = new ShadowCheckpointManager({ workspaceRoot: dir });
  const events = [];
  let verifyCalls = 0;
  let debuggerContext = null;
  const blueprint = `<kiln_blueprint>${JSON.stringify({
    goal: 'Add a helper import',
    acceptance: ['the import resolves'],
    files: [{ path: 'src/a.js', action: 'modify' }],
    contracts: [],
    dependencies: { add: [], remove: [] },
  })}</kiln_blueprint>`;

  const run = await createOrchestrator({
    root: dir,
    planner: () => blueprint,
    builder: () => `<file_patch path="src/a.js">
<<<<<<< SEARCH
export const a = 1;
=======
import './missing.js';
export const a = 1;
>>>>>>> REPLACE
</file_patch>`,
    debugger: (context) => {
      debuggerContext = context;
      return '<file_write path="src/missing.js">export const missing = true;</file_write>';
    },
    verify: () => {
      verifyCalls += 1;
      return { ok: true, configured: 1, stages: [{ name: 'build', ok: true, diagnostics: [] }] };
    },
    staticGate: (context) => gate.check(context),
    checkpoint: (label, info) => checkpoints.checkpoint({ turnId: info.turnId, label }),
    turnDiff: (context) => checkpoints.diffTurn(context),
    onEvent: (event) => events.push(event),
    maxAttempts: 1,
  }).run('Add a helper import');

  assert.equal(run.ok, true);
  assert.equal(verifyCalls, 1, 'the expensive verifier only ran after the static gate passed');
  assert.equal(run.verifications.length, 2);
  assert.equal(run.verifications[0].verification.ok, false);
  assert.equal(run.verifications[1].verification.ok, true);
  const staticFailure = events.find((event) => event.type === 'static-verify' && event.ok === false);
  assert.ok(staticFailure, JSON.stringify(events));
  assert.equal(staticFailure.status, 'FAILED');
  assert.ok(events.some((event) => event.type === 'turn-diff' && event.changedFiles.length === 2));
  assert.ok(run.turnDiff.unifiedDiff.includes('missing.js'));
  assert.match(debuggerContext.turnDiff, /missing\.js/, 'the bounded diff reached the debugger');
  assert.match(debuggerContext.staticFeedback, /TS(?:2307|2882)/, 'the formatted static block reached the debugger');
  assert.ok(run.checkpoints.before.commitSha, 'the shadow checkpoint is the turn base');
});

test('an incomplete static result still runs the full verifier', async () => {
  const dir = project({
    'src/a.js': 'export const a = 1;\n',
    'src/b.js': 'export const b = 1;\n',
  });
  const gate = new StaticVerificationGate({ root: dir, maxFiles: 1, budgetMs: STATIC_BUDGET_MS, typecheck: false });
  const events = [];
  let verifyCalls = 0;
  const blueprint = `<kiln_blueprint>${JSON.stringify({
    goal: 'Change two files',
    acceptance: ['both files change'],
    files: [
      { path: 'src/a.js', action: 'modify' },
      { path: 'src/b.js', action: 'modify' },
    ],
    contracts: [],
    dependencies: { add: [], remove: [] },
  })}</kiln_blueprint>`;

  const run = await createOrchestrator({
    root: dir,
    planner: () => blueprint,
    builder: () => `<file_patch path="src/a.js">
<<<<<<< SEARCH
export const a = 1;
=======
export const a = 2;
>>>>>>> REPLACE
</file_patch>
<file_patch path="src/b.js">
<<<<<<< SEARCH
export const b = 1;
=======
export const b = 2;
>>>>>>> REPLACE
</file_patch>`,
    debugger: () => '',
    verify: () => {
      verifyCalls += 1;
      return { ok: true, configured: 1, stages: [{ name: 'build', ok: true, diagnostics: [] }] };
    },
    staticGate: (context) => gate.check(context),
    onEvent: (event) => events.push(event),
    maxAttempts: 0,
  }).run('Change both files');

  assert.equal(run.ok, true);
  assert.equal(verifyCalls, 1, 'INCOMPLETE must not skip the full verifier');
  const event = events.find((entry) => entry.type === 'static-verify' && entry.status === 'INCOMPLETE');
  assert.ok(event, JSON.stringify(events));
  assert.equal(event.ok, false);
  assert.ok(event.uncheckedFiles >= 1);
  assert.equal(run.verifications[0].static, false);
});

test('JSX without a tsconfig is not a false syntax failure', () => {
  const dir = project({
    'src/component.js': 'export function Component() { return <main>Hello</main>; }\n',
  });
  const gate = new StaticVerificationGate({ root: dir, budgetMs: STATIC_BUDGET_MS });
  const result = gate.check({ files: ['src/component.js'] });
  assert.equal(result.passed, true);
  assert.equal(result.status, 'PASSED');
  assert.equal(result.complete, true);
  assert.equal(result.diagnostics.length, 0);
  assert.equal(result.totalRawErrors, 0);
  assert.equal(result.formattedPromptBlock, '');
  assert.ok(
    result.skippedTools.some((entry) => entry.tool === 'tsc' && /no tsconfig/.test(entry.reason)),
    JSON.stringify(result.skippedTools),
  );
});

test('an incomplete static result is not a pass and names unchecked files', () => {
  const dir = project({
    'src/a.js': 'export const a = 1;\n',
    'src/b.js': 'export const b = 1;\n',
  });
  const gate = new StaticVerificationGate({ root: dir, maxFiles: 1, budgetMs: STATIC_BUDGET_MS, typecheck: false });
  const result = gate.check({ files: ['src/a.js', 'src/b.js', 'src/missing.js'] });

  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(result.passed, false);
  assert.equal(result.complete, false);
  assert.equal(result.totalRawErrors, 0);
  assert.ok(result.uncheckedFiles.some((entry) => entry.path === 'src/b.js' && /maxFiles/.test(entry.reason)));
  assert.ok(result.uncheckedFiles.some((entry) => entry.path === 'src/missing.js' && /does not exist/.test(entry.reason)));
  assert.match(result.formattedPromptBlock, /Static verification incomplete/);
  assert.match(result.formattedPromptBlock, /full verifier/);

  const auto = new StaticVerificationGate({ root: dir, maxFiles: 1, budgetMs: STATIC_BUDGET_MS, typecheck: false });
  const autoResult = auto.check();
  assert.equal(autoResult.status, 'INCOMPLETE');
  assert.equal(autoResult.complete, false);
  assert.match(autoResult.uncheckedFiles[0].reason, /maxFiles/);
});

test('the static gate executes ESLint and normalizes its diagnostics', () => {
  const dir = project({ 'src/app.js': 'export const app = true;\n' });
  fakeEslint(dir, [
    { ruleId: 'no-unused-vars', severity: 2, message: 'unused value', line: 1, column: 4 },
    { ruleId: 'semi', severity: 1, message: 'missing semicolon', line: 2, column: 2 },
  ]);
  const gate = new StaticVerificationGate({ root: dir, budgetMs: STATIC_BUDGET_MS });
  const result = gate.check({ files: ['src/app.js'] });

  assert.equal(result.passed, false);
  assert.equal(result.totalRawErrors, 1);
  assert.deepEqual(
    result.diagnostics.map(({ tool, file, line, col, code, severity }) => ({
      tool,
      file,
      line,
      col,
      code,
      severity,
    })),
    [
      { tool: 'eslint', file: 'src/app.js', line: 1, col: 4, code: 'no-unused-vars', severity: 'error' },
      { tool: 'eslint', file: 'src/app.js', line: 2, col: 2, code: 'semi', severity: 'warning' },
    ],
  );
  assert.match(result.formattedPromptBlock, /no-unused-vars/);
  assert.equal(result.skippedTools.some((entry) => entry.tool === 'eslint'), false);
});

test('the static gate parses Biome JSON diagnostics and normalizes their positions', () => {
  const dir = project({
    'src/app.js': 'export const app = true;\n',
    'src/utils/app.js': 'export let count = 0;\n',
  });
  // Real `biome lint --reporter=json` (2.x) shape: a summary plus diagnostics
  // whose `location.path` is a string and whose `location.start` holds
  // zero-based line/column pairs.
  fakeLinter(dir, 'biome', {
    summary: {
      changed: 0,
      unchanged: 2,
      matches: 0,
      duration: 1_234_567,
      errors: 1,
      warnings: 1,
      infos: 1,
      skipped: 0,
      suggestedFixesSkipped: 0,
      diagnosticsNotPrinted: 0,
      scannerDuration: 123_456,
    },
    diagnostics: [
      {
        severity: 'error',
        message: 'Use === instead of ==.',
        category: 'lint/suspicious/noDoubleEquals',
        location: { path: 'src/app.js', start: { line: 0, column: 17 }, end: { line: 0, column: 19 } },
        advices: [],
      },
      {
        severity: 'warning',
        message: 'This let declaration can be made const.',
        category: 'lint/style/useConst',
        location: {
          path: path.join(dir, 'src', 'utils', 'app.js'),
          start: { line: 3, column: 0 },
          end: { line: 3, column: 3 },
        },
        advices: [],
      },
      {
        severity: 'hint',
        message: 'Unnecessary escape.',
        category: 'lint/suspicious/noEmptyBlockStatements',
        location: { path: 'src/app.js', start: { line: 1, column: 4 }, end: { line: 1, column: 8 } },
        advices: [],
      },
    ],
    command: 'lint',
  });
  const gate = new StaticVerificationGate({ root: dir, budgetMs: STATIC_BUDGET_MS });
  const result = gate.check({ files: ['src/app.js', 'src/utils/app.js'] });

  assert.equal(result.passed, false);
  assert.equal(result.totalRawErrors, 1, 'only the error diagnostic counts as an error');
  assert.deepEqual(
    result.diagnostics.map(({ tool, file, line, col, code, severity, message }) => ({
      tool,
      file,
      line,
      col,
      code,
      severity,
      message,
    })),
    [
      {
        tool: 'biome',
        file: 'src/app.js',
        line: 1,
        col: 18,
        code: 'lint/suspicious/noDoubleEquals',
        severity: 'error',
        message: 'Use === instead of ==.',
      },
      {
        tool: 'biome',
        file: 'src/app.js',
        line: 2,
        col: 5,
        code: 'lint/suspicious/noEmptyBlockStatements',
        severity: 'warning',
        message: 'Unnecessary escape.',
      },
      {
        tool: 'biome',
        file: 'src/utils/app.js',
        line: 4,
        col: 1,
        code: 'lint/style/useConst',
        severity: 'warning',
        message: 'This let declaration can be made const.',
      },
    ],
  );
  assert.equal(result.skippedTools.some((entry) => entry.tool === 'biome'), false);
  assert.match(result.formattedPromptBlock, /lint\/suspicious\/noDoubleEquals/);
});

test('the static gate parses Oxlint JSON diagnostics and normalizes their paths', () => {
  const dir = project({
    'src/app.js': 'export const app = true;\n',
    'src/utils/app.js': 'export const unused = 0;\n',
  });
  // Real `oxlint --format json` shape: diagnostics carry `filename`, `code`,
  // `severity`, and positions on the first label's span (one-based).
  fakeLinter(dir, 'oxlint', {
    diagnostics: [
      {
        message: '`debugger` statement is not allowed',
        code: 'eslint(no-debugger)',
        severity: 'error',
        causes: [],
        url: 'https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-debugger.html',
        help: 'Remove the debugger statement',
        filename: path.join(dir, 'src', 'app.js'),
        labels: [{ span: { offset: 38, length: 9, line: 5, column: 1 } }],
        related: [],
      },
      {
        message: 'Variable `unused` is declared but never used.',
        code: 'eslint(no-unused-vars)',
        severity: 'warning',
        causes: [],
        filename: 'src/utils/app.js',
        labels: [{ span: { offset: 12, length: 6, line: 12, column: 7 } }],
        related: [],
      },
    ],
    number_of_files: 2,
    number_of_rules: 2,
    threads_count: 1,
    start_time: 0.018,
  });
  const gate = new StaticVerificationGate({ root: dir, budgetMs: STATIC_BUDGET_MS });
  const result = gate.check({ files: ['src/app.js', 'src/utils/app.js'] });

  assert.equal(result.passed, false);
  assert.equal(result.totalRawErrors, 1, 'only the error diagnostic counts as an error');
  assert.deepEqual(
    result.diagnostics.map(({ tool, file, line, col, code, severity }) => ({
      tool,
      file,
      line,
      col,
      code,
      severity,
    })),
    [
      {
        tool: 'oxlint',
        file: 'src/app.js',
        line: 5,
        col: 1,
        code: 'eslint(no-debugger)',
        severity: 'error',
      },
      {
        tool: 'oxlint',
        file: 'src/utils/app.js',
        line: 12,
        col: 7,
        code: 'eslint(no-unused-vars)',
        severity: 'warning',
      },
    ],
  );
  assert.equal(result.skippedTools.some((entry) => entry.tool === 'oxlint'), false);
  assert.match(result.formattedPromptBlock, /eslint\(no-debugger\)/);
});

test('the static gate surfaces a real TypeScript error', () => {
  const dir = project({
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        strict: true,
        noEmit: true,
      },
      include: ['src/**/*.ts'],
    }),
    'src/typed.ts': "export const value: number = 'not a number';\n",
  });
  const gate = new StaticVerificationGate({ root: dir, budgetMs: STATIC_BUDGET_MS });
  const result = gate.check({ files: ['src/typed.ts'] });

  assert.equal(result.passed, false);
  assert.ok(
    result.diagnostics.some(
      (entry) => entry.code === 'TS2322' && entry.file === 'src/typed.ts' && entry.tool === 'tsc',
    ),
    JSON.stringify(result.diagnostics),
  );
  assert.ok(result.totalRawErrors >= 1);
  assert.match(result.formattedPromptBlock, /TS2322/);
});

test('static diagnostics are capped at 15 while totalRawErrors keeps the full count', () => {
  const lines = Array.from({ length: 20 }, (_, index) => `export const v${index}: number = 'bad';\n`).join('');
  const dir = project({
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        strict: true,
        noEmit: true,
      },
      include: ['src/**/*.ts'],
    }),
    'src/errors.ts': lines,
  });
  const gate = new StaticVerificationGate({ root: dir, budgetMs: STATIC_BUDGET_MS });
  const result = gate.check({ files: ['src/errors.ts'] });

  assert.equal(result.passed, false);
  assert.equal(result.totalRawErrors, 20);
  assert.equal(result.diagnostics.length, 15);
  assert.deepEqual(
    result.diagnostics.map((entry) => entry.line),
    Array.from({ length: 15 }, (_, index) => index + 1),
  );
  assert.match(result.formattedPromptBlock, /5 more diagnostics omitted/);
});
