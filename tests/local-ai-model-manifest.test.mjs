import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  assessModelEligibility,
  validateModelManifest,
  verifyModelArtifact,
} from '../src/core/local-ai/model-manifest.mjs';

const GiB = 1024 ** 3;
const payload = Buffer.from('Kiln local model artifact test fixture');
const digest = createHash('sha256').update(payload).digest('hex');

function manifest(overrides = {}) {
  return {
    schemaVersion: 1,
    id: 'kiln-test-model',
    name: 'Kiln test model',
    family: 'test-family',
    source: {
      url: 'https://huggingface.co/example/model/resolve/0123456789abcdef0123456789abcdef01234567/model.gguf',
      revision: '0123456789abcdef0123456789abcdef01234567',
    },
    artifact: {
      filename: 'model.gguf',
      format: 'GGUF',
      quantization: 'Q4_K_M',
      sizeBytes: payload.length,
      sha256: digest,
    },
    license: {
      identifier: 'Apache-2.0',
      evidenceUrl: 'https://huggingface.co/example/model/blob/main/LICENSE',
      reviewStatus: 'reviewed',
      reviewedAt: '2026-12-13T00:00:00.000Z',
      useAllowed: true,
      redistributionAllowed: true,
    },
    runtime: {
      backends: ['llama.cpp'],
      minimumWorkingSetBytes: 1 * GiB,
      contextTokens: 4096,
    },
    capabilities: ['chat', 'coding', 'reasoning'],
    evaluation: {
      status: 'passed',
      suiteId: 'kiln-general-assistant-v1',
      evaluatedAt: '2026-12-13T00:00:00.000Z',
      qualityScore: 0.82,
      falseAnswerRate: 0.02,
      peakMemoryBytes: 900 * 1024 ** 2,
      p95LatencyMs: 2800,
    },
    ...overrides,
  };
}

test('a complete immutable, evaluated manifest validates', () => {
  assert.deepEqual(validateModelManifest(manifest()), { valid: true, errors: [] });
});

test('manifest rejects mutable sources and unsafe artifact filenames', () => {
  const candidate = manifest({
    source: { url: 'https://example.com/model.gguf', revision: 'main' },
    artifact: {
      ...manifest().artifact,
      filename: '../model.gguf',
    },
  });
  const result = validateModelManifest(candidate);
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes('source.revision must be an immutable 40–64 character commit hash'));
  assert.ok(result.errors.includes('artifact.filename must be a single safe filename'));
});

test('unreviewed or disallowed licenses cannot pass installer eligibility', () => {
  const pending = manifest({
    license: { ...manifest().license, reviewStatus: 'pending', reviewedAt: null },
  });
  assert.equal(
    assessModelEligibility(pending, { backend: 'llama.cpp' }).eligible,
    false,
  );
  assert.ok(assessModelEligibility(pending).reasons.includes('license_not_reviewed'));

  const prohibited = manifest({
    license: { ...manifest().license, useAllowed: false },
  });
  assert.ok(assessModelEligibility(prohibited).reasons.includes('license_use_not_allowed'));
});

test('a model needs a passed evaluation before installation', () => {
  const experimental = manifest({
    evaluation: { ...manifest().evaluation, status: 'experimental' },
  });
  const result = assessModelEligibility(experimental, { backend: 'llama.cpp' });
  assert.equal(result.eligible, false);
  assert.ok(result.reasons.includes('evaluation_not_passed'));
});

test('eligibility checks backend, capability and current memory headroom', () => {
  const candidate = manifest();
  assert.ok(assessModelEligibility(candidate, {
    backend: 'llama.cpp',
    capability: 'coding',
    availableMemoryBytes: 2 * GiB,
  }).eligible);

  assert.ok(assessModelEligibility(candidate, { backend: 'mlx' }).reasons.includes('backend_not_supported'));
  assert.ok(assessModelEligibility(candidate, { capability: 'vision' }).reasons.includes('capability_not_evaluated'));
  assert.ok(assessModelEligibility(candidate, { availableMemoryBytes: 512 * 1024 ** 2 }).reasons.includes('insufficient_available_memory'));
});

test('redistribution policy is checked separately from local use permission', () => {
  const nonRedistributable = manifest({
    license: { ...manifest().license, redistributionAllowed: false },
  });
  assert.equal(assessModelEligibility(nonRedistributable).eligible, true);
  assert.ok(assessModelEligibility(nonRedistributable, {
    purpose: 'redistribute',
  }).reasons.includes('redistribution_not_allowed'));
});

test('artifact verification streams and accepts the exact file size and digest', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'kiln-model-manifest-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'model.gguf');
  await writeFile(filePath, payload);

  const verified = await verifyModelArtifact(filePath, manifest());
  assert.equal(verified.verified, true);
  assert.equal(verified.bytes, payload.length);
  assert.equal(verified.sha256, digest);
});

test('artifact verification rejects a checksum mismatch', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'kiln-model-manifest-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'model.gguf');
  await writeFile(filePath, Buffer.from('tampered artifact'));

  await assert.rejects(
    verifyModelArtifact(filePath, manifest({
      artifact: { ...manifest().artifact, sizeBytes: Buffer.byteLength('tampered artifact') },
    })),
    /SHA-256 mismatch/,
  );
});

test('artifact verification rejects a truncated file before hashing', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'kiln-model-manifest-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'model.gguf');
  await writeFile(filePath, payload.subarray(0, 5));

  await assert.rejects(
    verifyModelArtifact(filePath, manifest()),
    /size mismatch/,
  );
});
