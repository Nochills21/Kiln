import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createSnapshots, gitAvailable } from '../agent/snapshots.mjs';
import { createOrchestrator } from '../agent/orchestrator.mjs';

const TMP = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-snap-'));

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

async function exercise(backend) {
  const dir = project({
    'src/app.js': 'export const state = "one";\n',
    'README.md': 'first\n',
  });
  const snaps = createSnapshots(dir, { backend });
  assert.equal(snaps.backend, backend);

  const first = snaps.commit('start');
  assert.ok(first.id, 'commit returns an id');

  fs.writeFileSync(path.join(dir, 'src/app.js'), 'export const state = "two";\n');
  fs.writeFileSync(path.join(dir, 'src/new.js'), 'export const extra = true;\n');
  fs.rmSync(path.join(dir, 'README.md'));

  assert.deepEqual(snaps.diff(first.id), [
    { path: 'README.md', status: 'deleted' },
    { path: 'src/app.js', status: 'modified' },
    { path: 'src/new.js', status: 'added' },
  ]);

  const second = snaps.commit('after edits');
  assert.equal(snaps.list().length, 2);

  snaps.restore(first.id);
  assert.equal(fs.readFileSync(path.join(dir, 'src/app.js'), 'utf8'), 'export const state = "one";\n');
  assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), 'first\n');
  assert.equal(fs.existsSync(path.join(dir, 'src/new.js')), false, 'restore removes files added later');

  snaps.restore(second.id);
  assert.equal(fs.readFileSync(path.join(dir, 'src/app.js'), 'utf8'), 'export const state = "two";\n');
  assert.equal(fs.readFileSync(path.join(dir, 'src/new.js'), 'utf8'), 'export const extra = true;\n');
  return dir;
}

test('content-addressed checkpoints restore exact bytes without git', async () => {
  await exercise('cas');
});

test('git-backed checkpoints restore exact bytes', { skip: gitAvailable() ? false : 'git is not installed' }, async () => {
  const dir = await exercise('git');
  assert.equal(createSnapshots(dir, { backend: 'auto' }).backend, 'git');
});

test('one facade exposes checkpoint and turn-diff methods on both backends', async (t) => {
  for (const backend of ['cas', ...(gitAvailable() ? ['git'] : [])]) {
    await t.test(backend, async () => {
      const dir = project({ 'src/app.js': 'export const state = "one";\n' });
      const snaps = createSnapshots(dir, { backend });
      const before = snaps.checkpoint({ turnId: 'turn-1', label: 'before' });
      assert.equal(before.turnId, 'turn-1');
      fs.writeFileSync(path.join(dir, 'src/app.js'), 'export const state = "two";\n');
      fs.writeFileSync(path.join(dir, 'src/new.js'), 'export const extra = true;\n');
      const after = snaps.checkpoint({ turnId: 'turn-1', label: 'after' });
      assert.ok(after.id);
      const turn = snaps.diffTurn({ turnId: 'turn-1', baseCheckpointId: before.id });
      assert.deepEqual(
        turn.changedFiles.map(({ path: file, status }) => ({ path: file, status })),
        [
          { path: 'src/app.js', status: 'modified' },
          { path: 'src/new.js', status: 'added' },
        ],
      );
      if (backend === 'git') assert.match(snaps.getTurnDiff({ baseCheckpointId: before.id }), /state/);
      snaps.restore(before.id);
      assert.equal(fs.readFileSync(path.join(dir, 'src/app.js'), 'utf8'), 'export const state = "one";\n');
      assert.equal(fs.existsSync(path.join(dir, 'src/new.js')), false);
    });
  }
});

const BLUEPRINT = `<kiln_blueprint>${JSON.stringify({
  goal: 'Break the config',
  acceptance: ['the turn can be rolled back'],
  files: [
    { path: 'src/config.js', action: 'modify' },
    { path: 'src/new.js', action: 'create' },
  ],
})}</kiln_blueprint>`;

test('a failed turn is checkpointed and restorable to its prior bytes', async () => {
  const dir = project({ 'src/config.js': 'export const mode = "original";\n' });
  const snaps = createSnapshots(dir, { backend: 'cas' });

  const run = await createOrchestrator({
    root: dir,
    snapshots: snaps,
    planner: () => BLUEPRINT,
    builder: () => `<file_write path="src/new.js">export const added = 1;</file_write>
<file_patch path="src/config.js">
<<<<<<< SEARCH
export const mode = "original";
=======
export const mode = "broken";
>>>>>>> REPLACE
</file_patch>`,
    debugger: () => '',
    verify: () => ({
      ok: false,
      stages: [
        { name: 'typecheck', diagnostics: [{ file: 'src/config.js', line: 1, code: 'TS1000', message: 'nope' }] },
      ],
    }),
    maxAttempts: 0,
  }).run('Break it');

  assert.equal(run.ok, false);
  assert.equal(run.reason, 'attempts exhausted');
  assert.ok(run.checkpoints.before?.id, 'checkpoint taken before mutation');
  assert.ok(run.checkpoints.after?.id, 'checkpoint taken after failed verification');
  assert.equal(run.checkpoints.entries[0].label, 'before-execute');
  assert.equal(run.checkpoints.entries.at(-1).label, 'after-verify:failed');
  assert.equal(run.checkpoints.before.backend, 'cas');

  assert.deepEqual(
    snaps.diff(run.checkpoints.before.id).map(({ path, status }) => ({ path, status })),
    [
      { path: 'src/config.js', status: 'modified' },
      { path: 'src/new.js', status: 'added' },
    ],
  );

  snaps.restore(run.checkpoints.before.id);
  assert.equal(fs.readFileSync(path.join(dir, 'src/config.js'), 'utf8'), 'export const mode = "original";\n');
  assert.equal(fs.existsSync(path.join(dir, 'src/new.js')), false);
});
