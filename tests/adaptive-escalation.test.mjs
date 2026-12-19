import test from 'node:test';
import assert from 'node:assert/strict';
import { decideAdaptiveEscalation } from '../agent/brain/adaptive-escalation.mjs';

const base = {
  tier: 'standard',
  source: 'compiler',
  diagnostics: [{ code: 'TYPECHECK_FAILED', message: 'Typecheck failed' }],
  repeats: 2,
  attemptsRemaining: 2,
  replansRemaining: 1,
  modelCallsRemaining: 4,
};

test('escalates once when repeated compiler evidence and all budgets justify it', () => {
  const result = decideAdaptiveEscalation(base);
  assert.equal(result.strategyChange, true);
  assert.equal(result.escalate, true);
  assert.equal(result.classification, 'high');
});

test('does not spend a stronger model on infrastructure failures', () => {
  const result = decideAdaptiveEscalation({
    ...base,
    source: 'network timeout',
    diagnostics: [{ code: 'HTTP_503', message: 'provider unavailable' }],
  });
  assert.equal(result.strategyChange, true);
  assert.equal(result.escalate, false);
  assert.equal(result.classification, 'infrastructure');
});

test('does not escalate without enough model-call budget', () => {
  const result = decideAdaptiveEscalation({ ...base, modelCallsRemaining: 1 });
  assert.equal(result.escalate, false);
  assert.match(result.reason, /insufficient model-call budget/);
});

test('does not escalate beyond the highest tier or per-run cap', () => {
  assert.equal(decideAdaptiveEscalation({ ...base, tier: 'deep' }).escalate, false);
  assert.equal(decideAdaptiveEscalation({ ...base, escalationsUsed: 1 }).escalate, false);
});

test('allows a strategy change without escalation when evidence is weak', () => {
  const result = decideAdaptiveEscalation({
    ...base,
    source: 'unknown',
    diagnostics: [{ code: 'UNKNOWN', message: 'something did not work' }],
    repeats: 1,
    guardStuck: true,
  });
  assert.equal(result.strategyChange, true);
  assert.equal(result.escalate, false);
});

test('never changes strategy after attempt or replan budget is exhausted', () => {
  assert.equal(decideAdaptiveEscalation({ ...base, attemptsRemaining: 0 }).strategyChange, false);
  assert.equal(decideAdaptiveEscalation({ ...base, replansRemaining: 0 }).strategyChange, false);
});

test('rejects unknown tiers', () => {
  assert.throws(() => decideAdaptiveEscalation({ ...base, tier: 'frontier' }), /tier must be/);
});
