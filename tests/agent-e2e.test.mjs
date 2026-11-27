import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..');
const FIXTURE = path.join(HERE, 'fixtures', 'vite-react');
const TMP = fs.mkdtempSync(path.join(HERE, '.tmp-agent-e2e-'));

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const PLANNER = `<kiln_blueprint>${JSON.stringify({
  goal: 'Add a status banner to the Vite fixture',
  acceptance: ['The production build succeeds', 'The page renders the banner'],
  files: [
    { path: 'src/StatusBanner.jsx', action: 'create', why: 'new banner component' },
    { path: 'src/App.jsx', action: 'modify', why: 'render the banner' },
  ],
  contracts: [],
  dependencies: { add: [], remove: [] },
})}</kiln_blueprint>`;

const BUILDER = `<file_patch path="src/App.jsx">
<<<<<<< SEARCH
import './styles.css';
=======
import './styles.css';
import StatusBanner from './StatusBanner';
>>>>>>> REPLACE

<<<<<<< SEARCH
      <h1>Kiln Vite fixture</h1>
=======
      <StatusBanner />
      <h1>Kiln Vite fixture</h1>
>>>>>>> REPLACE
</file_patch>`;

const DEBUGGER = `<file_write path="src/StatusBanner.jsx">
export default function StatusBanner() {
  return (
    <aside className="status" role="status">
      <strong>Ready</strong>
      <span> The fixture build is healthy.</span>
    </aside>
  );
}
</file_write>`;

test('dry-run agent catches and fixes a real Vite/React build', { timeout: 180000 }, () => {
  const app = path.join(TMP, 'app');
  fs.cpSync(FIXTURE, app, { recursive: true });

  const turnsPath = path.join(TMP, 'turns.json');
  fs.writeFileSync(
    turnsPath,
    JSON.stringify(
      {
        brief: 'Add a status banner to the fixture.',
        planner: PLANNER,
        builder: BUILDER,
        debugger: DEBUGGER,
      },
      null,
      2,
    ),
  );

  const run = spawnSync(
    process.execPath,
    [path.join(ROOT, 'agent', 'cli.mjs'), 'run', app, '--adapter', 'dry-run', '--turns', turnsPath],
    {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 180000,
      maxBuffer: 8 * 1024 * 1024,
      // tsc startup alone can exceed the interactive 1.5s default when the
      // whole suite runs in parallel; this test is about feedback, not speed.
      env: { ...process.env, KILN_STATIC_BUDGET_MS: '30000' },
    },
  );
  const output = `${run.stdout || ''}\n${run.stderr || ''}`;
  assert.equal(run.status, 0, output);

  // The fast static gate catches the missing local import before the real
  // Vite build starts; the second verification confirms the healed turn.
  assert.match(output, /verification 1 \(fail\)/);
  assert.match(output, /FAIL\s+static/);
  assert.match(output, /TS(?:2307|2882)/);
  assert.match(output, /src\/App\.jsx:2:\d+/);
  assert.match(output, /verification 2 \(pass\)/);
  assert.match(output, /pass\s+build/);
  assert.match(
    output,
    /states: perceive -> route -> recall -> plan -> execute -> verify -> heal -> verify -> synthesize -> done/,
  );

  const resultLine = output.split(/\r?\n/).find((line) => line.startsWith('result: '));
  assert.ok(resultLine, output);
  const result = JSON.parse(resultLine.slice('result: '.length));
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 1);
  assert.deepEqual(result.states, [
    'perceive',
    'route',
    'recall',
    'plan',
    'execute',
    'verify',
    'heal',
    'verify',
    'synthesize',
    'done',
  ]);

  const first = result.verifications[0];
  assert.equal(first.ok, false);
  const staticStage = first.stages.find((stage) => stage.name === 'static');
  assert.equal(staticStage?.ok, false);
  assert.ok(
    staticStage.diagnostics.some(
      (entry) => /^TS(?:2307|2882)$/.test(entry.code) && entry.file === 'src/App.jsx' && entry.line === 2,
    ),
    JSON.stringify(staticStage.diagnostics),
  );

  const final = result.verifications.at(-1);
  assert.equal(final.ok, true);
  assert.ok(final.stages.some((stage) => stage.name === 'build' && stage.ok));
  assert.ok(
    final.stages.some((stage) => stage.name === 'runtime' && stage.ok),
    'the headless runtime stage runs after the successful build',
  );
  assert.ok(
    result.applied.some((entry) => entry.path === 'src/StatusBanner.jsx' && entry.ok),
    'the heal turn created the missing component',
  );

  assert.match(fs.readFileSync(path.join(app, 'src', 'App.jsx'), 'utf8'), /import StatusBanner from '\.\/StatusBanner'/);
  assert.match(fs.readFileSync(path.join(app, 'src', 'App.jsx'), 'utf8'), /<StatusBanner \/>/);
  assert.match(fs.readFileSync(path.join(app, 'src', 'StatusBanner.jsx'), 'utf8'), /Ready/);
  assert.ok(fs.existsSync(path.join(app, 'dist', 'index.html')), 'the final real Vite build wrote dist/index.html');
});
