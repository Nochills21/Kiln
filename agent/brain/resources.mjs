import os from 'node:os';

const GIB = 1024 ** 3;
const MAX_CONTEXT = 32_768;
const MIN_CONTEXT = 2_048;

function finitePositive(value, fallback = null) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function bytesToGb(value) {
  return Number((value / GIB).toFixed(2));
}

/**
 * Conservative host profile. GPU memory is never guessed: it is included only
 * when the operator explicitly supplies KILN_GPU_VRAM_GB.
 */
export function createResourceProfile({
  osModule = os,
  processMemory = process.memoryUsage(),
  env = process.env,
} = {}) {
  const totalBytes = finitePositive(osModule.totalmem?.(), 0);
  const freeBytes = finitePositive(osModule.freemem?.(), 0);
  const cpus = Array.isArray(osModule.cpus?.()) ? osModule.cpus() : [];
  const gpuVramGb = finitePositive(env.KILN_GPU_VRAM_GB);
  return Object.freeze({
    platform: String(osModule.platform?.() || 'unknown'),
    arch: String(osModule.arch?.() || 'unknown'),
    logicalCores: cpus.length,
    totalRamGb: bytesToGb(totalBytes),
    freeRamGb: bytesToGb(freeBytes),
    processRssGb: bytesToGb(finitePositive(processMemory?.rss, 0)),
    gpuVramGb: gpuVramGb === null ? null : Number(gpuVramGb.toFixed(2)),
    gpuMemorySource: gpuVramGb === null ? 'not detected; no hardware guess' : 'KILN_GPU_VRAM_GB operator override',
  });
}

export function validateModelCatalog(value) {
  if (!Array.isArray(value) || value.length > 32) {
    throw new TypeError('model catalog must be an array with at most 32 entries');
  }
  const ids = new Set();
  return value.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new TypeError('model catalog entries must be objects');
    const id = String(item.id || '').trim();
    const parametersB = finitePositive(item.parametersB);
    const quantizationBits = finitePositive(item.quantizationBits);
    const kvCacheGbPer1kTokens = finitePositive(item.kvCacheGbPer1kTokens, 0.08);
    if (!id || id.length > 160 || /[\r\n\0]/.test(id) || ids.has(id)) throw new TypeError('model ids must be unique non-empty single-line strings');
    if (!parametersB || parametersB > 2_000 || !quantizationBits || quantizationBits > 32) {
      throw new RangeError(`model ${id} needs valid parameter and quantization metadata`);
    }
    ids.add(id);
    return Object.freeze({
      id,
      parametersB,
      quantizationBits,
      kvCacheGbPer1kTokens,
      minRuntimeGb: finitePositive(item.minRuntimeGb, 1),
    });
  });
}

function estimateModelMemory(model, contextTokens) {
  // Weight estimate includes 20% allocator/runtime overhead. KV cache is an
  // explicit model metadata value, not inferred from a model's display name.
  const weightsGb = model.parametersB * model.quantizationBits / 8 * 1.2;
  const kvCacheGb = model.kvCacheGbPer1kTokens * (contextTokens / 1_000);
  return {
    weightsGb: Number(weightsGb.toFixed(2)),
    kvCacheGb: Number(kvCacheGb.toFixed(2)),
    runtimeGb: Number(model.minRuntimeGb.toFixed(2)),
    estimatedTotalGb: Number((weightsGb + kvCacheGb + model.minRuntimeGb).toFixed(2)),
  };
}

function complexityFor(value) {
  if (['easy', 'standard', 'hard'].includes(value)) return value;
  return 'standard';
}

/**
 * Produces an explainable resource budget, not a promise that a model will fit.
 * Candidate model metadata must be supplied by the operator or model server.
 */
export function planInferenceBudget({
  profile = createResourceProfile(),
  effort = 'standard',
  complexity = 'standard',
  models = [],
  contextOverride,
  outputOverride,
} = {}) {
  const level = ['fast', 'standard', 'deep'].includes(effort) ? effort : 'standard';
  const task = complexityFor(complexity);
  const freeRam = finitePositive(profile.freeRamGb, 0);
  const totalRam = finitePositive(profile.totalRamGb, 0);
  const reserveGb = Math.max(2, totalRam * 0.18);
  const usableRamGb = Math.max(0, freeRam - reserveGb);
  const contextBase = task === 'easy' ? 4_096 : task === 'hard' ? 16_384 : 8_192;
  const effortFactor = level === 'fast' ? 0.65 : level === 'deep' ? 1.5 : 1;
  const memoryFactor = usableRamGb < 2 ? 0.125 : usableRamGb < 6 ? 0.75 : usableRamGb < 12 ? 1 : 1.5;
  const contextTokens = clamp(
    Number.isInteger(contextOverride) ? contextOverride : Math.round(contextBase * Math.min(effortFactor, memoryFactor)),
    MIN_CONTEXT,
    MAX_CONTEXT,
  );
  const outputTokens = clamp(
    Number.isInteger(outputOverride) ? outputOverride : Math.round((task === 'hard' ? 3_072 : task === 'easy' ? 1_024 : 2_048) * (level === 'fast' ? 0.75 : level === 'deep' ? 1.25 : 1)),
    512,
    8_192,
  );
  const concurrency = usableRamGb >= 16 && level !== 'fast' ? 2 : 1;
  const catalog = validateModelCatalog(models);
  const candidates = catalog.map((model) => ({
    id: model.id,
    ...estimateModelMemory(model, contextTokens),
  })).map((model) => ({
    ...model,
    fitsHostRamEstimate: model.estimatedTotalGb <= usableRamGb,
    fitsReportedVramEstimate: profile.gpuVramGb === null ? null : model.estimatedTotalGb <= profile.gpuVramGb,
  })).sort((a, b) => a.estimatedTotalGb - b.estimatedTotalGb);
  const fitting = candidates.filter((model) => model.fitsHostRamEstimate)
    .sort((a, b) => b.estimatedTotalGb - a.estimatedTotalGb);
  return Object.freeze({
    effort: level,
    complexity: task,
    memory: Object.freeze({
      totalRamGb: totalRam,
      freeRamGb: freeRam,
      reservedRamGb: Number(reserveGb.toFixed(2)),
      usableRamGb: Number(usableRamGb.toFixed(2)),
      gpuVramGb: profile.gpuVramGb ?? null,
    }),
    budget: Object.freeze({
      contextTokens,
      outputTokens,
      maxConcurrentTasks: concurrency,
      maxModelCalls: level === 'fast' ? 8 : level === 'deep' ? 24 : 16,
    }),
    modelCandidates: candidates,
    recommendedModel: fitting[0]?.id || null,
    recommendationNote: fitting.length
      ? 'Largest estimated-memory candidate that fits the supplied host-memory budget; verify with the actual model server.'
      : catalog.length
        ? 'No supplied model metadata fits the conservative host-memory estimate; choose a smaller model or reduce context.'
        : 'No model catalog supplied. Kiln will not guess model size from its name.',
    assumptions: [
      'System free RAM is a snapshot and can change before inference.',
      'GPU VRAM is unknown unless explicitly supplied by the operator.',
      'Model memory estimates depend on accurate parameter, quantization and KV-cache metadata.',
      'A local model server may use additional memory outside this estimate.',
    ],
  });
}
