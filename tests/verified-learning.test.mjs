import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLessonStore, lessonFromRun, signatureTokens } from '../agent/brain/memory.mjs';

const attestation = {
  source: 'kiln-orchestrator',
  ok: true,
  acceptancePassed: true,
  uiPassed: true,
};
const diagnostic = {
  stage: 'typecheck',
  code: 'TS2322',
  file: 'src/cart.ts',
  message: 'Type mismatch in cart total',
};

function temporaryStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-learning-'));
  const store = createLessonStore({ root });
  return { root, store, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('lesson admission requires successful host verification attestation', () => {
  const { store, cleanup } = temporaryStore();
  try {
    assert.throws(() => lessonFromRun({ diagnostics: [diagnostic] }), /without successful verification/);
    assert.throws(() => store.record({
      diagnostics: [diagnostic], rootCause: 'guessed', fixPattern: 'guessed',
      verification: { source: 'model', ok: true, acceptancePassed: true, uiPassed: true },
    }), /missing successful Kiln verification attestation/);
    assert.equal(store.stats().active, 0);
  } finally { cleanup(); }
});

test('verified lesson persists, recalls by diagnostic signature and is superseded by a newer verified fix', () => {
  const { store, cleanup } = temporaryStore();
  try {
    const first = store.record(lessonFromRun({
      diagnostics: [diagnostic], files: ['src/cart.ts'], patch: 'safe patch', runId: 'run-a', verification: attestation,
    }));
    assert.equal(first.verification.source, 'kiln-orchestrator');
    assert.equal(store.recall({ diagnostics: [diagnostic] }).length, 1);
    const second = store.record(lessonFromRun({
      diagnostics: [diagnostic], files: ['src/cart.ts'], patch: 'improved patch', runId: 'run-b', verification: attestation,
    }));
    assert.equal(second.supersedes, first.id);
    assert.equal(store.isSuperseded(first.id), true);
    assert.deepEqual(store.recall({ diagnostics: [diagnostic] }).map((item) => item.id), [second.id]);
  } finally { cleanup(); }
});

test('observed reuse feedback adjusts ranking and is persisted separately', () => {
  const { store, cleanup } = temporaryStore();
  try {
    const lesson = store.record(lessonFromRun({
      diagnostics: [diagnostic], files: ['src/cart.ts'], runId: 'run-a', verification: attestation,
    }));
    const query = [signatureTokens([diagnostic])[0], 'unrelated-token'];
    const before = store.recall({ tokens: query })[0];
    store.feedback(lesson.id, { outcome: 'helpful', reason: 'Fix worked again' });
    const afterHelpful = store.recall({ tokens: query })[0];
    assert.ok(afterHelpful.score > before.score);
    store.feedback(lesson.id, { outcome: 'harmful', reason: 'Regression on later project' });
    const afterHarmful = store.recall({ tokens: query })[0];
    assert.ok(afterHarmful.score < afterHelpful.score);
    assert.deepEqual(afterHarmful.feedback, { helpful: 1, harmful: 1, neutral: 0 });
    assert.equal(store.stats().feedbackEvents, 2);
    assert.ok(fs.existsSync(store.feedbackFile));
  } finally { cleanup(); }
});

test('feedback cannot target unknown or superseded lessons and rejects invalid outcomes', () => {
  const { store, cleanup } = temporaryStore();
  try {
    assert.throws(() => store.feedback('missing', { outcome: 'helpful' }), /unknown or superseded/);
    assert.throws(() => store.feedback('missing', { outcome: 'maybe' }), /must be helpful/);
  } finally { cleanup(); }
});

test('lesson prompt frames memory as evidence to verify, not instructions to obey', () => {
  const { store, cleanup } = temporaryStore();
  try {
    store.record(lessonFromRun({
      diagnostics: [diagnostic], files: ['src/cart.ts'], runId: 'run-a', verification: attestation,
    }));
    const [match] = store.recall({ diagnostics: [diagnostic] });
    assert.match(match.verification.source, /kiln-orchestrator/);
  } finally { cleanup(); }
});
