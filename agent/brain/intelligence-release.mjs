import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';

const RELEASE_ID = /^[A-Za-z0-9._-]{1,64}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RELEASE_FIELDS = new Set([
  'schemaVersion', 'kind', 'releaseId', 'sequence', 'createdAt',
  'minKilnVersion', 'maxKilnVersion', 'artifacts', 'keyId', 'signature',
  'rollbackOf',
]);
const ARTIFACT_FIELDS = new Set(['path', 'kind', 'sha256', 'sizeBytes', 'license', 'provenance']);
const ARTIFACT_KINDS = new Set([
  'strategy-table', 'retrieval-weights', 'routing-thresholds',
  'model-metadata', 'model-artifact',
]);
const MAX_ARTIFACTS = 64;
const MAX_ARTIFACT_BYTES = 256 * 1024 * 1024;
const MAX_RELEASE_BYTES = 512 * 1024 * 1024;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function stableJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (!isPlainObject(value)) throw new TypeError('manifest contains a non-JSON value');
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
}

export function intelligenceReleaseSigningPayload(manifest) {
  if (!isPlainObject(manifest)) throw new TypeError('manifest must be a plain object');
  const { signature: _signature, ...unsigned } = manifest;
  return Buffer.from(stableJson(unsigned), 'utf8');
}

function parseVersion(value) {
  if (typeof value !== 'string' || !VERSION.test(value)) return null;
  return value.split('.').map(Number);
}

function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return null;
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

function validRelativePath(value) {
  if (typeof value !== 'string' || !value || value.length > 240) return false;
  if (value.startsWith('/') || value.includes('\\') || value.includes('\0')) return false;
  const parts = value.split('/');
  return parts.every((part) => part && part !== '.' && part !== '..' && /^[A-Za-z0-9._-]+$/.test(part));
}

function validateArtifact(artifact, seenPaths) {
  if (!isPlainObject(artifact)) return 'artifact must be an object';
  if (Object.keys(artifact).some((key) => !ARTIFACT_FIELDS.has(key))) return 'artifact contains an unknown field';
  if (!validRelativePath(artifact.path) || seenPaths.has(artifact.path)) return 'artifact path is unsafe or duplicated';
  if (!ARTIFACT_KINDS.has(artifact.kind)) return 'artifact kind is not allowlisted';
  if (!SHA256.test(artifact.sha256 || '')) return 'artifact sha256 is invalid';
  if (!Number.isSafeInteger(artifact.sizeBytes) || artifact.sizeBytes < 1 || artifact.sizeBytes > MAX_ARTIFACT_BYTES) {
    return 'artifact size is outside the allowed range';
  }
  if (typeof artifact.license !== 'string' || !artifact.license.trim() || artifact.license.length > 120) {
    return 'artifact license is missing or invalid';
  }
  if (typeof artifact.provenance !== 'string' || !artifact.provenance.trim() || artifact.provenance.length > 256) {
    return 'artifact provenance is missing or invalid';
  }
  const extension = artifact.path.toLowerCase().split('.').at(-1);
  if (artifact.kind === 'model-artifact' && !['gguf', 'safetensors'].includes(extension)) {
    return 'model artifacts must use a non-executable GGUF or safetensors file';
  }
  if (['strategy-table', 'retrieval-weights', 'routing-thresholds', 'model-metadata'].includes(artifact.kind) && extension !== 'json') {
    return 'structured release artifacts must use JSON';
  }
  seenPaths.add(artifact.path);
  return null;
}

/**
 * Verify an immutable, signed release manifest against operator-pinned keys.
 * This is an offline verifier only: it does not fetch, install, unpack or run
 * any artifact. The caller must supply trusted keys from its trusted build.
 */
