import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { evaluateReasoningCases, validateReasoningSuite } from '../agent/brain/reasoning-evaluation.mjs';
import { reasoningReply } from '../worker/reasoning.js';

const suite = JSON.parse(fs.readFileSync('eval/reasoning-holdout.json', 'utf8'));

test('reasoning holdout schema validates and IDs are unique', () => {
  const result = validateReasoningSuite(suite);
  assert.equal(result.caseCount, 20);
  assert.equal(new Set(result.caseIds).size, 20);
});

test('reasoning holdout rejects duplicate IDs, unknown fields and ambiguous expectations', () => {
  assert.throws(() => validateReasoningSuite({ version: 1, cases: [
    { id: 'x', category: 'logic', prompt: 'p', abstain: true },
    { id: 'x', category: 'logic', prompt: 'q', abstain: true },
  ] }), /duplicate case id/);
  assert.throws(() => validateReasoningSuite({ version: 1, cases: [
    { id: 'x', category: 'logic', prompt: 'p', abstain: true, expected: { tool: 'logic', result: 'yes' } },
  ] }), /cannot define expected/);
  assert.throws(() => validateReasoningSuite({ version: 1, cases: [
    { id: 'x', category: 'logic', prompt: 'p', expected: { tool: 'logic', result: 'yes' }, typo: 1 },
  ] }), /unknown case field/);
});

test('evaluator checks exact tool and result contracts and treats abstention as a success criterion', () => {
  const report = evaluateReasoningCases(suite.cases, reasoningReply);
  assert.equal(report.total, 20);
  assert.equal(report.failed, 0, JSON.stringify(report.results.filter((row) => !row.pass)));
  assert.equal(report.falseAnswers, 0);
  assert.equal(report.missedAnswers, 0);
  assert.deepEqual(Object.keys(report.categories), ['abstention', 'arithmetic', 'causal', 'logic', 'units']);
});

test('evaluator distinguishes a false answer from a required abstention', () => {
  const report = evaluateReasoningCases([
    { id: 'x', category: 'abstention', prompt: 'p', abstain: true },
  ], () => ({ tool: 'guess', result: 'maybe' }));
  assert.equal(report.failed, 1);
  assert.equal(report.falseAnswers, 1);
});
