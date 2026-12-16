import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createPublicKey, verify as verifySignature } from 'node:crypto';

const LEDGER_PATH = path.join('.kiln', 'collective-privacy-ledger.json');
const MAX_LEDGER_BYTES = 32 * 1024;
const MAX_EPSILON_PER_INSTALLATION = 3;
const OUTCOMES = Object.freeze([
  'verified-success', 'verified-repair', 'verified-failure', 'regression',
]);
const SHA256 = /^[a-f0-9]{64}$/;
const IDENTIFIER = /^[A-Za-z0-9._-]{1,64}$/;
const REPORT_FIELDS = new Set([
  'schemaVersion', 'kind', 'releaseId', 'batchId', 'protocolId',
  'participantCount', 'minimumCohortSize', 'transcriptSha256',
  'auditReportId', 'privacy', 'counts', 'keyId', 'signature',
]);

function plainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (!plainObject(value)) throw new TypeError('signed report must contain JSON values only');
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

export function collectiveAggregateSigningPayload(report) {
  if (!plainObject(report)) throw new TypeError('aggregate report must be a plain object');
  const { signature: _signature, ...unsigned } = report;
  return Buffer.from(canonical(unsigned), 'utf8');
}

/**
 * Verify a coordinator-signed aggregate report before it can enter release
 * evaluation. A signature authenticates the coordinator's claims; it does
 * NOT prove that the claimed secure-aggregation protocol was implemented.
 */
export function verifyCollectiveAggregateReport(report, {
  trustedKeys = {},
  minimumCohortSize = 50,
  maximumEpsilon = 1,
  maximumDelta = 0,
} = {}) {
  const reject = (reason) => ({ accepted: false, reason });
  if (!Number.isSafeInteger(minimumCohortSize) || minimumCohortSize < 50 || minimumCohortSize > 100000 ||
      !Number.isFinite(maximumEpsilon) || maximumEpsilon <= 0 || maximumEpsilon > 1 || maximumDelta !== 0) {
    return reject('local aggregate policy is invalid or weaker than the minimum safety floor');
  }
  if (!plainObject(report)) return reject('aggregate report must be a plain object');
  if (Object.keys(report).some((key) => !REPORT_FIELDS.has(key))) return reject('aggregate report contains unknown fields');
  if (report.schemaVersion !== 1 || report.kind !== 'kiln-collective-aggregate') return reject('unsupported aggregate report schema');
  if (!IDENTIFIER.test(report.releaseId || '') || !IDENTIFIER.test(report.batchId || '')) return reject('release or batch identifier is invalid');
  if (report.protocolId !== 'secagg-plus-v1') return reject('aggregate must identify the reviewed SecAgg+ protocol profile');
  if (!Number.isSafeInteger(report.participantCount) || report.participantCount < minimumCohortSize || report.participantCount > 1000000) return reject('aggregate cohort is below the minimum threshold');
  if (report.minimumCohortSize !== minimumCohortSize) return reject('reported cohort threshold does not match local policy');
  if (!SHA256.test(report.transcriptSha256 || '')) return reject('aggregation transcript digest is invalid');
  if (!IDENTIFIER.test(report.auditReportId || '')) return reject('independent audit report reference is missing');
  if (!plainObject(report.privacy) ||
      Object.keys(report.privacy).sort().join(',') !== 'adjacency,delta,epsilon,l1Sensitivity,mechanism' ||
      report.privacy.mechanism !== 'laplace' ||
      report.privacy.adjacency !== 'one-outcome-replacement' ||
      report.privacy.l1Sensitivity !== 2 ||
      !Number.isFinite(report.privacy.epsilon) || report.privacy.epsilon <= 0 ||
      report.privacy.epsilon > maximumEpsilon ||
      report.privacy.delta !== 0 || report.privacy.delta > maximumDelta) {
    return reject('aggregate privacy parameters exceed local policy or are unsupported');
  }
  if (!plainObject(report.counts) || Object.keys(report.counts).sort().join(',') !== [...OUTCOMES].sort().join(',')) {
    return reject('aggregate counts do not match the fixed outcome schema');
  }
  for (const value of Object.values(report.counts)) {
    if (!Number.isFinite(value) || value < 0 || value > 1e9) return reject('aggregate count is outside the allowed range');
  }
  if (!IDENTIFIER.test(report.keyId || '') || typeof report.signature !== 'string' ||
      !/^[A-Za-z0-9+/]{86}==$/.test(report.signature)) return reject('aggregate signature encoding is invalid');
  try {
    const key = trustedKeys[report.keyId];
    if (!key) return reject('aggregate signing key is not trusted');
    const publicKey = key.type === 'public' ? key : createPublicKey(key);
    if (publicKey.asymmetricKeyType !== 'ed25519') return reject('aggregate key must be Ed25519');
    const signature = Buffer.from(report.signature, 'base64');
    if (signature.length !== 64 || !verifySignature(null, collectiveAggregateSigningPayload(report), publicKey, signature)) {
      return reject('aggregate signature verification failed');
    }
  } catch {
    return reject('aggregate signature verification failed');
  }
  return {
    accepted: true,
    releaseId: report.releaseId,
    batchId: report.batchId,
    participantCount: report.participantCount,
    epsilon: report.privacy.epsilon,
    note: 'Coordinator-signed aggregate passed local policy checks; secure-aggregation execution still requires independent protocol audit.',
  };
}

