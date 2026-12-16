import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeRunOutcomes } from '../agent/brain/run-outcomes.mjs';

test('counts successful runs and repairs only from verifier evidence', () => {
  const report = summarizeRunOutcomes([
    { events: [
      { type: 'verify', data: { passed: false, attempt: 1 } },
      { type: 'verify', data: { passed: true, attempt: 2 } },
      { type: 'run-outcome', data: { ok: true, attempts: 2, replans: 1, acceptancePassed: true, uiPassed: true } },
    ] },
    { events: [
      { type: 'verify', data: { passed: true, attempt: 1 } },
      { type: 'run-outcome', data: { ok: false, reason: 'later failure', attempts: 1 } },
    ] },
  ]);
  assert.equal(report.runs, 2);
  assert.deepEqual(report.results.map((run) => run.ok), [true, false]);
  assert.equal(report.successRate, 0.5);
  assert.deepEqual(report.results.map((run) => run.ok), [true, false]);
  assert.equal(report.finalVerificationRate, 0.5);
  assert.equal(report.repairedRuns, 1);
  assert.equal(report.regressionRuns, 1);
  assert.equal(report.meanAttempts, 1.5);
});

test('ignores traces without an explicit run-outcome event', () => {
  const report = summarizeRunOutcomes([[{ type: 'verify', data: { passed: true } }]]);
  assert.equal(report.runs, 0);
  assert.equal(report.successRate, null);
});

test('does not infer verification success from run success or synthesis text', () => {
  const report = summarizeRunOutcomes([{ events: [
    { type: 'synthesis', data: { status: 'success', headline: 'Done!' } },
    { type: 'run-outcome', data: { ok: true, attempts: 1 } },
  ] }]);
  assert.equal(report.successfulRuns, 1);
  assert.equal(report.finalVerificationRate, 0);
  assert.equal(report.results[0].finalVerificationPassed, null);
});

test('bounds input count and tolerates malformed trace entries', () => {
  assert.equal(summarizeRunOutcomes([null, {}, { events: [] }]).runs, 0);
  assert.throws(() => summarizeRunOutcomes({}), /traces must be an array/);
});
