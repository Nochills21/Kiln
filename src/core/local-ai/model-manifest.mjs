/**
 * Kiln's local model manifest and artifact-integrity gate.
 *
 * This module intentionally does not download or execute model files. It only
 * validates metadata, decides whether a candidate has earned installation
 * eligibility, and verifies an already-downloaded artifact using streaming
 * SHA-256 so multi-gigabyte weights are never buffered in memory.
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';

export const MODEL_MANIFEST_SCHEMA_VERSION = 1;

const BACKENDS = new Set([
  'llama.cpp',
  'transformers.js',
  'mlx',
  'coreml',
  'onnxruntime',
  'android-llama.cpp',
]);

const FORMATS = new Set(['GGUF', 'ONNX', 'MLX', 'COREML', 'SAFETENSORS']);
const CAPABILITIES = new Set([
  'chat',
  'reasoning',
  'coding',
  'multilingual',
  'document-qa',
  'tool-use',
  'vision',
  'summarization',
]);
const LICENSE_REVIEW_STATES = new Set(['pending', 'reviewed', 'rejected']);
const EVALUATION_STATES = new Set(['pending', 'experimental', 'passed', 'failed']);

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function positiveSafeInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function validIsoDate(value) {
  return nonEmptyString(value) && !Number.isNaN(Date.parse(value));
}

function validHttpsUrl(value) {
  if (!nonEmptyString(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

function validateUniqueStringArray(value, allowed, field, errors) {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`${field} must be a non-empty array`);
    return;
  }
  const seen = new Set();
  for (const item of value) {
    if (!nonEmptyString(item) || (allowed && !allowed.has(item))) {
      errors.push(`${field} contains an unsupported value`);
      continue;
    }
    if (seen.has(item)) errors.push(`${field} contains duplicate values`);
    seen.add(item);
  }
}

/**
 * Validate a versioned model manifest without assuming that a family name,
 * parameter count, model-hosting page, or marketing claim proves model quality.
 */
