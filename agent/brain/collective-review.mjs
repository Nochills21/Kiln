const OUTCOMES = Object.freeze([
  'verified-success',
  'verified-repair',
  'verified-failure',
  'regression',
]);

/**
 * Conservative anomaly screen for an already verified, coordinator-signed
 * aggregate. It can hold suspicious aggregates for review; it cannot identify
 * malicious clients or prove that a cohort is Sybil-resistant.
 *
 * This function never authorizes a release. A clean result means only that
 * these coarse aggregate checks found no obvious anomaly.
 */
export function assessCollectiveAggregateForReview(report, {
  minimumCohortSize = 50,
  maximumNoiseDeviation,
  dominantShareThreshold = 0.98,
} = {}) {
  const hold = (flags) => ({
    decision: 'hold-for-review',
    releaseEligible: false,
    flags,
  });

  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return hold(['invalid-report']);
  }
  const participantCount = report.participantCount;
  if (!Number.isSafeInteger(participantCount) ||
      !Number.isSafeInteger(minimumCohortSize) ||
      minimumCohortSize < 50 ||
      participantCount < minimumCohortSize ||
      participantCount > 1_000_000) {
    return hold(['invalid-or-undersized-cohort']);
  }
  if (!report.counts || typeof report.counts !== 'object' ||
      Array.isArray(report.counts) ||
      Object.keys(report.counts).sort().join(',') !== [...OUTCOMES].sort().join(',')) {
    return hold(['invalid-outcome-vector']);
  }
  const values = OUTCOMES.map((key) => report.counts[key]);
  if (values.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
    return hold(['invalid-outcome-count']);
  }
  const deviation = maximumNoiseDeviation === undefined
    ? Math.max(20, Math.ceil(participantCount * 0.25))
    : maximumNoiseDeviation;
  if (!Number.isFinite(deviation) || deviation < 0 || deviation > participantCount) {
    return hold(['invalid-review-policy']);
  }
  if (!Number.isFinite(dominantShareThreshold) ||
      dominantShareThreshold <= 0.5 || dominantShareThreshold > 1) {
    return hold(['invalid-review-policy']);
  }

  const total = values.reduce((sum, value) => sum + value, 0);
  const flags = [];
  if (total < Math.max(0, participantCount - deviation) ||
      total > participantCount + deviation) {
    flags.push('aggregate-total-outside-noise-envelope');
  }
  if (values.some((value) => value > participantCount + deviation)) {
    flags.push('single-outcome-exceeds-cohort-envelope');
  }
  if (total > 0 && Math.max(...values) / total >= dominantShareThreshold) {
    flags.push('extreme-outcome-concentration');
  }

  return {
    decision: flags.length ? 'hold-for-review' : 'manual-review-eligible',
    releaseEligible: false,
    flags,
    participantCount,
    aggregateTotal: Number(total.toFixed(4)),
    noiseDeviationAllowance: deviation,
    note: 'No automatic release approval. This coarse screen cannot detect collusion, Sybil identities, or truthful versus fabricated client outcomes.',
  };
}

export const COLLECTIVE_REVIEW_OUTCOMES = OUTCOMES;
