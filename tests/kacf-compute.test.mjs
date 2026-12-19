import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KACF_VERSION,
  planTokenCompute,
  scoreComputeDemand,
} from '../engine/kacf/compute.mjs';

const lowDemand = {
  uncertainty: 0.04,
  disagreement: 0.02,
  complexity: 0.08,
  retrievalCoverage: 0.98,
  novelty: 0.03,
  risk: 0.02,
};

const trustworthyLowDemand = {
  ...lowDemand,
  calibratedConfidence: 0.995,
};

const highDemand = {
  uncertainty: 0.92,
  disagreement: 0.88,
  complexity: 0.95,
  retrievalGap: 0.82,
  novelty: 0.8,
  risk: 0.9,
};

test('KACF scores compute demand from available normalized signals', () => {
  const score = scoreComputeDemand({
    uncertainty: 0.8,
    disagreement: 0.4,
    retrievalCoverage: 0.25,
  });

  assert.ok(score.score > 0.5 && score.score < 1);
  assert.deepEqual(score.presentSignals, ['uncertainty', 'disagreement', 'retrievalGap']);
  assert.ok(score.missingSignals.includes('risk'));
  assert.equal(score.riskFloor, false);
  assert.equal(score.conservativeDefault, false);
});

test('missing diagnostics use a conservative demand score, never a free early exit', () => {
  const score = scoreComputeDemand({});
  const plan = planTokenCompute();

  assert.equal(score.score, 0.5);
  assert.equal(score.conservativeDefault, true);
  assert.equal(plan.version, KACF_VERSION);
  assert.equal(plan.execution.core, true);
  assert.equal(plan.execution.earlyExitEligible, false);
  assert.ok(plan.execution.effectiveDepth > 1);
  assert.ok(plan.reasonCodes.includes('insufficient-diagnostics'));
});

test('calibrated easy tokens may use the core path without residual computation', () => {
  const plan = planTokenCompute({ signals: trustworthyLowDemand });

  assert.equal(plan.demand.score < 0.2, true);
  assert.equal(plan.execution.effectiveDepth, 1);
  assert.equal(plan.execution.residualStages, 0);
  assert.equal(plan.execution.earlyExitEligible, true);
  assert.ok(plan.reasonCodes.includes('calibrated-early-exit'));
});

test('low demand alone is not enough to authorize early exit', () => {
  const plan = planTokenCompute({ signals: lowDemand });

  assert.equal(plan.execution.effectiveDepth, 1);
  assert.equal(plan.execution.earlyExitEligible, false);
});

test('high risk forces the deepest available path and activates relevant specialist cells', () => {
  const plan = planTokenCompute({
    signals: highDemand,
    specialists: [
      { id: 'code', relevance: 0.95, confidence: 0.95 },
      { id: 'math', relevance: 0.9, confidence: 0.9 },
      { id: 'planning', relevance: 0.85, confidence: 0.9 },
      { id: 'irrelevant', relevance: 0.1, confidence: 0.1 },
    ],
  });

  assert.equal(plan.demand.riskFloor, true);
  assert.equal(plan.execution.requestedDepth, 4);
  assert.equal(plan.execution.effectiveDepth, 4);
  assert.deepEqual(plan.execution.selectedSpecialists, ['code', 'math', 'planning']);
  assert.equal(plan.execution.genericResidualStages, 0);
  assert.equal(plan.execution.totalComputeUnits, 4);
  assert.ok(plan.execution.needsVerification);
  assert.ok(plan.reasonCodes.includes('risk-floor'));
  assert.ok(plan.reasonCodes.includes('specialist-activation'));
});

test('specialist cells occupy residual slots rather than exceeding the compute budget', () => {
  const plan = planTokenCompute({
    signals: highDemand,
    specialists: [
      { id: 'expensive', relevance: 1, confidence: 1, computeUnits: 3 },
      { id: 'cheap-a', relevance: 0.9, confidence: 0.9 },
      { id: 'cheap-b', relevance: 0.8, confidence: 0.8 },
    ],
    limits: { maxComputeUnits: 3 },
  });

  assert.equal(plan.execution.totalComputeUnits, 3);
  assert.ok(plan.execution.totalComputeUnits <= plan.execution.maxComputeUnits);
  assert.deepEqual(plan.execution.selectedSpecialists, ['cheap-a', 'cheap-b']);
  assert.ok(plan.execution.deferredSpecialists.includes('expensive'));
});

test('hard compute ceilings remain hard and expose unresolved high-demand work', () => {
  const plan = planTokenCompute({
    signals: highDemand,
    limits: { maxComputeUnits: 2 },
  });

  assert.equal(plan.execution.requestedDepth, 4);
  assert.equal(plan.execution.effectiveDepth, 2);
  assert.equal(plan.execution.totalComputeUnits, 2);
  assert.equal(plan.execution.budgetLimited, true);
  assert.equal(plan.execution.unresolvedAtBudget, true);
  assert.equal(plan.execution.earlyExitEligible, false);
  assert.ok(plan.reasonCodes.includes('compute-budget-limited'));
});

test('risk is not silently ignored when the operator lowers maximum depth', () => {
  const plan = planTokenCompute({
    signals: highDemand,
    limits: { maxDepth: 2, maxComputeUnits: 4 },
  });

  assert.equal(plan.execution.requestedDepth, 2);
  assert.equal(plan.execution.effectiveDepth, 2);
  assert.equal(plan.execution.budgetLimited, false);
  assert.ok(plan.execution.needsVerification);
});

test('specialist routing can be disabled without disabling the shared residual path', () => {
  const plan = planTokenCompute({
    signals: highDemand,
    specialists: [{ id: 'code', relevance: 1, confidence: 1 }],
    limits: { maxSpecialists: 0 },
  });

  assert.deepEqual(plan.execution.selectedSpecialists, []);
  assert.ok(plan.execution.deferredSpecialists.includes('code'));
  assert.equal(plan.execution.genericResidualStages, 3);
  assert.equal(plan.execution.totalComputeUnits, 4);
});

test('duplicate specialist ids and malformed compute budgets are rejected', () => {
  assert.throws(() => planTokenCompute({
    signals: highDemand,
    specialists: [
      { id: 'same', relevance: 1, confidence: 1 },
      { id: 'same', relevance: 1, confidence: 1 },
    ],
  }), /duplicate specialist id/);

  assert.throws(() => planTokenCompute({ limits: { maxComputeUnits: 0 } }), /positive safe integer/);
  assert.throws(() => planTokenCompute({ limits: { maxSpecialists: -1 } }), /non-negative safe integer/);
});
