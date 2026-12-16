import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  intelligenceReleaseSigningPayload,
  verifyIntelligenceRelease,
  verifyIntelligenceReleaseArtifacts,
} from '../agent/brain/intelligence-release.mjs';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const trustedKeys = { 'kiln-release-2026': publicKey };

function makeRelease(overrides = {}) {
  const bytes = Buffer.from('{"strategy":"conservative"}');
  const manifest = {
    schemaVersion: 1,
    kind: 'kiln-intelligence-release',
    releaseId: 'collective-1.0.0',
    sequence: 1,
    createdAt: '2026-12-16T12:00:00.000Z',
    minKilnVersion: '1.0.0',
    maxKilnVersion: '2.0.0',
    artifacts: [{
      path: 'strategies/default.json',
      kind: 'strategy-table',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      sizeBytes: bytes.length,
      license: 'CC0-1.0',
      provenance: 'Built from reviewed public aggregate evaluation data.',
    }],
    keyId: 'kiln-release-2026',
    ...overrides,
  };
  manifest.signature = sign(null, intelligenceReleaseSigningPayload(manifest), privateKey).toString('base64');
  return { manifest, bytes };
}

test('accepts a correctly signed compatible release with a pinned Ed25519 key', () => {
  const { manifest } = makeRelease();
  const result = verifyIntelligenceRelease(manifest, { trustedKeys, kilnVersion: '1.4.0', currentSequence: 0 });
  assert.equal(result.accepted, true);
  assert.equal(result.sequence, 1);
  assert.equal(result.artifactCount, 1);
});

test('rejects untrusted keys, modified manifests and invalid signatures', () => {
  const { manifest } = makeRelease();
  assert.equal(verifyIntelligenceRelease(manifest, { trustedKeys: {}, kilnVersion: '1.4.0' }).accepted, false);
  const changed = { ...manifest, releaseId: 'tampered' };
  assert.match(verifyIntelligenceRelease(changed, { trustedKeys, kilnVersion: '1.4.0' }).reason, /signature/);
  const bad = { ...manifest, signature: Buffer.alloc(64).toString('base64') };
  assert.match(verifyIntelligenceRelease(bad, { trustedKeys, kilnVersion: '1.4.0' }).reason, /signature/);
});

test('rejects stale releases, incompatible versions and unsafe artifact paths', () => {
  const { manifest } = makeRelease();
  assert.match(verifyIntelligenceRelease(manifest, { trustedKeys, kilnVersion: '1.4.0', currentSequence: 1 }).reason, /stale/);
  assert.match(verifyIntelligenceRelease(manifest, { trustedKeys, kilnVersion: '3.0.0' }).reason, /incompatible/);
  const unsafe = makeRelease({ artifacts: [{ ...manifest.artifacts[0], path: '../private.json' }] }).manifest;
  assert.match(verifyIntelligenceRelease(unsafe, { trustedKeys, kilnVersion: '1.4.0' }).reason, /path/);
});

test('rejects executable model payloads and unknown manifest fields', () => {
  const { manifest } = makeRelease();
  const executable = makeRelease({
    artifacts: [{ ...manifest.artifacts[0], path: 'model/run.js', kind: 'model-artifact' }],
  }).manifest;
  assert.match(verifyIntelligenceRelease(executable, { trustedKeys, kilnVersion: '1.4.0' }).reason, /GGUF/);
  const unknown = makeRelease({ arbitrary: 'no' }).manifest;
  assert.match(verifyIntelligenceRelease(unknown, { trustedKeys, kilnVersion: '1.4.0' }).reason, /unknown field/);
});

test('verifies artifact size and SHA-256 before use', () => {
  const { manifest, bytes } = makeRelease();
  const options = { trustedKeys, kilnVersion: '1.4.0', currentSequence: 0 };
  assert.equal(verifyIntelligenceReleaseArtifacts(manifest, { 'strategies/default.json': bytes }, options).verified, true);
  assert.match(verifyIntelligenceReleaseArtifacts(manifest, { 'strategies/default.json': Buffer.from('{\"strategy\":\"conservativf\"}') }, options).reason, /digest mismatch/);
  assert.equal(verifyIntelligenceReleaseArtifacts(manifest, {}).verified, false);
});
