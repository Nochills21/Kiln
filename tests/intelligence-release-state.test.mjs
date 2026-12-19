import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { intelligenceReleaseSigningPayload } from '../agent/brain/intelligence-release.mjs';
import { createIntelligenceReleaseStateStore } from '../agent/brain/intelligence-release-state.mjs';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const trustedKeys = { 'test-release-key': publicKey };

function release(sequence, releaseId, overrides = {}) {
  const bytes = Buffer.from('{"strategy":"safe"}');
  const manifest = {
    schemaVersion: 1,
    kind: 'kiln-intelligence-release',
    releaseId,
    sequence,
    createdAt: '2026-12-16T12:00:00.000Z',
    minKilnVersion: '1.0.0',
    maxKilnVersion: '2.0.0',
    artifacts: [{
      path: 'strategies/default.json',
      kind: 'strategy-table',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      sizeBytes: bytes.length,
      license: 'CC0-1.0',
      provenance: 'Test fixture.',
    }],
    keyId: 'test-release-key',
    ...overrides,
  };
  manifest.signature = sign(null, intelligenceReleaseSigningPayload(manifest), privateKey).toString('base64');
  return manifest;
}

function temporaryRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-release-state-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const options = { trustedKeys, kilnVersion: '1.4.0' };

test('starts at sequence zero and persists an accepted release across store instances', (t) => {
  const root = temporaryRoot(t);
  const first = createIntelligenceReleaseStateStore({ root });
  assert.equal(first.current().sequence, 0);
  const manifest = release(1, 'release-one');
  assert.equal(first.accept(manifest, options).persisted, true);
  const restarted = createIntelligenceReleaseStateStore({ root });
  assert.equal(restarted.current().sequence, 1);
  assert.equal(restarted.current().releaseId, 'release-one');
});

test('rejects replay and older releases after process restart', (t) => {
  const root = temporaryRoot(t);
  const store = createIntelligenceReleaseStateStore({ root });
  store.accept(release(3, 'release-three'), options);
  const restarted = createIntelligenceReleaseStateStore({ root });
  assert.match(restarted.verify(release(3, 'replay'), options).reason, /stale/);
  assert.match(restarted.verify(release(2, 'older'), options).reason, /stale/);
  assert.equal(restarted.current().releaseId, 'release-three');
});

test('requires a rollback manifest to name the exact current release', (t) => {
  const root = temporaryRoot(t);
  const store = createIntelligenceReleaseStateStore({ root });
  store.accept(release(5, 'release-five'), options);
  const unauthorized = release(6, 'release-six', { rollbackOf: 'some-other-release' });
  assert.match(store.verify(unauthorized, options).reason, /rollback authorization/);
  const authorized = release(6, 'rollback-six', { rollbackOf: 'release-five' });
  assert.equal(store.accept(authorized, options).persisted, true);
  assert.equal(store.current().sequence, 6);
  assert.equal(store.current().releaseId, 'rollback-six');
});

test('fails closed when saved state is malformed or a symlink', (t) => {
  const root = temporaryRoot(t);
  const directory = path.join(root, '.kiln');
  fs.mkdirSync(directory);
  const file = path.join(directory, 'intelligence-release-state.json');
  fs.writeFileSync(file, '{"schemaVersion":1,"sequence":-1}');
  const store = createIntelligenceReleaseStateStore({ root });
  assert.throws(() => store.current(), /invalid/);
  fs.unlinkSync(file);
  fs.symlinkSync(path.join(directory, 'missing-target'), file);
  assert.throws(() => store.current(), /unsafe/);
});

test('does not persist a release with an invalid signature', (t) => {
  const root = temporaryRoot(t);
  const store = createIntelligenceReleaseStateStore({ root });
  const invalid = release(1, 'tampered');
  invalid.releaseId = 'modified-after-signing';
  assert.equal(store.accept(invalid, options).accepted, false);
  assert.equal(store.current().sequence, 0);
});
