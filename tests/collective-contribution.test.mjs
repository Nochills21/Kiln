import test from 'node:test';
import assert from 'node:assert/strict';
import { createCollectiveContribution, COLLECTIVE_OUTCOME_CATEGORIES } from '../agent/brain/collective-contribution.mjs';

function fixedRandom(value = 0x80000000) {
  return (size) => {
    const buffer = Buffer.alloc(size);
    buffer.writeUInt32BE(value, 0);
    return buffer;
  };
}

test('contributions are disabled by default and require explicit opt-in', () => {
  assert.equal(createCollectiveContribution({ releaseId: 'v1', outcome: 'verified-success' }), null);
  assert.equal(createCollectiveContribution({ enabled: false, releaseId: 'v1', outcome: 'verified-success' }), null);
});

test('creates only bounded, allowlisted, differentially private aggregate fields', () => {
  const packet = createCollectiveContribution({
    enabled: true, releaseId: 'v1.2.3', outcome: 'verified-success', randomBytesFn: fixedRandom(),
  });
  assert.equal(packet.kind, 'kiln-collective-contribution');
  assert.deepEqual(Object.keys(packet.counts), [...COLLECTIVE_OUTCOME_CATEGORIES]);
  assert.equal(packet.privacy.epsilon, 1);
  assert.equal(packet.privacy.delta, 0);
  assert.equal(packet.privacy.l1Sensitivity, 2);
  assert.equal(Object.values(packet.counts).every((value) => Number.isFinite(value) && value >= 0), true);
  assert.equal('userId' in packet, false);
  assert.equal('prompt' in packet, false);
  assert.equal('sourceCode' in packet, false);
  assert.equal('diagnostics' in packet, false);
});

test('rejects free-form categories and malformed release identifiers', () => {
  assert.throws(() => createCollectiveContribution({
    enabled: true, releaseId: 'v1', outcome: 'my private bug: secret',
  }), /approved aggregate outcome/);
  assert.throws(() => createCollectiveContribution({
    enabled: true, releaseId: '../private', outcome: 'verified-success',
  }), /releaseId/);
});

test('rejects a broken randomness source', () => {
  assert.throws(() => createCollectiveContribution({
    enabled: true, releaseId: 'v1', outcome: 'verified-success', randomBytesFn: () => Buffer.alloc(2),
  }), /four bytes/);
});
