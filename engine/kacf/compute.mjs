/**
 * Kiln Adaptive Compute Fabric (KACF)
 *
 * Reference policy for token-adaptive execution. This module does not perform
 * neural inference; it turns calibrated model signals into a bounded execution
 * plan for a future first-party KACF runtime.
 *
 * All diagnostic signals are normalized to [0, 1]. Missing signals are not
 * silently treated as confidence: the demand score is computed from available
 * signals and early exit remains disabled unless its required evidence exists.
 */

export const KACF_VERSION = '0.1.0';

const SIGNAL_WEIGHTS = Object.freeze({
  uncertainty: 0.28,
  disagreement: 0.22,
  complexity: 0.18,
  retrievalGap: 0.10,
  novelty: 0.06,
  risk: 0.16,
});

const REQUIRED_EARLY_EXIT_SIGNALS = Object.freeze([
  'uncertainty',
  'disagreement',
  'risk',
  'calibratedConfidence',
]);

const DEPTH_THRESHOLDS = Object.freeze([
  { max: 0.20, depth: 1 },
  { max: 0.42, depth: 2 },
  { max: 0.68, depth: 3 },
  { max: 1, depth: 4 },
]);

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function positiveInteger(value, fallback, name) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return value;
}

function nonNegativeInteger(value, fallback, name) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
  return value;
}

function normalizeSignals(signals) {
  if (!signals || typeof signals !== 'object' || Array.isArray(signals)) {
    throw new TypeError('signals must be an object');
  }

  const values = {};
  for (const name of ['uncertainty', 'disagreement', 'complexity', 'novelty', 'risk']) {
    if (isFiniteNumber(signals[name])) values[name] = clamp01(signals[name]);
  }

  if (isFiniteNumber(signals.retrievalGap)) {
    values.retrievalGap = clamp01(signals.retrievalGap);
  } else if (isFiniteNumber(signals.retrievalCoverage)) {
    values.retrievalGap = 1 - clamp01(signals.retrievalCoverage);
  }

  if (isFiniteNumber(signals.calibratedConfidence)) {
    values.calibratedConfidence = clamp01(signals.calibratedConfidence);
  }

  return values;
}

/**
 * Score the need for additional computation from model-observable signals.
 * The score is not a probability of correctness and must be calibrated against
 * held-out tasks before being used to skip computation in a release build.
 */
export function scoreComputeDemand(signals = {}) {
  const normalized = normalizeSignals(signals);
  const present = Object.keys(SIGNAL_WEIGHTS).filter((name) =>
    isFiniteNumber(normalized[name]),
  );
  const missingSignals = Object.keys(SIGNAL_WEIGHTS).filter((name) =>
    !isFiniteNumber(normalized[name]),
  );

  const totalWeight = present.reduce((sum, name) => sum + SIGNAL_WEIGHTS[name], 0);
  const score = totalWeight > 0
    ? present.reduce((sum, name) => sum + normalized[name] * SIGNAL_WEIGHTS[name], 0) / totalWeight
    : 0.5;

  return {
    score: Number(clamp01(score).toFixed(6)),
    components: normalized,
    presentSignals: present,
    missingSignals,
    riskFloor: (normalized.risk ?? 0) >= 0.75,
    // An empty or poorly instrumented model must not be mistaken for an easy token.
    conservativeDefault: present.length === 0,
  };
}

function depthForScore(score) {
  return DEPTH_THRESHOLDS.find((threshold) => score <= threshold.max)?.depth ?? 4;
}

function normalizeSpecialists(specialists) {
  if (!Array.isArray(specialists)) {
    throw new TypeError('specialists must be an array');
  }

  const seen = new Set();
  return specialists.map((specialist) => {
    if (!specialist || typeof specialist !== 'object' || Array.isArray(specialist)) {
      throw new TypeError('each specialist must be an object');
    }
    const id = typeof specialist.id === 'string' ? specialist.id.trim() : '';
    if (!id) throw new TypeError('specialist id must be a non-empty string');
    if (seen.has(id)) throw new Error(`duplicate specialist id: ${id}`);
    seen.add(id);

    const relevance = isFiniteNumber(specialist.relevance) ? clamp01(specialist.relevance) : 0;
    const confidence = isFiniteNumber(specialist.confidence) ? clamp01(specialist.confidence) : 0;
    const computeUnits = specialist.computeUnits === undefined ? 1 : specialist.computeUnits;
    if (!Number.isSafeInteger(computeUnits) || computeUnits < 1) {
      throw new RangeError(`specialist ${id} computeUnits must be a positive safe integer`);
    }

    return {
      id,
      relevance,
      confidence,
      computeUnits,
      priority: (relevance * confidence) / computeUnits,
    };
  });
}

