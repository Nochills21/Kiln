import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { probePage, runtimeStage } from '../agent/runtime-probe.mjs';
import { detectStages, runVerification } from '../agent/verify.mjs';
import { createOrchestrator } from '../agent/orchestrator.mjs';

const TMP = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-runtime-'));

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

let counter = 0;
function page(html) {
  const dir = path.join(TMP, `p-${counter++}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'index.html');
  fs.writeFileSync(file, html);
  return file;
}

test('a throw on load fails with a RUNTIME_THROWN diagnostic', () => {
  const result = probePage(page('<div id="root"></div><script>throw new Error("boom at load");</script>'));
  assert.equal(result.ok, false);
  const diagnostic = result.diagnostics.find((entry) => entry.code === 'RUNTIME_THROWN');
  assert.ok(diagnostic, JSON.stringify(result));
  assert.equal(diagnostic.stage, 'runtime');
  assert.match(diagnostic.message, /boom at load/);
  assert.ok(diagnostic.line >= 1);
});

test('a console.error fails with a RUNTIME_CONSOLE diagnostic', () => {
  const result = probePage(
    page('<div id="root">Ready</div><script>console.error("console boom");</script>'),
  );
  assert.equal(result.ok, false);
  const diagnostic = result.diagnostics.find((entry) => entry.code === 'RUNTIME_CONSOLE');
  assert.ok(diagnostic, JSON.stringify(result));
  assert.match(diagnostic.message, /console boom/);
});

test('an unhandled rejection fails with a RUNTIME_UNHANDLED_REJECTION diagnostic', () => {
  const result = probePage(page('<div id="root"></div><script>Promise.reject(new Error("nobody caught me"));</script>'));
  assert.equal(result.ok, false);
  const diagnostic = result.diagnostics.find((entry) => entry.code === 'RUNTIME_UNHANDLED_REJECTION');
  assert.ok(diagnostic, JSON.stringify(result));
  assert.match(diagnostic.message, /nobody caught me/);
});

test('an empty render root fails with a RUNTIME_BLANK_ROOT diagnostic', () => {
  const result = probePage(page('<div id="root"></div><script>const unused = 1;</script>'));
  assert.equal(result.ok, false);
  const diagnostic = result.diagnostics.find((entry) => entry.code === 'RUNTIME_BLANK_ROOT');
  assert.ok(diagnostic, JSON.stringify(result));
});

test('a healthy page passes with no diagnostics', () => {
  const result = probePage(
    page('<div id="root"></div><script>document.getElementById("root").textContent = "Ready";</script>'),
  );
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.ok, true);
});

test('runtime diagnostics reach the debugger and the heal loop fixes the page', async () => {
  const dir = path.join(TMP, 'heal');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'index.html');
  fs.writeFileSync(file, '<div id="root"></div>\n<script>throw new Error("boom");</script>\n');

  const blueprint = `<kiln_blueprint>${JSON.stringify({
    goal: 'Make the page render',
    acceptance: ['the root has text'],
    files: [{ path: 'index.html', action: 'modify' }],
  })}</kiln_blueprint>`;

  const seen = [];
  const run = await createOrchestrator({
    root: dir,
    planner: () => blueprint,
    builder: () => '',
    debugger: ({ diagnostics }) => {
      seen.push(...diagnostics);
      return `<file_patch path="index.html">
<<<<<<< SEARCH
<script>throw new Error("boom");</script>
=======
<script>document.getElementById("root").textContent = "Fixed";</script>
>>>>>>> REPLACE
</file_patch>`;
    },
    verify: () => runVerification({ root: dir, stages: [runtimeStage(file)] }),
  }).run('Make the page render');

  assert.equal(run.ok, true, JSON.stringify(run.checkpoints));
  assert.ok(
    seen.some((diagnostic) => diagnostic.code === 'RUNTIME_THROWN'),
    JSON.stringify(seen),
  );
  assert.match(fs.readFileSync(file, 'utf8'), /Fixed/);
});

test('headless runtime is the third verification stage after typecheck and build', () => {
  const dir = path.join(TMP, 'ordered');
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tsconfig.json'), '{}');
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ scripts: { build: 'vite build' } }),
  );
  fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<div id="root">Ready</div>');

  const previous = process.env.KILN_RUNTIME_CHECK;
  delete process.env.KILN_RUNTIME_CHECK;
  try {
    const stages = detectStages(dir);
    assert.deepEqual(stages.map((stage) => stage.name), ['typecheck', 'build', 'runtime']);
    assert.equal(stages[2].kind, 'runtime');
    assert.match(stages[2].args[0], /probe-runner\.mjs$/);
    assert.equal(stages[2].timeoutMs, 35_000);
  } finally {
    if (previous !== undefined) process.env.KILN_RUNTIME_CHECK = previous;
  }
});

test('verification stays a failure when no stage is configured', () => {
  const result = runVerification({ root: page('<div id="root">x</div>'), stages: [] });
  assert.equal(result.ok, false);
  assert.equal(result.configured, 0);
});