function ledgerFile(root) {
  return path.join(path.resolve(root), LEDGER_PATH);
}

function readLedger(filePath) {
  try {
    const dir = path.dirname(filePath);
    const dirStat = fs.lstatSync(dir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) throw new Error('privacy ledger directory is unsafe');
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_LEDGER_BYTES) throw new Error('privacy ledger file is unsafe');
    const ledger = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!plainObject(ledger) || Object.keys(ledger).sort().join(',') !== 'entries,schemaVersion' ||
        ledger.schemaVersion !== 1 || !Array.isArray(ledger.entries) || ledger.entries.length > 1000) {
      throw new Error('privacy ledger schema is invalid');
    }
    let total = 0;
    const seen = new Set();
    for (const entry of ledger.entries) {
      if (!plainObject(entry) || Object.keys(entry).sort().join(',') !== 'epsilon,releaseId' ||
          !IDENTIFIER.test(entry.releaseId || '') || !Number.isFinite(entry.epsilon) || entry.epsilon <= 0 ||
          entry.epsilon > MAX_EPSILON_PER_INSTALLATION || seen.has(entry.releaseId)) {
        throw new Error('privacy ledger entry is invalid');
      }
      seen.add(entry.releaseId);
      total += entry.epsilon;
    }
    return { schemaVersion: 1, entries: ledger.entries, totalEpsilon: total };
  } catch (error) {
    if (error?.code === 'ENOENT') return { schemaVersion: 1, entries: [], totalEpsilon: 0 };
    throw error;
  }
}

/** Local, conservative sequential-composition ledger; one contribution per release. */
export function createCollectivePrivacyLedger({
  root = '.',
  maximumEpsilon = MAX_EPSILON_PER_INSTALLATION,
} = {}) {
  if (!Number.isFinite(maximumEpsilon) || maximumEpsilon <= 0 || maximumEpsilon > MAX_EPSILON_PER_INSTALLATION) {
    throw new RangeError('maximumEpsilon must be greater than zero and no more than 3');
  }
  const filePath = ledgerFile(root);

  function status() {
    const { entries, totalEpsilon } = readLedger(filePath);
    return {
      spentEpsilon: totalEpsilon,
      remainingEpsilon: Math.max(0, maximumEpsilon - totalEpsilon),
      maximumEpsilon,
      contributionCount: entries.length,
    };
  }

  function reserve(releaseId, epsilon = 1) {
    if (!IDENTIFIER.test(releaseId || '')) throw new TypeError('releaseId is invalid');
    if (!Number.isFinite(epsilon) || epsilon <= 0 || epsilon > 1) throw new RangeError('epsilon must be greater than zero and no more than 1');

    const directory = path.dirname(filePath);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const dirStat = fs.lstatSync(directory);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      throw new Error('refusing to reserve privacy budget through an unsafe directory');
    }

    // Serialize read-modify-write across processes. A stale lock intentionally
    // fails closed and requires explicit operator recovery; never guess it is safe.
    const lockPath = `${filePath}.lock`;
    let lockFd;
    try {
      lockFd = fs.openSync(lockPath, 'wx', 0o600);
    } catch (error) {
      if (error?.code === 'EEXIST') throw new Error('privacy ledger is locked; retry later or inspect a stale lock');
      throw error;
    }

    try {
      fs.writeFileSync(lockFd, 'locked\\n');
      fs.fsyncSync(lockFd);
      const ledger = readLedger(filePath);
      if (ledger.entries.some((entry) => entry.releaseId === releaseId)) {
        return { reserved: false, reason: 'this installation already contributed to that release', ...status() };
      }
      if (ledger.totalEpsilon + epsilon > maximumEpsilon + Number.EPSILON) {
        return { reserved: false, reason: 'local cumulative privacy budget is exhausted', ...status() };
      }
      if (fs.existsSync(filePath)) {
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('refusing to replace unsafe privacy ledger');
      }
      const entries = [...ledger.entries, { releaseId, epsilon }];
      const temporary = path.join(directory, `.privacy-ledger-${crypto.randomBytes(8).toString('hex')}.tmp`);
      let fd;
      try {
        fd = fs.openSync(temporary, 'wx', 0o600);
        fs.writeFileSync(fd, `${JSON.stringify({ schemaVersion: 1, entries }, null, 2)}\\n`);
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        fs.renameSync(temporary, filePath);
        try { fs.chmodSync(filePath, 0o600); } catch { /* unsupported filesystem */ }
      } catch (error) {
        if (fd !== undefined) fs.closeSync(fd);
        try { fs.unlinkSync(temporary); } catch { /* best effort */ }
        throw error;
      }
      return { reserved: true, ...status() };
    } finally {
      if (lockFd !== undefined) fs.closeSync(lockFd);
      try { fs.unlinkSync(lockPath); } catch { /* retain fail-closed behavior if cleanup fails */ }
    }
  }

  return Object.freeze({ status, reserve });
}
