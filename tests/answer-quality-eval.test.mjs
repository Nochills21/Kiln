import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  countSentences,
  summarizeAnswerQuality,
  validateAnswerQualitySet,
} from '../agent/brain/answer-quality.mjs';

test('sentence counter handles common abbreviations without splitting sentences', () => {
  assert.equal(countSentences('Use e.g. a cache. Then measure it.'), 2);
  assert.equal(countSentences('Dr. Smith measured it. It worked.'), 2);
  assert.equal(countSentences('This is useful, vs. the old approach.'), 1);
});

test('sentence counter protects decimals and versions', () => {
  assert.equal(countSentences('Use version 1.2.3. It fixes 3.14 cases.'), 2);
  assert.equal(countSentences('The value is 0.75 and the ratio is 1.25.'), 1);
});

test('sentence counter ignores fenced code and counts trailing prose', () => {
  assert.equal(countSentences('First sentence.\n\n```js\nconst x = 1.2;\n```\nSecond sentence'), 2);
  assert.equal(countSentences('A short fragment'), 1);
  assert.equal(countSentences(''), 0);
});

test('answer-quality sets validate and report their case count', () => {
  const result = validateAnswerQualitySet({
    note: 'fixture',
    cases: [{ id: 'one', kind: 'direct', prompt: 'Answer?', groups: [['answer', 'reply']] }],
  });
  assert.equal(result.caseCount, 1);
  assert.deepEqual(result.caseIds, ['one']);
});

test('answer-quality validation rejects duplicate IDs and malformed groups', () => {
  assert.throws(() => validateAnswerQualitySet({
    cases: [
      { id: 'same', kind: 'direct', prompt: 'One?' },
      { id: 'same', kind: 'direct', prompt: 'Two?' },
    ],
  }), /duplicate.*id/i);
  assert.throws(() => validateAnswerQualitySet({
    cases: [{ id: 'one', kind: 'direct', prompt: 'One?', groups: [[]] }],
  }), /groups/i);
});

test('answer-quality validation rejects unknown fields and invalid constraints', () => {
  assert.throws(() => validateAnswerQualitySet({
    cases: [{ id: 'one', kind: 'direct', prompt: 'One?', maxWords: 0 }],
  }), /maxWords/i);
  assert.throws(() => validateAnswerQualitySet({
    cases: [{ id: 'one', kind: 'direct', prompt: 'One?', typo: true }],
  }), /unknown field/i);
  assert.throws(() => validateAnswerQualitySet({ cases: [] }), /at least one/i);
});

test('summary reports aggregate and per-kind pass rates deterministically', () => {
  const summary = summarizeAnswerQuality([
    { id: 'a', kind: 'direct', pass: true },
    { id: 'b', kind: 'direct', pass: false },
    { id: 'c', kind: 'format', pass: true },
  ]);
  assert.equal(summary.passed, 2);
  assert.equal(summary.failed, 1);
  assert.equal(summary.total, 3);
  assert.equal(summary.passRate, 0.6667);
  assert.deepEqual(summary.byKind, [
    { kind: 'direct', passed: 1, failed: 1, total: 2, passRate: 0.5 },
    { kind: 'format', passed: 1, failed: 0, total: 1, passRate: 1 },
  ]);
});

test('summary handles an empty result set without division errors', () => {
  assert.deepEqual(summarizeAnswerQuality([]), {
    passed: 0, failed: 0, total: 0, passRate: 0, byKind: [],
  });
});

test('the checked-in answer-quality benchmark passes its own schema gate', () => {
  const file = path.resolve('eval/answer-quality.json');
  const set = JSON.parse(fs.readFileSync(file, 'utf8'));
  const result = validateAnswerQualitySet(set);
  assert.equal(result.caseCount, set.cases.length);
  assert.equal(new Set(result.caseIds).size, result.caseIds.length);
});
