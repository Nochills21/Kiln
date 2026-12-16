const CASE_KEYS = new Set([
  'id', 'kind', 'prompt', 'context', 'groups', 'forbid', 'mode',
  'maxWords', 'maxSentences', 'format', 'table', 'example',
  'limitation', 'conflict', 'partial', 'evidence', 'contextSwitch',
]);

export function countSentences(input) {
  const protectedDot = '\uE000';
  const prose = String(input ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\b(?:e\.g\.|i\.e\.|vs\.|mr\.|mrs\.|ms\.|dr\.)/gi,
      (match) => match.replace(/\./g, protectedDot))
    .replace(/(\d)\.(\d)/g, `$1${protectedDot}$2`)
    .replace(/\uE000/g, protectedDot);
  return prose
    .split(/[.!?]+(?=\s|$)/)
    .filter((part) => part.trim().length > 0)
    .length;
}

function requireString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
}

export function validateAnswerQualitySet(set) {
  if (!set || typeof set !== 'object' || Array.isArray(set)) {
    throw new TypeError('answer-quality set must be an object');
  }
  if (!Array.isArray(set.cases) || set.cases.length === 0) {
    throw new TypeError('answer-quality set must contain at least one case');
  }
  if (set.note !== undefined && typeof set.note !== 'string') {
    throw new TypeError('set note must be a string');
  }
  const ids = new Set();
  for (const [index, item] of set.cases.entries()) {
    const label = `case[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new TypeError(`${label} must be an object`);
    }
    for (const key of Object.keys(item)) {
      if (!CASE_KEYS.has(key)) throw new TypeError(`${label} has unknown field: ${key}`);
    }
    requireString(item.id, `${label}.id`);
    requireString(item.kind, `${label}.kind`);
    requireString(item.prompt, `${label}.prompt`);
    if (ids.has(item.id)) throw new TypeError(`duplicate answer-quality case id: ${item.id}`);
    ids.add(item.id);
    if (item.context !== undefined
      && (!Array.isArray(item.context) || item.context.some((value) => typeof value !== 'string'))) {
      throw new TypeError(`${label}.context must be an array of strings`);
    }
    if (item.groups !== undefined
      && (!Array.isArray(item.groups) || item.groups.some((group) =>
        !Array.isArray(group) || group.length === 0 || group.some((term) =>
          typeof term !== 'string' || !term.trim())))) {
      throw new TypeError(`${label}.groups must contain non-empty string groups`);
    }
    if (item.forbid !== undefined
      && (!Array.isArray(item.forbid) || item.forbid.some((term) =>
        typeof term !== 'string' || !term.trim()))) {
      throw new TypeError(`${label}.forbid must be an array of non-empty strings`);
    }
    for (const key of ['maxWords', 'maxSentences']) {
      if (item[key] !== undefined && (!Number.isSafeInteger(item[key]) || item[key] < 1)) {
        throw new TypeError(`${label}.${key} must be a positive safe integer`);
      }
    }
    if (item.mode !== undefined) requireString(item.mode, `${label}.mode`);
    if (item.format !== undefined && item.format !== 'bullets') {
      throw new TypeError(`${label}.format is unsupported`);
    }
    if (item.limitation !== undefined && !['table', 'example'].includes(item.limitation)) {
      throw new TypeError(`${label}.limitation is unsupported`);
    }
    for (const key of ['table', 'example', 'conflict', 'partial', 'evidence', 'contextSwitch']) {
      if (item[key] !== undefined && typeof item[key] !== 'boolean') {
        throw new TypeError(`${label}.${key} must be a boolean`);
      }
    }
  }
  return Object.freeze({ caseCount: set.cases.length, caseIds: Object.freeze([...ids]) });
}

export function summarizeAnswerQuality(results) {
  if (!Array.isArray(results)) throw new TypeError('results must be an array');
  const groups = new Map();
  for (const result of results) {
    const kind = typeof result?.kind === 'string' && result.kind ? result.kind : 'uncategorized';
    const current = groups.get(kind) || { kind, passed: 0, failed: 0, total: 0 };
    current.total += 1;
    if (result?.pass === true) current.passed += 1;
    else current.failed += 1;
    groups.set(kind, current);
  }
  const passed = results.filter((result) => result?.pass === true).length;
  const total = results.length;
  const byKind = [...groups.values()]
    .sort((a, b) => a.kind.localeCompare(b.kind))
    .map((group) => ({
      ...group,
      passRate: group.total ? Number((group.passed / group.total).toFixed(4)) : 0,
    }));
  return Object.freeze({
    passed,
    failed: total - passed,
    total,
    passRate: total ? Number((passed / total).toFixed(4)) : 0,
    byKind: Object.freeze(byKind.map((group) => Object.freeze(group))),
  });
}
