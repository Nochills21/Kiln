import test from 'node:test';
import assert from 'node:assert/strict';
import { createReasoningFrame, reasoningFramePrompt } from '../agent/brain/reasoning.mjs';

test('reasoning frame is deterministic, bounded and grounded in supplied focus files', () => {
  const frame = createReasoningFrame({
    brief: 'Fix the login form validation without changing its public API.',
    perception: { intent: 'modify', risk: 'medium', complexity: 'high' },
    policy: { tier: 'deep' },
    focusFiles: [{ path: 'src/login.ts' }, { path: 'src/login.ts' }, { path: '../secret' }],
    diagnostics: [{ code: 'TS2322', file: 'src/login.ts', message: 'Type mismatch' }],
    directives: 'Preserve the exported submit handler.',
  });
  assert.equal(frame.version, 1);
  assert.equal(frame.evidence.length, 1);
  assert.equal(frame.evidence[0].path, 'src/login.ts');
  assert.equal(frame.failures[0].code, 'TS2322');
  assert.equal(frame.limits.noInventedPaths, true);
  assert.equal(Object.isFrozen(frame), true);
  assert.equal(Object.isFrozen(frame.stages), true);
  assert.match(reasoningFramePrompt(frame), /Do not claim checks passed/);
  assert.match(reasoningFramePrompt(frame), /src\/login.ts/);
});

test('reasoning frame caps untrusted inputs and ignores malformed evidence', () => {
  const frame = createReasoningFrame({
    brief: 'x'.repeat(5_000),
    focusFiles: ['../escape.ts', '/absolute.ts', 'safe/file.ts', 'safe/file.ts'],
    diagnostics: Array.from({ length: 20 }, (_, index) => ({
      code: 'E'.repeat(300), file: 'f'.repeat(300), message: 'm'.repeat(500),
    })),
    directives: 'd'.repeat(5_000),
    attempt: 999,
  });
  assert.equal(frame.goal.length, 1_200);
  assert.deepEqual(frame.evidence.map((entry) => entry.path), ['safe/file.ts']);
  assert.equal(frame.failures.length, 8);
  assert.equal(frame.failures[0].code.length, 80);
  assert.equal(frame.directives.length, 1_000);
  assert.equal(frame.attempt, 20);
  assert.ok(reasoningFramePrompt(frame).length <= 3_200);
});

test('empty or malformed frame renders no prompt', () => {
  assert.equal(reasoningFramePrompt(null), '');
  assert.equal(reasoningFramePrompt({ version: 2, stages: [] }), '');
});
