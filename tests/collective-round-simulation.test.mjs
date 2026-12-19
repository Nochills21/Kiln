import test from 'node:test';
import assert from 'node:assert/strict';
import {
  simulateCollectiveRound,
  COLLECTIVE_SIMULATION_STAGES,
} from '../agent/brain/collective-round-simulation.mjs';

function participants(count = 60) {
  return Array.from({ length: count }, (_, index) => ({
    id: `synthetic-${index + 1}`,
    vector: [1, 0, 0, 0],
  }));
}

test('accepts a synthetic round only after every lifecycle stage retains the cohort', () => {
  const result = simulateCollectiveRound({ roundId: 'round-001', participants: participants() });
  assert.equal(result.outcome, 'accepted');
  assert.equal(result.cryptographyExecuted, false);
  assert.equal(result.aggregate, null);
  assert.equal(result.completedParticipants, 60);
  assert.deepEqual(result.stageResults.map((item) => item.stage), COLLECTIVE_SIMULATION_STAGES);
  assert.deepEqual(result.nextState.seenRoundIds, ['round-001']);
});

test('aborts when dropouts at any protocol stage cross the minimum cohort floor', () => {
  for (const stage of COLLECTIVE_SIMULATION_STAGES) {
    const result = simulateCollectiveRound({
      roundId: `dropout-${stage}`,
      participants: participants(),
      dropoutsByStage: { [stage]: 11 },
    });
    assert.equal(result.outcome, 'aborted', stage);
    assert.match(result.reason, /below minimum/, stage);
    assert.equal(result.aggregate, null);
  }
});

test('rejects malformed vectors and duplicate participant identities without exposing them', () => {
  const input = participants();
  input[0].vector = [1, 2];
  input[1].vector = [1, -1, 0, 0];
  input[2].vector = [1, Number.NaN, 0, 0];
  input[3].id = input[4].id;
  const result = simulateCollectiveRound({ roundId: 'malformed-001', participants: input });
  assert.equal(result.outcome, 'accepted');
  assert.equal(result.malformedParticipants, 4);
  assert.equal(result.participantCount, 56);
  assert.equal(JSON.stringify(result).includes('synthetic-'), false);
});

test('rejects replay after coordinator restart using the persisted round-history snapshot', () => {
  const first = simulateCollectiveRound({ roundId: 'round-restart', participants: participants() });
  const restarted = simulateCollectiveRound({
    roundId: 'round-restart',
    participants: participants(),
    seenRoundIds: first.nextState.seenRoundIds,
  });
  assert.equal(restarted.outcome, 'rejected');
  assert.match(restarted.reason, /replay/);
});

test('fails closed when a dropout declaration is invalid or the cohort falls below 50', () => {
  const invalid = simulateCollectiveRound({
    roundId: 'invalid-dropout',
    participants: participants(),
    dropoutsByStage: { setup: -1 },
  });
  assert.equal(invalid.outcome, 'aborted');
  assert.match(invalid.reason, /invalid dropout/);

  const small = simulateCollectiveRound({
    roundId: 'small-cohort',
    participants: participants(49),
  });
  assert.equal(small.outcome, 'aborted');
  assert.match(small.reason, /below minimum/);
});

test('refuses weakened cohort policy and invalid replay snapshots', () => {
  assert.equal(simulateCollectiveRound({
    roundId: 'weak-policy',
    participants: participants(),
    minimumCohortSize: 5,
  }).outcome, 'rejected');
  assert.equal(simulateCollectiveRound({
    roundId: 'bad-history',
    participants: participants(),
    seenRoundIds: ['bad id'],
  }).outcome, 'rejected');
});


test('rejects malformed dropout schedules and non-string identifiers', () => {
  assert.equal(simulateCollectiveRound({
    roundId: 'bad-dropouts',
    participants: participants(),
    dropoutsByStage: null,
  }).outcome, 'rejected');
  assert.equal(simulateCollectiveRound({
    roundId: 'unknown-stage',
    participants: participants(),
    dropoutsByStage: { finalization: 0 },
  }).outcome, 'rejected');
  assert.equal(simulateCollectiveRound({
    roundId: 123,
    participants: participants(),
  }).outcome, 'rejected');
});
