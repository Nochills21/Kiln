/**
 * Evidence-gated escalation policy for bounded agent runs.
 *
 * This module decides whether a failed run deserves a higher reasoning tier.
 * It does not execute models, change retry limits, or override the circuit
 * breaker. The orchestrator remains the sole owner of execution and budgets.
 */

const TIERS = ['fast', 'standard', 'deep'];
const INFRASTRUCTURE = /rate.?limit|too many requests|429|timeout|timed out|connection reset|econn|network|dns|provider unavailable|service unavailable|502|503|504|authentication|unauthorized|401|403/;
const HIGH_SIGNAL = /type.?check|compile|compiler|syntax|build failed|runtime|uncaught|static verification|import resolution|module not found/;
const MEDIUM_SIGNAL = /acceptance|regression|test failed|playwright|interaction|visual|ui|qa|diagnostic|assertion/;

function boundedInteger(value, fallback = 0) {
  return Number.isInteger(value) ? Math.max(0, value) : fallback;
}

function classifyFailure(source, diagnostics) {
  const text = [
    source,
    ...(Array.isArray(diagnostics) ? diagnostics.slice(0, 12).flatMap((item) => [
      item?.stage, item?.code, item?.message,
    ]) : []),
  ].filter(Boolean).join(' ').toLowerCase();
  if (INFRASTRUCTURE.test(text)) return 'infrastructure';
  if (HIGH_SIGNAL.test(text)) return 'high';
  if (MEDIUM_SIGNAL.test(text)) return 'medium';
  return 'unknown';
}

/**
 * @returns {{strategyChange:boolean, escalate:boolean, classification:string, reason:string}}
 */
export function decideAdaptiveEscalation({
  tier = 'standard',
  source = 'unknown',
  diagnostics = [],
  repeats = 1,
  guardStuck = false,
  breakerRequested = false,
  attemptsRemaining = 0,
  replansRemaining = 0,
  modelCallsRemaining = 0,
  escalationsUsed = 0,
  maxEscalations = 1,
} = {}) {
  if (!TIERS.includes(tier)) throw new TypeError('tier must be fast, standard or deep');
  const classification = classifyFailure(source, diagnostics);
  const repeated = boundedInteger(repeats, 1) >= 2;
  const stuck = guardStuck === true;
  const strategyChange = (repeated || stuck || breakerRequested === true)
    && boundedInteger(attemptsRemaining) > 0
    && boundedInteger(replansRemaining) > 0;
  const strongerTierAvailable = TIERS.indexOf(tier) < TIERS.length - 1;
  const escalationSlotAvailable = boundedInteger(escalationsUsed) < boundedInteger(maxEscalations);
  const enoughCalls = boundedInteger(modelCallsRemaining) >= 2;
  const actionableFailure = classification === 'high' || classification === 'medium'
    || (classification === 'unknown' && repeated);
  const infrastructureFailure = classification === 'infrastructure';

  const escalate = strategyChange
    && strongerTierAvailable
    && escalationSlotAvailable
    && enoughCalls
    && actionableFailure
    && !infrastructureFailure;

  let reason = 'continue with the current tier';
  if (!strategyChange) reason = 'no bounded strategy change is justified or no retry budget remains';
  else if (infrastructureFailure) reason = 'infrastructure failure: do not spend a stronger model on a provider or network outage';
  else if (!strongerTierAvailable) reason = 'already at the highest reasoning tier';
  else if (!escalationSlotAvailable) reason = 'per-run escalation limit reached';
  else if (!enoughCalls) reason = 'insufficient model-call budget for escalation and a useful follow-up';
  else if (!actionableFailure) reason = 'failure evidence is too weak to justify escalation';
  else reason = 'verification evidence and remaining budgets justify one higher reasoning tier';

  return Object.freeze({
    strategyChange,
    escalate,
    classification,
    reason,
    repeated,
    guardStuck: stuck,
    attemptsRemaining: boundedInteger(attemptsRemaining),
    replansRemaining: boundedInteger(replansRemaining),
    modelCallsRemaining: boundedInteger(modelCallsRemaining),
  });
}
