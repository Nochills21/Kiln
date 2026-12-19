import test from 'node:test';
import assert from 'node:assert/strict';
import { assessCollectiveAggregateForReview } from '../agent/brain/collective-review.mjs';

function report(overrides = {}) {
  return {
    participantCount: 100,
    counts: {
      'verified-success': 45,
      'verified-repair': 25,
      'verified-failure': 20,
      regression: 10,
    },
    ...overrides,
  };
}

test('ordinary noisy aggregate remains eligible only for manual review', () => {
  const result = assessCollectiveAggregateForReview(report());
  assert.equal(result.decision, 'manual-review-eligible');
  assert.equal(result.releaseEligible, false);
  assert.deepEqual(result.flags, []);
});

test('extreme aggregate total is held for review', () => {
  const result = assessCollectiveAggregateForReview(report({
    counts: {
      'verified-success': 150,
      'verified-repair': 80,
      'verified-failure': 20,
      regression: 10,
    },
  }));
  assert.equal(result.decision, 'hold-for-review');
  assert.ok(result.flags.includes('aggregate-total-outside-noise-envelope'));
});

test('extreme concentration is held, not silently accepted', () => {
  const result = assessCollectiveAggregateForReview(report({
    counts: {
      'verified-success': 99,
      'verified-repair': 0.2,
      'verified-failure': 0.2,
      regression: 0.2,
    },
  }));
  assert.ok(result.flags.includes('extreme-outcome-concentration'));
  assert.equal(result.releaseEligible, false);
});

test('invalid, undersized, malformed and non-finite reports fail closed', () => {
  const cases = [
    null,
    report({ participantCount: 49 }),
    report({ counts: { 'verified-success': 1 } }),
    report({ counts: {
      'verified-success': NaN,
      'verified-repair': 1,
      'verified-failure': 1,
      regression: 1,
    } }),
    report({ counts: {
      'verified-success': -1,
      'verified-repair': 1,
      'verified-failure': 1,
      regression: 1,
    } }),
  ];
  for (const candidate of cases) {
    const result = assessCollectiveAggregateForReview(candidate);
    assert.equal(result.decision, 'hold-for-review');
    assert.equal(result.releaseEligible, false);
  }
});

test('review policy rejects unsafe thresholds', () => {
  assert.equal(
    assessCollectiveAggregateForReview(report(), { dominantShareThreshold: 0.5 }).decision,
    'hold-for-review',
  );
  assert.equal(
    assessCollectiveAggregateForReview(report(), { maximumNoiseDeviation: -1 }).decision,
    'hold-for-review',
  );
});

test('no anomaly result never grants automatic release permission', () => {
  const result = assessCollectiveAggregateForReview(report());
  assert.equal(result.releaseEligible, false);
  assert.equal(Object.hasOwn(result, 'approved'), false);
});