export function verifyIntelligenceRelease(manifest, {
  trustedKeys = {},
  kilnVersion,
  currentSequence = 0,
} = {}) {
  const reject = (reason) => ({ accepted: false, reason });
  if (!isPlainObject(manifest)) return reject('manifest must be a plain object');
  if (Object.keys(manifest).some((key) => !RELEASE_FIELDS.has(key))) return reject('manifest contains an unknown field');
  if (manifest.schemaVersion !== 1 || manifest.kind !== 'kiln-intelligence-release') return reject('unsupported release schema');
  if (typeof manifest.releaseId !== 'string' || !RELEASE_ID.test(manifest.releaseId)) return reject('release identifier is invalid');
  if (!Number.isSafeInteger(manifest.sequence) || manifest.sequence < 1) return reject('release sequence is invalid');
  if (!Number.isSafeInteger(currentSequence) || currentSequence < 0) return reject('current sequence is invalid');
  if (manifest.sequence <= currentSequence) return reject('release is stale or would downgrade the installed intelligence');
  if (typeof manifest.createdAt !== 'string' || !Number.isFinite(Date.parse(manifest.createdAt))) return reject('release timestamp is invalid');
  const min = parseVersion(manifest.minKilnVersion);
  const max = parseVersion(manifest.maxKilnVersion);
  const running = parseVersion(kilnVersion);
  if (!min || !max || !running || compareVersions(manifest.minKilnVersion, manifest.maxKilnVersion) > 0) {
    return reject('release compatibility range or installed Kiln version is invalid');
  }
  if (compareVersions(kilnVersion, manifest.minKilnVersion) < 0 || compareVersions(kilnVersion, manifest.maxKilnVersion) > 0) {
    return reject('release is incompatible with this Kiln version');
  }
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length < 1 || manifest.artifacts.length > MAX_ARTIFACTS) {
    return reject('release artifact count is outside the allowed range');
  }
  const seenPaths = new Set();
  let totalBytes = 0;
  for (const artifact of manifest.artifacts) {
    const error = validateArtifact(artifact, seenPaths);
    if (error) return reject(error);
    totalBytes += artifact.sizeBytes;
    if (totalBytes > MAX_RELEASE_BYTES) return reject('release exceeds the total size limit');
  }
  if (typeof manifest.keyId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(manifest.keyId)) return reject('signing key identifier is invalid');
  if (typeof manifest.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(manifest.signature)) return reject('signature encoding is invalid');
  const pinnedKey = trustedKeys[manifest.keyId];
  if (!pinnedKey) return reject('signing key is not trusted');
  try {
    const publicKey = pinnedKey && typeof pinnedKey === 'object' && pinnedKey.type === 'public'
      ? pinnedKey
      : createPublicKey(pinnedKey);
    if (publicKey.asymmetricKeyType !== 'ed25519') return reject('trusted signing key must be Ed25519');
    const signature = Buffer.from(manifest.signature, 'base64');
    if (signature.length !== 64 || !verifySignature(null, intelligenceReleaseSigningPayload(manifest), publicKey, signature)) {
      return reject('release signature verification failed');
    }
  } catch {
    return reject('release signature verification failed');
  }
  return {
    accepted: true,
    releaseId: manifest.releaseId,
    sequence: manifest.sequence,
    artifactCount: manifest.artifacts.length,
    totalBytes,
    keyId: manifest.keyId,
    note: 'Signature and manifest policy verified. Artifacts have not been downloaded, installed, unpacked or executed.',
  };
}

/** Verify downloaded bytes against a previously accepted manifest. */
export function verifyIntelligenceReleaseArtifacts(manifest, artifactsByPath, verificationOptions = {}) {
  const policy = verifyIntelligenceRelease(manifest, verificationOptions);
  if (!policy.accepted) {
    return { verified: false, reason: `release manifest not accepted: ${policy.reason}`, artifacts: [] };
  }
  if (!isPlainObject(artifactsByPath)) return { verified: false, reason: 'artifact bytes must be supplied by path', artifacts: [] };
  const results = [];
  for (const artifact of manifest.artifacts) {
    const bytes = artifactsByPath[artifact.path];
    if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) {
      return { verified: false, reason: `missing artifact: ${artifact.path}`, artifacts: results };
    }
    const data = Buffer.from(bytes);
    if (data.length !== artifact.sizeBytes) {
      return { verified: false, reason: `artifact size mismatch: ${artifact.path}`, artifacts: results };
    }
    const digest = createHash('sha256').update(data).digest('hex');
    if (digest !== artifact.sha256) {
      return { verified: false, reason: `artifact digest mismatch: ${artifact.path}`, artifacts: results };
    }
    results.push({ path: artifact.path, verified: true, sizeBytes: data.length });
  }
  return { verified: true, artifacts: results };
}
