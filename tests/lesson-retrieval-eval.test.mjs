import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateLessonRetrieval,
  scoreLessonCandidates,
} from '../agent/brain/memory.mjs';

const lessons = [
  { id: 'ts2322', at: '2026-12-01T00:00:00.000Z', signatureTokens: ['ts2322', 'src/types.ts', 'assignability', 'string', 'number'] },
  { id: 'ts2345', at: '2026-12-01T00:00:00.000Z', signatureTokens: ['ts2345', 'src/api.ts', 'argument', 'string', 'number'] },
  { id: 'config', at: '2026-12-01T00:00:00.000Z', signatureTokens: ['rangeerror', 'parseport', 'src/config.mjs', 'integer', 'port'] },
];

test('weighted lesson scoring prefers matching diagnostic codes over generic overlap', () => {
  const ranked = scoreLessonCandidates(
    ['ts2345', 'src/api.ts', 'argument', 'number'],
    lessons,
    [],
    Date.parse('2026-12-16T00:00:00.000Z'),
  );
  assert.equal(ranked[0].id, 'ts2345');
  assert.ok(ranked[0].score > ranked.find((item) => item.id === 'ts2322').score);
  assert.equal(ranked.find((item) => item.id === 'ts2322').codeConflict, true);
});

test('feedback uses smoothed evidence instead of allowing one vote to dominate', () => {
  const baseline = scoreLessonCandidates(['ts2322', 'src/types.ts'], [lessons[0]], [], Date.parse('2026-12-16T00:00:00.000Z'))[0];
  const oneHelpful = scoreLessonCandidates(
    ['ts2322', 'src/types.ts'],
    [lessons[0]],
    [{ id: 'vote-1', kind: 'feedback', lessonId: 'ts2322', outcome: 'helpful' }],
    Date.parse('2026-12-16T00:00:00.000Z'),
  )[0];
  assert.ok(oneHelpful.score > baseline.score);
  assert.ok(oneHelpful.feedbackAdjustment < 0.04);
  const harmful = scoreLessonCandidates(
    ['ts2322', 'src/types.ts'],
    [lessons[0]],
    [{ id: 'vote-1', kind: 'feedback', lessonId: 'ts2322', outcome: 'harmful' }],
    Date.parse('2026-12-16T00:00:00.000Z'),
  )[0];
  assert.ok(harmful.score < baseline.score);
});

test('retrieval evaluation reports precision, recall, MRR and a holdout warning', () => {
  const report = evaluateLessonRetrieval({
    lessons,
    cases: [
      { id: 'exact', tokens: ['ts2322', 'src/types.ts', 'assignability'], relevantIds: ['ts2322'] },
      { id: 'other', tokens: ['rangeerror', 'parseport', 'integer'], relevantIds: ['config'] },
      { id: 'none', tokens: ['css', 'theme', 'contrast'], relevantIds: [] },
    ],
    thresholds: [0.2, 0.5],
    k: 2,
    now: Date.parse('2026-12-16T00:00:00.000Z'),
  });
  assert.equal(report.cases, 3);
  assert.equal(report.thresholds.length, 2);
  assert.ok(report.thresholds[0].precision >= 0);
  assert.ok(report.thresholds[0].recall >= 0);
  assert.ok(report.thresholds[0].mrr > 0);
  assert.match(report.note, /separate holdout/);
  assert.ok(report.recommendation);
});

test('empty and unknown retrieval evidence never invents a lesson match', () => {
  assert.deepEqual(scoreLessonCandidates([], lessons), []);
  const report = evaluateLessonRetrieval({
    lessons,
    cases: [{ id: 'unknown', tokens: ['completely-unseen-token'], relevantIds: [] }],
    thresholds: [0.2],
  });
  assert.equal(report.thresholds[0].retrieved, 0);
  assert.equal(report.thresholds[0].falsePositiveCases, 0);
});
