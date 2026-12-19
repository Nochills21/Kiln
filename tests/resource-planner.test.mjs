import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createResourceProfile,
  planInferenceBudget,
  validateModelCatalog,
} from '../agent/brain/resources.mjs';

function fakeOs({ totalGb = 32, freeGb = 16, cores = 8 } = {}) {
  return {
    totalmem: () => totalGb * 1024 ** 3,
    freemem: () => freeGb * 1024 ** 3,
    cpus: () => Array.from({ length: cores }, () => ({ model: 'fixture' })),
    platform: () => 'linux',
    arch: () => 'x64',
  };
}

test('resource profile reports host RAM and never guesses GPU memory', () => {
  const profile = createResourceProfile({
    osModule: fakeOs(),
    processMemory: { rss: 512 * 1024 ** 2 },
    env: {},
  });
  assert.equal(profile.totalRamGb, 32);
  assert.equal(profile.freeRamGb, 16);
  assert.equal(profile.logicalCores, 8);
  assert.equal(profile.processRssGb, 0.5);
  assert.equal(profile.gpuVramGb, null);
  assert.match(profile.gpuMemorySource, /not detected/);
});

test('GPU memory is accepted only as an explicit operator override', () => {
  const profile = createResourceProfile({
    osModule: fakeOs(),
    processMemory: { rss: 0 },
    env: { KILN_GPU_VRAM_GB: '12' },
  });
  assert.equal(profile.gpuVramGb, 12);
  assert.match(profile.gpuMemorySource, /operator override/);
});

test('inference budgets scale context and output with effort and task complexity', () => {
  const profile = createResourceProfile({ osModule: fakeOs(), processMemory: { rss: 0 }, env: {} });
  const fast = planInferenceBudget({ profile, effort: 'fast', complexity: 'easy' });
  const deep = planInferenceBudget({ profile, effort: 'deep', complexity: 'hard' });
  assert.ok(fast.budget.outputTokens < deep.budget.outputTokens);
  assert.ok(fast.budget.contextTokens < deep.budget.contextTokens);
  assert.equal(fast.budget.maxConcurrentTasks, 1);
  assert.ok(deep.budget.maxModelCalls > fast.budget.maxModelCalls);
});

test('model recommendations use explicit metadata and conservative host-memory estimates', () => {
  const profile = createResourceProfile({ osModule: fakeOs(), processMemory: { rss: 0 }, env: {} });
  const plan = planInferenceBudget({
    profile,
    complexity: 'standard',
    models: [
      { id: 'large-70b', parametersB: 70, quantizationBits: 4, minRuntimeGb: 2 },
      { id: 'small-7b', parametersB: 7, quantizationBits: 4, minRuntimeGb: 1 },
      { id: 'tiny-3b', parametersB: 3, quantizationBits: 4, minRuntimeGb: 1 },
    ],
  });
  assert.equal(plan.recommendedModel, 'small-7b');
  assert.equal(plan.modelCandidates.find((model) => model.id === 'large-70b').fitsHostRamEstimate, false);
  assert.equal(plan.modelCandidates.find((model) => model.id === 'tiny-3b').fitsHostRamEstimate, true);
  assert.match(plan.recommendationNote, /Largest estimated-memory candidate/);
});

test('low available memory reduces context and prevents optimistic model selection', () => {
  const profile = createResourceProfile({ osModule: fakeOs({ totalGb: 8, freeGb: 2 }), processMemory: { rss: 0 }, env: {} });
  const plan = planInferenceBudget({
    profile,
    effort: 'deep',
    complexity: 'hard',
    models: [{ id: 'mid-13b', parametersB: 13, quantizationBits: 4, minRuntimeGb: 1 }],
  });
  assert.equal(plan.budget.contextTokens, 2_048);
  assert.equal(plan.recommendedModel, null);
  assert.equal(plan.budget.maxConcurrentTasks, 1);
});

test('catalog rejects duplicate ids and unsafe or impossible model metadata', () => {
  assert.throws(() => validateModelCatalog([
    { id: 'same', parametersB: 7, quantizationBits: 4 },
    { id: 'same', parametersB: 3, quantizationBits: 4 },
  ]), /unique/);
  assert.throws(() => validateModelCatalog([{ id: 'huge', parametersB: 20_000, quantizationBits: 4 }]), /valid parameter/);
  assert.throws(() => validateModelCatalog([{ id: 'bad\nname', parametersB: 7, quantizationBits: 4 }]), /unique/);
});

test('manual budget overrides remain bounded', () => {
  const profile = createResourceProfile({ osModule: fakeOs(), processMemory: { rss: 0 }, env: {} });
  const plan = planInferenceBudget({
    profile,
    contextOverride: 100_000,
    outputOverride: 50_000,
  });
  assert.equal(plan.budget.contextTokens, 32_768);
  assert.equal(plan.budget.outputTokens, 8_192);
});
