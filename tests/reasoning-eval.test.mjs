import test from 'node:test';
import assert from 'node:assert/strict';
import {
  reasoningSetDigest,
  scoreReasoningCase,
  summarizeReasoningResults,
  validateReasoningEvalSet,
} from '../agent/brain/reasoning-eval.mjs';

test('reasoning evaluation validates unique IDs, supported checks and bounded prompts', () => {
  const valid = { version: 1, cases: [{
    id: 'math-one', category: 'math', prompt: 'Calculate 2 plus 2.',
    expectNumbers: [4], forbidNumbers: [5],
  }] };
  assert.equal(validateReasoningEvalSet(valid).cases.length, 1);
  assert.throws(() => validateReasoningEvalSet({ ...valid, cases: [valid.cases[0], valid.cases[0]] }), /duplicate id/);
  assert.throws(() => validateReasoningEvalSet({ ...valid, cases: [{ ...valid.cases[0], expectNumbers: ['4'] }] }), /finite numbers/);
  assert.throws(() => validateReasoningEvalSet({ ...valid, cases: [{ ...valid.cases[0], unknown: true }] }), /unknown field/);
  assert.throws(() => validateReasoningEvalSet({ ...valid, cases: [{ id: 'x', category: 'math', prompt: 'A sufficiently long prompt.' }] }), /scoring condition/);
});

test('phrase matching uses token boundaries rather than unsafe substrings', () => {
  const item = { expect: ['no'], forbid: ['yes'] };
  assert.equal(scoreReasoningCase(item, { answer: 'No, that does not follow.' }).pass, true);
  assert.equal(scoreReasoningCase(item, { answer: 'Nobody said yes.' }).pass, false);
  assert.ok(scoreReasoningCase(item, { answer: 'Nobody said yes.' }).reasons.some((reason) => reason.includes('missing phrase')));
});

test('numeric scoring rejects substring collisions and accepts equivalent decimal formatting', () => {
  const item = { expectNumbers: [6], forbidNumbers: [60] };
  assert.equal(scoreReasoningCase(item, { answer: 'The result is 60.' }).pass, false);
  assert.equal(scoreReasoningCase(item, { answer: 'The result is 6.' }).pass, true);
  assert.equal(scoreReasoningCase({ expectNumbers: [64.8] }, { answer: 'The total is $64.80.' }).pass, true);
  assert.equal(scoreReasoningCase({ expectNumbers: [60000] }, { answer: 'The total is 60,000.' }).pass, true);
});

test('abstention and contradiction expectations are evaluated explicitly', () => {
  assert.equal(scoreReasoningCase({ expectAbstention: true }, {
    answer: 'The premises do not determine whether A is true.',
  }).pass, true);
  assert.equal(scoreReasoningCase({ expectAbstention: true }, {
    answer: 'A is definitely true.',
  }).pass, false);
  assert.equal(scoreReasoningCase({ expectAbstention: true }, {
    answer: 'The premises do not determine whether A is true.',
  }).pass, true);
  assert.equal(scoreReasoningCase({ expectContradiction: true }, {
    answer: 'The two premises contradict each other.',
  }).pass, true);
  assert.equal(scoreReasoningCase({ expectContradiction: true }, {
    answer: 'Both statements are true.',
  }).pass, false);
});

test('reasoning summaries are deterministic and expose per-category failure rates', () => {
  const report = summarizeReasoningResults([
    { category: 'logic', pass: true },
    { category: 'logic', pass: false },
    { category: 'math', pass: true },
  ]);
  assert.equal(report.cases, 3);
  assert.equal(report.passed, 2);
  assert.equal(report.failed, 1);
  assert.equal(report.passRate, 0.667);
  assert.deepEqual(Object.keys(report.categories), ['logic', 'math']);
  assert.equal(report.categories.logic.passRate, 0.5);
  assert.deepEqual(summarizeReasoningResults([]), {
    cases: 0, passed: 0, failed: 0, passRate: 0, categories: {},
  });
});

test('dataset digest is stable and changes when source bytes change', () => {
  assert.equal(reasoningSetDigest('same'), reasoningSetDigest('same'));
  assert.notEqual(reasoningSetDigest('same'), reasoningSetDigest('different'));
});
