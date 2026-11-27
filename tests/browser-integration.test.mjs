import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createOrchestrator } from '../agent/orchestrator.mjs';
import { createFailureQueue } from '../agent/qa-client.mjs';

function project(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-qa-'));
  for (const [relative, body] of Object.entries(files)) {
    const absolute = path.join(dir, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, body);
  }
  return dir;
}

// The plan must be possible in the fixture workspace: src/b.ts is what the
// scripted builder writes, so it is the only planned create.
const blueprint = `<kiln_blueprint>${JSON.stringify({
  goal: 'Add a checkout page',
  acceptance: ['A card error is shown inline'],
  files: [{ path: 'src/b.ts', action: 'create' }],
  contracts: [],
  dependencies: { add: [], remove: [] },
})}</kiln_blueprint>`;

test('a failed QA gate enters the existing heal loop without a second build', async () => {
  const dir = project({ 'src/a.ts': 'export const a = 1;\n' });
  let qaCalls = 0;
  let debuggerCalls = 0;

  const run = await createOrchestrator({
    root: dir,
    planner: () => blueprint,
    builder: () => '<file_write path="src/b.ts">export const b = 1;</file_write>',
    verify: () => ({ ok: true, stages: [] }),
    qa: () => {
      qaCalls += 1;
      return qaCalls === 1
        ? {
            ok: false,
            diagnostics: [
              { stage: 'runtime', code: 'RUNTIME_EXCEPTION', message: 'boom', url: 'http://127.0.0.1:8787/' },
            ],
          }
        : { ok: true, diagnostics: [] };
    },
    debugger: () => {
      debuggerCalls += 1;
      return `<file_patch path="src/a.ts">
<<<<<<< SEARCH
export const a = 1;
=======
export const a = 2;
>>>>>>> REPLACE
</file_patch>`;
    },
  }).run('Add checkout');

  assert.equal(run.ok, true);
  assert.equal(qaCalls, 2);
  assert.equal(debuggerCalls, 1);
  assert.deepEqual(run.states, [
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
  assert.equal(run.qa.ok, true);
});

test('a healthy QA gate skips the debugger entirely', async () => {
  const dir = project({ 'src/a.ts': 'export const a = 1;\n' });
  let debuggerCalls = 0;
  const run = await createOrchestrator({
    root: dir,
    planner: () => blueprint,
    builder: () => '<file_write path="src/b.ts">export const b = 1;</file_write>',
    verify: () => ({ ok: true, stages: [] }),
    qa: () => ({ ok: true, diagnostics: [] }),
    debugger: () => {
      debuggerCalls += 1;
      return '';
    },
  }).run('Add checkout');

  assert.equal(run.ok, true);
  assert.equal(debuggerCalls, 0);
  assert.deepEqual(run.states, ['perceive', 'route', 'recall', 'plan', 'execute', 'verify', 'synthesize', 'done']);
});

test('verified memory patterns are passed to the planner', async () => {
  const dir = project({ 'src/a.ts': 'export const a = 1;\n' });
  const patterns = [
    {
      rootCause: 'Nullable state was read before mount.',
      fixPattern: 'Guard nullable state before reading it.',
      libraryVersions: { react: '19.3.1' },
    },
  ];
  let seen = null;
  const run = await createOrchestrator({
    root: dir,
    memory: { recall: async () => patterns },
    planner: ({ memory }) => {
      seen = memory;
      return blueprint;
    },
    builder: () => '<file_write path="src/b.ts">export const b = 1;</file_write>',
    verify: () => ({ ok: true, stages: [] }),
  }).run('Add checkout');

  assert.equal(run.ok, true);
  assert.deepEqual(seen, patterns);
});

test('failure queue waits for the second failure', async () => {
  const calls = [];
  const queue = createFailureQueue({
    client: {
      async queueFix(payload) {
        calls.push(payload);
        return { queued: true, id: 'q1' };
      },
    },
  });
  assert.equal(await queue({ attempt: 0, diagnostics: [{ code: 'X', message: 'first' }] }), null);
  assert.equal(calls.length, 0);
  const queued = await queue({
    attempt: 1,
    brief: 'Build checkout',
    diagnostics: [{ code: 'RUNTIME_EXCEPTION', message: 'second' }],
  });
  assert.equal(queued.id, 'q1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].brief, 'Build checkout');
  assert.equal(calls[0].error.message, 'second');
});
