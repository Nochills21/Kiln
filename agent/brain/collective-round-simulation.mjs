const STAGES = Object.freeze(['setup', 'key-sharing', 'masked-vectors', 'unmasking']);
const OUTCOMES = Object.freeze(['accepted', 'aborted', 'rejected']);
const IDENTIFIER = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_PARTICIPANTS = 10000;
const VECTOR_LENGTH = 4;
const MAX_VECTOR_VALUE = 1_000_000;

/**
 * Deterministic control-plane simulation for synthetic collective rounds.
 *
 * This deliberately does not implement cryptography, mask vectors, aggregate
 * values, or model Flower's wire protocol. It validates only round lifecycle
 * policy and message shape so that failure handling can be tested safely.
 */
export function simulateCollectiveRound({
  roundId,
  participants = [],
  minimumCohortSize = 50,
  dropoutsByStage = {},
  seenRoundIds = [],
} = {}) {
  const reject = (reason) => ({
    outcome: 'rejected',
    simulationOnly: true,
    cryptographyExecuted: false,
    aggregate: null,
    reason,
  });

  if (typeof roundId !== 'string' || !IDENTIFIER.test(roundId)) return reject('round identifier is invalid');
  if (!Number.isSafeInteger(minimumCohortSize) || minimumCohortSize < 50 || minimumCohortSize > MAX_PARTICIPANTS) {
    return reject('minimum cohort policy must be between 50 and 10000');
  }
  if (!Array.isArray(participants) || participants.length > MAX_PARTICIPANTS) {
    return reject('participant list is invalid or exceeds the simulation limit');
  }
  if (!Array.isArray(seenRoundIds) || seenRoundIds.length > MAX_PARTICIPANTS ||
      seenRoundIds.some((id) => typeof id !== 'string' || !IDENTIFIER.test(id))) {
    return reject('round history snapshot is invalid');
  }
  if (!dropoutsByStage || typeof dropoutsByStage !== 'object' || Array.isArray(dropoutsByStage) ||
      Object.keys(dropoutsByStage).some((stage) => !STAGES.includes(stage))) {
    return reject('dropout schedule is invalid');
  }
  if (seenRoundIds.includes(roundId)) return reject('round replay detected');

  const history = [...new Set([...seenRoundIds, roundId])];
  const ids = new Set();
  let validParticipants = 0;
  let malformedParticipants = 0;
  for (const participant of participants) {
    if (!participant || typeof participant !== 'object' || Array.isArray(participant) ||
        typeof participant.id !== 'string' || !IDENTIFIER.test(participant.id) || ids.has(participant.id)) {
      malformedParticipants += 1;
      continue;
    }
    ids.add(participant.id);
    const vector = participant.vector;
    const validVector = Array.isArray(vector) && vector.length === VECTOR_LENGTH &&
      vector.every((value) => Number.isFinite(value) && value >= 0 && value <= MAX_VECTOR_VALUE);
    if (!validVector) {
      malformedParticipants += 1;
      continue;
    }
    validParticipants += 1;
  }

  let active = validParticipants;
  const stageResults = [];
  for (const stage of STAGES) {
    const dropoutCount = dropoutsByStage[stage] ?? 0;
    if (!Number.isSafeInteger(dropoutCount) || dropoutCount < 0 || dropoutCount > active) {
      return {
        outcome: 'aborted',
        simulationOnly: true,
        cryptographyExecuted: false,
        aggregate: null,
        reason: `invalid dropout count at ${stage}`,
        malformedParticipants,
        stageResults,
        nextState: { seenRoundIds: history },
      };
    }
    active -= dropoutCount;
    stageResults.push({ stage, participantsRemaining: active, dropped: dropoutCount });
    if (active < minimumCohortSize) {
      return {
        outcome: 'aborted',
        simulationOnly: true,
        cryptographyExecuted: false,
        aggregate: null,
        reason: `cohort fell below minimum during ${stage}`,
        malformedParticipants,
        stageResults,
        nextState: { seenRoundIds: history },
      };
    }
  }

  return {
    outcome: 'accepted',
    simulationOnly: true,
    cryptographyExecuted: false,
    aggregate: null,
    reason: 'synthetic round lifecycle passed; no secure aggregation was executed',
    participantCount: validParticipants,
    malformedParticipants,
    completedParticipants: active,
    stageResults,
    nextState: { seenRoundIds: history },
  };
}

export const COLLECTIVE_SIMULATION_STAGES = STAGES;
export const COLLECTIVE_SIMULATION_OUTCOMES = OUTCOMES;
