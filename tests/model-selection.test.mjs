import test from 'node:test';
import assert from 'node:assert/strict';
import {
  selectMeasuredFallback,
  selectModelsFromBenchmark,
  validateBenchmarkReport,
} from '../agent/brain/model-selection.mjs';

function report(summary) {
  return {
    schemaVersion: 1,
    benchmark: 'kiln-local-agent',
    createdAt: '2026-12-16T00:00:00.000Z',
    summary,
    results: [],
  };
}

const strong = {
  model: 'local-coder-b',
  tasks: 12,
  successes: 10,
  successRate: 10 / 12,
  medianDurationMs: 4_000,
  p90DurationMs: 8_000,
  averageModelCalls: 4,
};
const fast = {
  model: 'local-coder-a',
  tasks: 12,
  successes: 8,
  successRate: 8 / 12,
  medianDurationMs: 2_000,
  p90DurationMs: 3_000,
  averageModelCalls: 3,
};

test('model choice prioritizes conservative verified success over raw speed', () => {
  const result = selectModelsFromBenchmark(report([fast, strong]));
  assert.equal(result.recommendedModel, 'local-coder-b');
  assert.ok(result.candidates[0].confidenceLowerBound > result.candidates[1].confidenceLowerBound);
});

test('insufficient samples never produce a recommendation', () => {
  const result = selectModelsFromBenchmark(report([{ ...strong, tasks: 2, successes: 2, successRate: 1 }]));
  assert.equal(result.recommendedModel, null);
  assert.match(result.candidates[0].exclusions[0], /insufficient/);
});

test('resource-ineligible and over-latency models are excluded', () => {
  const result = selectModelsFromBenchmark(report([strong, fast]), {
    maxP90Ms: 5_000,
    resourcePlan: {
      modelCandidates: [
        { id: strong.model, fitsHostRamEstimate: false, estimatedTotalGb: 20 },
        { id: fast.model, fitsHostRamEstimate: true, estimatedTotalGb: 4 },
      ],
    },
  });
  assert.equal(result.recommendedModel, fast.model);
  assert.ok(result.candidates.find((item) => item.model === strong.model).exclusions.includes('model exceeds supplied host-memory estimate'));
});

test('fallback selects a different eligible measured model or abstains', () => {
  const data = report([strong, fast]);
  assert.equal(selectMeasuredFallback(data, strong.model), fast.model);
  assert.equal(selectMeasuredFallback(report([strong]), strong.model), null);
});

test('malformed benchmark reports and unsafe thresholds are rejected', () => {
  assert.throws(() => validateBenchmarkReport({ schemaVersion: 1 }), /expected/);
  assert.throws(() => selectModelsFromBenchmark(report([strong]), { minTasks: 0 }), /thresholds/);
  assert.throws(() => validateBenchmarkReport(report([{ ...strong, model: '' }])), /invalid/);
});
