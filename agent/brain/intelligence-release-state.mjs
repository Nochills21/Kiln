import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { verifyIntelligenceRelease } from './intelligence-release.mjs';

const STATE_FILE = path.join('.kiln', 'intelligence-release-state.json');
const MAX_STATE_BYTES = 16 * 1024;

function statePath(root) {
  return path.join(path.resolve(root), STATE_FILE);
}

function readStateFile(filePath) {
  const directory = path.dirname(filePath);
  const directoryStat = fs.lstatSync(directory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
    throw new Error('release state directory must be a real directory');
  }
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_STATE_BYTES) {
    throw new Error('release state file is unsafe or too large');
  }
  const value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'manifestSha256,releaseId,schemaVersion,sequence') {
    throw new Error('release state schema is invalid: unknown or missing fields');
  }
  if (
    value.schemaVersion !== 1 ||
    !Number.isSafeInteger(value.sequence) || value.sequence < 0 ||
    !(value.releaseId === null || (typeof value.releaseId === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value.releaseId))) ||
    !(value.manifestSha256 === null || /^[a-f0-9]{64}$/.test(value.manifestSha256))
  ) {
    throw new Error('release state schema is invalid');
  }
  if ((value.sequence === 0) !== (value.releaseId === null) ||
      (value.sequence === 0) !== (value.manifestSha256 === null)) {
    throw new Error('release state fields are inconsistent');
  }
  return value;
}

function readState(root) {
  const filePath = statePath(root);
  try {
    return { ...readStateFile(filePath), source: 'saved' };
  } catch (error) {
    if (error?.code === 'ENOENT') {
      const directory = path.dirname(filePath);
      try {
        const stat = fs.lstatSync(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('unsafe release state directory');
      } catch (directoryError) {
        if (directoryError?.code !== 'ENOENT') throw directoryError;
      }
      return { schemaVersion: 1, sequence: 0, releaseId: null, manifestSha256: null, source: 'default' };
    }
    throw error;
  }
}

function writeState(root, state) {
  const filePath = statePath(root);
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const directoryStat = fs.lstatSync(directory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
    throw new Error('refusing to write release state through an unsafe directory');
  }
  if (fs.existsSync(filePath)) {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('refusing to replace an unsafe release state file');
  }
  const temporary = path.join(directory, `.release-state-${crypto.randomBytes(8).toString('hex')}.tmp`);
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, `${JSON.stringify(state, null, 2)}\n`);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch { /* permissions may be unsupported */ }
    try {
      const dirFd = fs.openSync(directory, 'r');
      try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
    } catch { /* directory fsync is not supported on every platform */ }
  } catch (error) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    try { fs.unlinkSync(temporary); } catch { /* best effort cleanup */ }
    throw error;
  }
}

/**
 * Persistent monotonic release state. A successful accept records only the
 * signed release identity and digest; artifact activation remains a separate,
 * explicit operation. This store assumes one writer per Kiln installation.
 */
export function createIntelligenceReleaseStateStore({ root = '.' } = {}) {
  const absoluteRoot = path.resolve(root);

  function current() {
    return readState(absoluteRoot);
  }

  function verify(manifest, options = {}) {
    const state = current();
    if (state.source === 'invalid') return { accepted: false, reason: 'saved release state is invalid' };
    const result = verifyIntelligenceRelease(manifest, {
      ...options,
      currentSequence: state.sequence,
      currentReleaseId: state.releaseId,
    });
    if (!result.accepted) return result;
    if (manifest.rollbackOf !== undefined && manifest.rollbackOf !== state.releaseId) {
      return { accepted: false, reason: 'rollback authorization does not match the current release' };
    }
    return result;
  }

  function accept(manifest, options = {}) {
    const state = current();
    const result = verify(manifest, options);
    if (!result.accepted) return result;
    const manifestSha256 = crypto.createHash('sha256')
      .update(JSON.stringify(manifest), 'utf8')
      .digest('hex');
    writeState(absoluteRoot, {
      schemaVersion: 1,
      sequence: manifest.sequence,
      releaseId: manifest.releaseId,
      manifestSha256,
    });
    return { ...result, persisted: true };
  }

  return Object.freeze({ current, verify, accept });
}
