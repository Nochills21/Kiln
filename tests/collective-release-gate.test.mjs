import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  collectiveAggregateSigningPayload,
  verifyCollectiveAggregateReport,
  createCollectivePrivacyLedger,
} from '../agent/brain/collective-release-gate.mjs';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const trustedKeys = { 'coordinator-2026': publicKey };

function rootFor(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-collective-gate-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function makeReport(overrides = {}) {
  const report = {
    schemaVersion: 1,
    kind: 'kiln-collective-aggregate',
    releaseId: 'intelligence-2026-12',
    batchId: 'batch-001',
    protocolId: 'secagg-plus-v1',
    participantCount: 80,
    minimumCohortSize: 50,
    transcriptSha256: 'a'.repeat(64),
    auditReportId: 'audit-2026-04',
    privacy: {
      mechanism: 'laplace',
      epsilon: 1,
      delta: 0,
      adjacency: 'one-outcome-replacement',
      l1Sensitivity: 2,
    },
    counts: {
      'verified-success': 51.2,
      'verified-repair': 12.1,
      'verified-failure': 9.8,
      regression: 4.4,
    },
    keyId: 'coordinator-2026',
    ...overrides,
  };
  report.signature = sign(null, collectiveAggregateSigningPayload(report), privateKey).toString('base64');
  return report;
}

test('accepts only a coordinator-signed aggregate report that meets cohort and privacy policy', () => {
  const report = makeReport();
  const result = verifyCollectiveAggregateReport(report, { trustedKeys });
  assert.equal(result.accepted, true);
  assert.equal(result.participantCount, 80);
  assert.equal(result.epsilon, 1);
});

test('rejects undersized cohorts, unsupported protocol profiles and excessive privacy cost', () => {
  const undersized = makeReport({ participantCount: 12 });
  assert.match(verifyCollectiveAggregateReport(undersized, { trustedKeys }).reason, /below the minimum/);
  const unsupported = makeReport({ protocolId: 'custom-homegrown-crypto' });
  assert.match(verifyCollectiveAggregateReport(unsupported, { trustedKeys }).reason, /SecAgg/);
  const costly = makeReport({ privacy: { mechanism: 'laplace', epsilon: 2, delta: 0, adjacency: 'one-outcome-replacement', l1Sensitivity: 2 } });
  assert.match(verifyCollectiveAggregateReport(costly, { trustedKeys }).reason, /privacy parameters/);
  assert.match(verifyCollectiveAggregateReport(makeReport(), { trustedKeys, minimumCohortSize: 10 }).reason, /safety floor/);
  const extraPrivacy = makeReport({ privacy: { mechanism: 'laplace', epsilon: 1, delta: 0, adjacency: 'one-outcome-replacement', l1Sensitivity: 2, userId: 'unexpected' } });
  assert.match(verifyCollectiveAggregateReport(extraPrivacy, { trustedKeys }).reason, /privacy parameters/);
});

test('rejects tampering, untrusted signers and unknown fields', () => {
  const report = makeReport();
  const tampered = { ...report, participantCount: 500 };
  assert.match(verifyCollectiveAggregateReport(tampered, { trustedKeys }).reason, /signature/);
  assert.match(verifyCollectiveAggregateReport(report, { trustedKeys: {} }).reason, /not trusted/);
  const unknown = makeReport({ rawPackets: [] });
  assert.match(verifyCollectiveAggregateReport(unknown, { trustedKeys }).reason, /unknown fields/);
});

test('privacy ledger composes epsilon and allows only one contribution per release', (t) => {
  const ledger = createCollectivePrivacyLedger({ root: rootFor(t), maximumEpsilon: 2.5 });
  assert.equal(ledger.status().remainingEpsilon, 2.5);
  assert.equal(ledger.reserve('release-a', 1).reserved, true);
  assert.equal(ledger.reserve('release-a', 1).reserved, false);
  assert.equal(ledger.reserve('release-b', 1).reserved, true);
  assert.equal(ledger.reserve('release-c', 1).reserved, false);
  assert.equal(ledger.status().spentEpsilon, 2);
  assert.equal(ledger.status().remainingEpsilon, 0.5);
});

test('privacy ledger persists across instances and fails closed on corrupted state', (t) => {
  const root = rootFor(t);
  const first = createCollectivePrivacyLedger({ root });
  first.reserve('release-a', 0.75);
  const restarted = createCollectivePrivacyLedger({ root });
  assert.equal(restarted.status().spentEpsilon, 0.75);
  assert.equal(restarted.reserve('release-a', 0.5).reserved, false);
  const file = path.join(root, '.kiln', 'collective-privacy-ledger.json');
  fs.writeFileSync(file, '{"schemaVersion":1,"entries":"corrupt"}');
  assert.throws(() => restarted.status(), /invalid/);
});

test('privacy ledger refuses concurrent reservation while a lock is held', (t) => {
  const root = rootFor(t);
  const directory = path.join(root, '.kiln');
  fs.mkdirSync(directory, { recursive: true });
  const lock = path.join(directory, 'collective-privacy-ledger.json.lock');
  fs.writeFileSync(lock, 'held');
  const ledger = createCollectivePrivacyLedger({ root });
  assert.throws(() => ledger.reserve('release-a', 1), /locked/);
  assert.equal(fs.existsSync(path.join(directory, 'collective-privacy-ledger.json')), false);
});
