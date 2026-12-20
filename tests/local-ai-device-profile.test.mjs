import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createDeviceProfile,
  createLocalRuntimePlan,
  detectNodeDeviceProfile,
} from '../src/core/local-ai/device-profile.mjs';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

test('constrained mobile profile selects only a tiny model and short context', () => {
  const profile = createDeviceProfile({
    totalMemoryBytes: 4 * GiB,
    availableMemoryBytes: 3 * GiB,
    cpuCores: 4,
    mobile: true,
    platform: 'android',
  });

  assert.equal(profile.tier, 'constrained');
  assert.equal(profile.recommendedModel?.parametersB, 0.5);
  assert.equal(profile.maximumContextTokens, 2_048);
  assert.ok(profile.memoryBudgetBytes < 1 * GiB);
});

test('balanced mobile profile avoids selecting a desktop-sized model', () => {
  const profile = createDeviceProfile({
    totalMemoryBytes: 8 * GiB,
    availableMemoryBytes: 7 * GiB,
    cpuCores: 8,
    mobile: true,
  });

  assert.equal(profile.tier, 'balanced');
  assert.equal(profile.recommendedModel?.parametersB, 1.5);
  assert.ok(profile.recommendedModel.estimatedWorkingSetBytes <= profile.memoryBudgetBytes);
});

test('performance desktop profile recommends a mid-size model', () => {
  const profile = createDeviceProfile({
    totalMemoryBytes: 16 * GiB,
    availableMemoryBytes: 12 * GiB,
    cpuCores: 12,
    platform: 'win32',
    architecture: 'x64',
  });

  assert.equal(profile.tier, 'performance');
  assert.equal(profile.recommendedModel?.parametersB, 3);
  assert.equal(profile.maximumContextTokens, 4_096);
});

test('workstation profile can recommend a larger class when memory headroom supports it', () => {
  const profile = createDeviceProfile({
    totalMemoryBytes: 64 * GiB,
    availableMemoryBytes: 60 * GiB,
    cpuCores: 24,
  });

  assert.equal(profile.tier, 'workstation');
  assert.equal(profile.recommendedModel?.parametersB, 14);
  assert.equal(profile.maximumContextTokens, 16_384);
});

test('low available memory wins over installed RAM and can disable generation', () => {
  const profile = createDeviceProfile({
    totalMemoryBytes: 32 * GiB,
    availableMemoryBytes: 1 * GiB,
    cpuCores: 16,
  });

  assert.equal(profile.recommendedModel, null);
  assert.equal(profile.maximumContextTokens, 2_048);
  assert.equal(profile.memoryBudgetBytes < 768 * MiB, true);
});

test('battery saver reduces CPU and context budgets', () => {
  const normal = createDeviceProfile({
    totalMemoryBytes: 32 * GiB,
    availableMemoryBytes: 30 * GiB,
    cpuCores: 16,
  });
  const saver = createDeviceProfile({
    totalMemoryBytes: 32 * GiB,
    availableMemoryBytes: 30 * GiB,
    cpuCores: 16,
    batterySaver: true,
  });

  assert.equal(saver.recommendedThreads, 2);
  assert.equal(saver.maximumContextTokens, normal.maximumContextTokens / 2);
});

test('runtime overrides are clamped to the device profile', () => {
  const profile = createDeviceProfile({
    totalMemoryBytes: 8 * GiB,
    availableMemoryBytes: 7 * GiB,
    cpuCores: 4,
  });
  const plan = createLocalRuntimePlan(profile, {
    contextTokens: 65_536,
    threads: 32,
  });

  assert.equal(plan.contextTokens, profile.maximumContextTokens);
  assert.equal(plan.threads, profile.maximumThreads);
  assert.equal(plan.parallel, 1);
  assert.equal(plan.contextWasCapped, true);
  assert.equal(plan.threadsWereCapped, true);
});

test('invalid measurements fall back conservatively', () => {
  const profile = createDeviceProfile({
    totalMemoryBytes: Number.NaN,
    availableMemoryBytes: -1,
    cpuCores: 0,
  });

  assert.equal(profile.memoryEstimated, true);
  assert.equal(profile.tier, 'constrained');
  assert.equal(profile.availableMemoryBytes, null);
  assert.equal(profile.cpuCores, 1);
});

test('Node profile detection returns finite host measurements', () => {
  const profile = detectNodeDeviceProfile();
  assert.ok(profile.totalMemoryBytes > 0);
  assert.ok(profile.cpuCores >= 1);
  assert.ok(profile.memoryBudgetBytes >= 0);
  assert.ok(profile.platform.length > 0);
});
