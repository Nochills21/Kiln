/**
 * Conservative, backend-neutral device profiling for Kiln's local inference.
 *
 * The model memory figures below are planning estimates for quantized model
 * classes, not guarantees for arbitrary checkpoints. Before a model is
 * automatically installed or loaded, its exact weight, KV-cache, and runtime
 * working set must be measured on the target backend.
 */
import os from 'node:os';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
const DEFAULT_UNKNOWN_MEMORY = 4 * GiB;

const MODEL_CLASSES = Object.freeze([
  { id: 'tiny-0.5b-q4', parametersB: 0.5, estimatedWorkingSetBytes: 768 * MiB },
  { id: 'small-1.5b-q4', parametersB: 1.5, estimatedWorkingSetBytes: 1.5 * GiB },
  { id: 'medium-3b-q4', parametersB: 3, estimatedWorkingSetBytes: 3.25 * GiB },
  { id: 'large-7b-q4', parametersB: 7, estimatedWorkingSetBytes: 6.5 * GiB },
  { id: 'xlarge-14b-q4', parametersB: 14, estimatedWorkingSetBytes: 13.5 * GiB },
]);

function finitePositive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function boundedInteger(value, fallback, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.floor(number)));
}

function classifyTier(totalMemoryBytes) {
  if (totalMemoryBytes <= 4 * GiB) return 'constrained';
  if (totalMemoryBytes <= 8 * GiB) return 'balanced';
  if (totalMemoryBytes <= 16 * GiB) return 'performance';
  return 'workstation';
}

function contextLimit(memoryBudgetBytes) {
  if (memoryBudgetBytes >= 12 * GiB) return 16_384;
  if (memoryBudgetBytes >= 5 * GiB) return 8_192;
  if (memoryBudgetBytes >= 1.5 * GiB) return 4_096;
  return 2_048;
}

/**
 * Normalize observed hardware into a conservative memory/CPU budget.
 *
 * Inputs are injectable so browser/native adapters and tests can provide
 * measured values without making this module depend on a specific platform API.
 */
export function createDeviceProfile(input = {}) {
  const observedTotal = finitePositive(input.totalMemoryBytes);
  const totalMemoryBytes = observedTotal || DEFAULT_UNKNOWN_MEMORY;
  const availableInput = finitePositive(input.availableMemoryBytes);
  const availableMemoryBytes = availableInput
    ? Math.min(totalMemoryBytes, availableInput)
    : null;
  const cpuCores = boundedInteger(input.cpuCores, 4, 1, 256);
  const platform = String(input.platform || 'unknown').toLowerCase();
  const architecture = String(input.architecture || 'unknown').toLowerCase();
  const mobile = input.mobile === true;
  const batterySaver = input.batterySaver === true;

  // Keep memory headroom for the OS, UI, browser and other active applications.
  const totalMemoryCap = totalMemoryBytes * (mobile ? 0.22 : 0.30);
  const availableMemoryCap = availableMemoryBytes === null
    ? totalMemoryCap
    : Math.max(0, (availableMemoryBytes - Math.min(availableMemoryBytes * 0.10, 512 * MiB)) * 0.65);
  const memoryBudgetBytes = Math.floor(Math.min(totalMemoryCap, availableMemoryCap));

  const tier = classifyTier(totalMemoryBytes);
  const maximumThreads = Math.max(1, Math.min(8, cpuCores - 1));
  const efficientThreads = Math.max(1, Math.min(maximumThreads, 6));
  const recommendedThreads = batterySaver
    ? Math.min(efficientThreads, 2)
    : efficientThreads;
  const maximumContextTokens = contextLimit(memoryBudgetBytes);
  const safeContextTokens = batterySaver
    ? Math.max(1_024, Math.floor(maximumContextTokens / 2))
    : maximumContextTokens;

  let recommendedModel = null;
  for (const candidate of MODEL_CLASSES) {
    if (candidate.estimatedWorkingSetBytes <= memoryBudgetBytes) {
      recommendedModel = { ...candidate };
    }
  }

  return Object.freeze({
    tier,
    totalMemoryBytes: Math.floor(totalMemoryBytes),
    availableMemoryBytes: availableMemoryBytes === null
      ? null
      : Math.floor(availableMemoryBytes),
    memoryBudgetBytes,
    cpuCores,
    maximumThreads,
    recommendedThreads,
    maximumContextTokens: safeContextTokens,
    batterySaver,
    mobile,
    platform,
    architecture,
    memoryEstimated: observedTotal === null,
    recommendedModel,
  });
}

/**
 * Convert a device profile into a bounded runtime configuration.
 *
 * Explicit user/environment overrides are honoured only inside the device's
 * safe limits. Parallel generations remain disabled by default to avoid
 * multiplying model and KV-cache memory.
 */
export function createLocalRuntimePlan(profile, overrides = {}) {
  const device = profile?.memoryBudgetBytes === undefined
    ? createDeviceProfile(profile || {})
    : profile;

  const requestedContext = finitePositive(overrides.contextTokens);
  const requestedThreads = finitePositive(overrides.threads);
  const contextTokens = requestedContext
    ? Math.max(1_024, Math.min(device.maximumContextTokens, 2 ** Math.floor(Math.log2(requestedContext))))
    : device.maximumContextTokens;
  const threads = requestedThreads
    ? Math.max(1, Math.min(device.maximumThreads, Math.floor(requestedThreads)))
    : device.recommendedThreads;

  return Object.freeze({
    tier: device.tier,
    modelMemoryBudgetBytes: device.memoryBudgetBytes,
    recommendedModel: device.recommendedModel,
    contextTokens,
    threads,
    parallel: 1,
    maxOutputTokens: Math.min(1_024, Math.max(256, Math.floor(contextTokens / 4))),
    batterySaver: device.batterySaver,
    contextWasCapped: Boolean(requestedContext && contextTokens < requestedContext),
    threadsWereCapped: Boolean(requestedThreads && threads < requestedThreads),
  });
}

/** Detect a conservative Node/Electron host profile. */
export function detectNodeDeviceProfile(overrides = {}) {
  const totalMemoryBytes = finitePositive(overrides.totalMemoryBytes) || os.totalmem();
  const availableMemoryBytes = finitePositive(overrides.availableMemoryBytes) || os.freemem();
  const cpuCores = boundedInteger(
    overrides.cpuCores,
    typeof os.availableParallelism === 'function'
      ? os.availableParallelism()
      : os.cpus().length,
    1,
    256,
  );

  return createDeviceProfile({
    totalMemoryBytes,
    availableMemoryBytes,
    cpuCores,
    platform: overrides.platform || process.platform,
    architecture: overrides.architecture || process.arch,
    mobile: overrides.mobile === true,
    batterySaver: overrides.batterySaver === true,
  });
}

export const LOCAL_MODEL_CLASSES = MODEL_CLASSES;
