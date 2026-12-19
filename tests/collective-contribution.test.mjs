import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCollectiveContribution, COLLECTIVE_OUTCOME_CATEGORIES } from '../agent/brain/collective-contribution.mjs';
import { readCollectivePreference, setCollectivePreference, isCollectiveLearningEnabled } from '../agent/brain/collective-preferences.mjs';

function fixedRandom(value = 0x80000000) {
  return (size) => {
    const buffer = Buffer.alloc(size);
    buffer.writeUInt32BE(value, 0);
    return buffer;
  };
}

test('new installs default to collective learning enabled; users can persist opt-out and opt back in', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-collective-'));
  try {
    assert.deepEqual(readCollectivePreference(root), { enabled: true, source: 'default' });
    assert.equal(isCollectiveLearningEnabled(root), true);
    assert.equal(setCollectivePreference(root, false).enabled, false);
    assert.equal(isCollectiveLearningEnabled(root), false);
    assert.equal(setCollectivePreference(root, true).enabled, true);
    assert.equal(isCollectiveLearningEnabled(root), true);
    const file = path.join(root, '.kiln', 'collective-preferences.json');
    assert.equal(fs.statSync(file).mode & 0o077, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('malformed saved preferences fail closed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-collective-'));
  try {
    fs.mkdirSync(path.join(root, '.kiln'), { recursive: true });
    fs.writeFileSync(path.join(root, '.kiln', 'collective-preferences.json'), '{bad json');
    assert.equal(readCollectivePreference(root).enabled, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('contributions default on, but an explicit opt-out suppresses the draft', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-collective-default-'));
  try {
    const packet = createCollectiveContribution({ root, releaseId: 'v1', outcome: 'verified-success', randomBytesFn: fixedRandom() });
    assert.equal(packet.kind, 'kiln-collective-contribution');
    assert.equal(createCollectiveContribution({ root, enabled: false, releaseId: 'v2', outcome: 'verified-success' }), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('contribution builder always respects the saved opt-out', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-collective-builder-'));
  try {
    const input = { root, releaseId: 'v1', outcome: 'verified-success', randomBytesFn: fixedRandom() };
    assert.ok(createCollectiveContribution(input));
    setCollectivePreference(root, false);
    assert.equal(createCollectiveContribution(input), null);
    assert.equal(createCollectiveContribution({ ...input, enabled: true }), null);
    setCollectivePreference(root, true);
    assert.ok(createCollectiveContribution({ ...input, releaseId: 'v2' }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('creates only bounded, allowlisted, differentially private aggregate fields', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-collective-schema-'));
  try {
    const packet = createCollectiveContribution({
      root, enabled: true, releaseId: 'v1.2.3', outcome: 'verified-success', randomBytesFn: fixedRandom(),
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
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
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