export function validateModelManifest(manifest) {
  const errors = [];
  if (!isRecord(manifest)) {
    return { valid: false, errors: ['manifest must be an object'] };
  }

  if (manifest.schemaVersion !== MODEL_MANIFEST_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${MODEL_MANIFEST_SCHEMA_VERSION}`);
  }
  if (!/^[a-z0-9][a-z0-9._-]{1,79}$/.test(String(manifest.id || ''))) {
    errors.push('id must be a stable lowercase identifier');
  }
  for (const field of ['name', 'family']) {
    if (!nonEmptyString(manifest[field])) errors.push(`${field} is required`);
  }

  const source = manifest.source;
  if (!isRecord(source)) {
    errors.push('source must be an object');
  } else {
    if (!validHttpsUrl(source.url)) errors.push('source.url must be a valid HTTPS URL');
    if (!/^[a-f0-9]{40,64}$/i.test(String(source.revision || ''))) {
      errors.push('source.revision must be an immutable 40–64 character commit hash');
    }
  }

  const artifact = manifest.artifact;
  if (!isRecord(artifact)) {
    errors.push('artifact must be an object');
  } else {
    if (
      !nonEmptyString(artifact.filename) ||
      artifact.filename === '.' ||
      artifact.filename === '..' ||
      /[\\/]/.test(artifact.filename)
    ) {
      errors.push('artifact.filename must be a single safe filename');
    }
    if (!FORMATS.has(artifact.format)) errors.push('artifact.format is unsupported');
    if (!nonEmptyString(artifact.quantization)) errors.push('artifact.quantization is required');
    if (!positiveSafeInteger(artifact.sizeBytes)) errors.push('artifact.sizeBytes must be a positive safe integer');
    if (!/^[a-f0-9]{64}$/i.test(String(artifact.sha256 || ''))) {
      errors.push('artifact.sha256 must be a 64-character SHA-256 digest');
    }
  }

  const license = manifest.license;
  if (!isRecord(license)) {
    errors.push('license must be an object');
  } else {
    if (!nonEmptyString(license.identifier)) errors.push('license.identifier is required');
    if (!validHttpsUrl(license.evidenceUrl)) errors.push('license.evidenceUrl must be HTTPS');
    if (!LICENSE_REVIEW_STATES.has(license.reviewStatus)) errors.push('license.reviewStatus is unsupported');
    if (license.reviewStatus === 'reviewed' && !validIsoDate(license.reviewedAt)) {
      errors.push('a reviewed license must include reviewedAt');
    }
    if (typeof license.useAllowed !== 'boolean') errors.push('license.useAllowed must be boolean');
    if (typeof license.redistributionAllowed !== 'boolean') {
      errors.push('license.redistributionAllowed must be boolean');
    }
  }

  const runtime = manifest.runtime;
  if (!isRecord(runtime)) {
    errors.push('runtime must be an object');
  } else {
    validateUniqueStringArray(runtime.backends, BACKENDS, 'runtime.backends', errors);
    if (!positiveSafeInteger(runtime.minimumWorkingSetBytes)) {
      errors.push('runtime.minimumWorkingSetBytes must be a positive safe integer');
    }
    if (!positiveSafeInteger(runtime.contextTokens)) {
      errors.push('runtime.contextTokens must be a positive safe integer');
    }
  }

  validateUniqueStringArray(manifest.capabilities, CAPABILITIES, 'capabilities', errors);

  const evaluation = manifest.evaluation;
  if (!isRecord(evaluation)) {
    errors.push('evaluation must be an object');
  } else {
    if (!EVALUATION_STATES.has(evaluation.status)) errors.push('evaluation.status is unsupported');
    if (!nonEmptyString(evaluation.suiteId)) errors.push('evaluation.suiteId is required');
    if (!validIsoDate(evaluation.evaluatedAt)) errors.push('evaluation.evaluatedAt must be a valid date');
    if (evaluation.status === 'passed') {
      for (const field of ['qualityScore', 'falseAnswerRate']) {
        if (
          typeof evaluation[field] !== 'number' ||
          !Number.isFinite(evaluation[field]) ||
          evaluation[field] < 0 ||
          evaluation[field] > 1
        ) {
          errors.push(`a passed evaluation requires ${field} between 0 and 1`);
        }
      }
      if (!positiveSafeInteger(evaluation.peakMemoryBytes)) {
        errors.push('a passed evaluation requires peakMemoryBytes');
      }
      if (!positiveSafeInteger(evaluation.p95LatencyMs)) {
        errors.push('a passed evaluation requires p95LatencyMs');
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Check the policy gates for making a model available to a user's installer.
 * A "passed" label is meaningful only when backed by a named, dated eval suite.
 */
export function assessModelEligibility(manifest, options = {}) {
  const validation = validateModelManifest(manifest);
  const reasons = validation.errors.map((error) => `invalid_manifest: ${error}`);

  if (!validation.valid) return { eligible: false, reasons };

  if (manifest.license.reviewStatus !== 'reviewed') reasons.push('license_not_reviewed');
  if (!manifest.license.useAllowed) reasons.push('license_use_not_allowed');

  if (manifest.evaluation.status !== 'passed') reasons.push('evaluation_not_passed');

  if (options.backend && !manifest.runtime.backends.includes(options.backend)) {
    reasons.push('backend_not_supported');
  }

  if (options.capability && !manifest.capabilities.includes(options.capability)) {
    reasons.push('capability_not_evaluated');
  }

  const availableMemoryBytes = Number(options.availableMemoryBytes);
  if (
    Number.isFinite(availableMemoryBytes) &&
    availableMemoryBytes > 0 &&
    manifest.runtime.minimumWorkingSetBytes > availableMemoryBytes
  ) {
    reasons.push('insufficient_available_memory');
  }

  if (options.purpose === 'redistribute' && !manifest.license.redistributionAllowed) {
    reasons.push('redistribution_not_allowed');
  }

  return { eligible: reasons.length === 0, reasons };
}

/**
 * Verify an existing model artifact without loading it into RAM.
 * Throws on manifest errors, size mismatch, unreadable files, or digest mismatch.
 */
export async function verifyModelArtifact(filePath, manifest) {
  const validation = validateModelManifest(manifest);
  if (!validation.valid) {
    throw new Error(`invalid model manifest: ${validation.errors.join('; ')}`);
  }
  if (!nonEmptyString(filePath)) throw new Error('model artifact path is required');

  const fileStat = await stat(filePath);
  if (!fileStat.isFile()) throw new Error('model artifact path is not a file');
  if (fileStat.size !== manifest.artifact.sizeBytes) {
    throw new Error(
      `model artifact size mismatch: expected ${manifest.artifact.sizeBytes}, received ${fileStat.size}`,
    );
  }

  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  const actual = hash.digest('hex');
  const expected = manifest.artifact.sha256.toLowerCase();
  if (actual !== expected) throw new Error('model artifact SHA-256 mismatch');

  return Object.freeze({
    verified: true,
    bytes: fileStat.size,
    sha256: actual,
  });
}
