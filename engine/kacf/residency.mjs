/**
 * KACF bounded weight-residency planner.
 *
 * This policy chooses a hot working set under an explicit byte ceiling. It does
 * not load, mmap, compress, or evict tensors; the future native runtime owns
 * those operations and must measure actual resident-set size independently.
 */

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function positiveSafeInteger(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return value;
}

function normalizeModules(modules, pinnedIds, residentIds) {
  if (!Array.isArray(modules)) throw new TypeError('modules must be an array');
  if (!Array.isArray(pinnedIds)) throw new TypeError('pinnedModuleIds must be an array');
  if (!Array.isArray(residentIds)) throw new TypeError('currentlyResidentIds must be an array');

  const pinnedSet = new Set(pinnedIds);
  const residentSet = new Set(residentIds);
  const seen = new Set();

  const normalized = modules.map((module) => {
    if (!module || typeof module !== 'object' || Array.isArray(module)) {
      throw new TypeError('each module must be an object');
    }
    const id = typeof module.id === 'string' ? module.id.trim() : '';
    if (!id) throw new TypeError('module id must be a non-empty string');
    if (seen.has(id)) throw new Error(`duplicate module id: ${id}`);
    seen.add(id);

    const bytes = positiveSafeInteger(module.bytes, `module ${id} bytes`);
    const accessCount = module.accessCount ?? 0;
    if (!Number.isSafeInteger(accessCount) || accessCount < 0) {
      throw new RangeError(`module ${id} accessCount must be a non-negative safe integer`);
    }
    const predictedNeed = module.predictedNeed ?? 0;
    if (!isFiniteNumber(predictedNeed) || predictedNeed < 0 || predictedNeed > 1) {
      throw new RangeError(`module ${id} predictedNeed must be in [0, 1]`);
    }
    const lastUsedAt = module.lastUsedAt ?? 0;
    if (!isFiniteNumber(lastUsedAt) || lastUsedAt < 0) {
      throw new RangeError(`module ${id} lastUsedAt must be a non-negative timestamp`);
    }

    const pinned =
      module.pinned === true ||
      module.role === 'core' ||
      pinnedSet.has(id);
    const resident =
      module.resident === true ||
      residentSet.has(id);

    return {
      id,
      bytes,
      role: typeof module.role === 'string' ? module.role : 'specialist',
      accessCount,
      predictedNeed,
      lastUsedAt,
      pinned,
      resident,
    };
  });

  for (const id of pinnedSet) {
    if (!seen.has(id)) throw new Error(`pinned module not found: ${id}`);
  }
  for (const id of residentSet) {
    if (!seen.has(id)) throw new Error(`resident module not found: ${id}`);
  }

  return normalized;
}

function heatScore(module, { nowMs, halfLifeMs, maxAccessCount }) {
  const frequency = maxAccessCount > 0
    ? Math.log1p(module.accessCount) / Math.log1p(maxAccessCount)
    : 0;
  const age = Math.max(0, nowMs - module.lastUsedAt);
  const recency = module.lastUsedAt > 0 ? Math.exp(-age / halfLifeMs) : 0;
  const stabilityBonus = module.resident ? 0.025 : 0;

  return Math.min(
    1,
    0.45 * frequency +
    0.35 * recency +
    0.20 * module.predictedNeed +
    stabilityBonus,
  );
}

/**
 * Select a pinned core plus the highest-value specialist working set.
 *
 * The budget applies to this process's target resident weight set, not total
 * machine RAM. Callers must reserve room for runtime, activations, KV/context
 * state, OS memory, and non-model application data before setting the budget.
 */
export function planWeightResidency({
  modules,
  maxResidentBytes,
  pinnedModuleIds = [],
  currentlyResidentIds = [],
  nowMs = Date.now(),
  halfLifeMs = 60_000,
} = {}) {
  const budget = positiveSafeInteger(maxResidentBytes, 'maxResidentBytes');
  if (!isFiniteNumber(nowMs) || nowMs < 0) {
    throw new RangeError('nowMs must be a non-negative timestamp');
  }
  if (!isFiniteNumber(halfLifeMs) || halfLifeMs <= 0) {
    throw new RangeError('halfLifeMs must be a positive finite number');
  }

  const normalized = normalizeModules(modules, pinnedModuleIds, currentlyResidentIds);
  const pinned = normalized.filter((module) => module.pinned);
  const pinnedBytes = pinned.reduce((sum, module) => sum + module.bytes, 0);
  if (pinnedBytes > budget) {
    throw new RangeError(
      `pinned core requires ${pinnedBytes} bytes, exceeding resident budget ${budget}`,
    );
  }

  const maxAccessCount = normalized.reduce(
    (maximum, module) => Math.max(maximum, module.accessCount),
    0,
  );
  const ranked = normalized
    .filter((module) => !module.pinned)
    .map((module) => ({
      ...module,
      heat: heatScore(module, { nowMs, halfLifeMs, maxAccessCount }),
    }))
    .sort((a, b) =>
      b.heat - a.heat ||
      Number(b.resident) - Number(a.resident) ||
      a.bytes - b.bytes ||
      a.id.localeCompare(b.id),
    );

  const selected = [...pinned];
  let residentBytes = pinnedBytes;
  const deferred = [];

  for (const module of ranked) {
    if (module.bytes <= budget - residentBytes) {
      selected.push(module);
      residentBytes += module.bytes;
    } else {
      deferred.push(module.id);
    }
  }

  const selectedIds = new Set(selected.map((module) => module.id));
  const currentIds = new Set(normalized.filter((module) => module.resident).map((module) => module.id));

  const loadIds = selected
    .filter((module) => !currentIds.has(module.id))
    .map((module) => module.id);
  const evictIds = [...currentIds].filter((id) => !selectedIds.has(id)).sort();
  const residentIds = selected.map((module) => module.id);
  const selectedDetails = selected.map((module) => ({
    id: module.id,
    bytes: module.bytes,
    pinned: module.pinned,
    heat: module.pinned ? 1 : Number(module.heat.toFixed(6)),
  }));

  return {
    maxResidentBytes: budget,
    residentBytes,
    remainingBytes: budget - residentBytes,
    residentIds,
    loadIds,
    evictIds,
    deferredIds: deferred,
    modules: selectedDetails,
  };
}