/**
 * Produce a bounded execution plan for one token.
 *
 * The core path always runs. Specialist cells occupy residual compute slots;
 * they replace generic residual work rather than silently exceeding the budget.
 * A risk floor asks for maximum available depth; it is not a safety guarantee.
 */
export function planTokenCompute({
  signals = {},
  specialists = [],
  limits = {},
} = {}) {
  const demand = scoreComputeDemand(signals);
  const normalized = demand.components;

  const maxDepth = Math.min(4, positiveInteger(limits.maxDepth, 4, 'maxDepth'));
  const maxComputeUnits = positiveInteger(limits.maxComputeUnits, 4, 'maxComputeUnits');
  const maxSpecialists = Math.min(
    3,
    nonNegativeInteger(limits.maxSpecialists, 3, 'maxSpecialists'),
  );
  const minCellPriority = limits.minCellPriority === undefined ? 0.12 : limits.minCellPriority;
  if (!isFiniteNumber(minCellPriority) || minCellPriority < 0 || minCellPriority > 1) {
    throw new RangeError('minCellPriority must be a finite number in [0, 1]');
  }

  const desiredDepth = Math.min(maxDepth, depthForScore(demand.score));
  const requestedDepth = demand.riskFloor ? maxDepth : desiredDepth;
  const requestedResidualStages = Math.max(0, requestedDepth - 1);
  // One unit is reserved for the always-on core. Specialists consume these
  // residual slots, so activating them never exceeds the declared compute cap.
  const residualStages = Math.min(requestedResidualStages, maxComputeUnits - 1);
  let remainingResidualUnits = residualStages;
  const budgetLimited = residualStages < requestedResidualStages;

  const candidates = normalizeSpecialists(specialists)
    .filter((cell) => cell.relevance * cell.confidence >= minCellPriority)
    .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));

  const selectedSpecialists = [];
  const deferredSpecialists = [];

  for (const cell of candidates) {
    if (selectedSpecialists.length >= maxSpecialists) {
      deferredSpecialists.push(cell.id);
      continue;
    }
    if (cell.computeUnits > remainingResidualUnits) {
      deferredSpecialists.push(cell.id);
      continue;
    }
    selectedSpecialists.push(cell.id);
    remainingResidualUnits -= cell.computeUnits;
  }

  const genericResidualStages = remainingResidualUnits;
  const risk = normalized.risk ?? null;
  const uncertainty = normalized.uncertainty ?? null;
  const disagreement = normalized.disagreement ?? null;
  const confidence = normalized.calibratedConfidence ?? null;
  const earlyExitEvidencePresent = REQUIRED_EARLY_EXIT_SIGNALS.every(
    (name) => isFiniteNumber(normalized[name]),
  );
  const earlyExitEligible =
    residualStages === 0 &&
    earlyExitEvidencePresent &&
    confidence >= 0.97 &&
    uncertainty <= 0.10 &&
    disagreement <= 0.05 &&
    risk <= 0.20 &&
    !budgetLimited;

  const reasonCodes = [];
  if (demand.conservativeDefault) reasonCodes.push('insufficient-diagnostics');
  if (demand.score >= 0.68) reasonCodes.push('high-compute-demand');
  else if (demand.score <= 0.20) reasonCodes.push('low-compute-demand');
  if ((normalized.disagreement ?? 0) >= 0.35) reasonCodes.push('model-disagreement');
  if ((normalized.retrievalGap ?? 0) >= 0.5) reasonCodes.push('retrieval-gap');
  if (demand.riskFloor) reasonCodes.push('risk-floor');
  if (selectedSpecialists.length > 0) reasonCodes.push('specialist-activation');
  if (budgetLimited) reasonCodes.push('compute-budget-limited');
  if (earlyExitEligible) reasonCodes.push('calibrated-early-exit');

  const needsVerification =
    (risk ?? 0) >= 0.5 ||
    (budgetLimited && demand.score >= 0.5) ||
    (confidence !== null && confidence < 0.8);

  return {
    version: KACF_VERSION,
    demand,
    execution: {
      core: true,
      requestedDepth,
      effectiveDepth: 1 + residualStages,
      residualStages,
      genericResidualStages,
      selectedSpecialists,
      deferredSpecialists,
      totalComputeUnits: 1 + residualStages,
      maxComputeUnits,
      earlyExitEligible,
      needsVerification,
      budgetLimited,
      // A budget ceiling must not turn an unresolved high-demand token into a
      // falsely confident result. The caller can defer, verify, or abstain.
      unresolvedAtBudget: budgetLimited && (demand.score >= 0.5 || demand.riskFloor),
    },
    reasonCodes,
  };
}
