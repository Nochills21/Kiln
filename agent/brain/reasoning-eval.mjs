import crypto from 'node:crypto';

const MAX_CASES = 500;
const ABSTENTION = /\b(?:cannot|can't|unable to|not enough|insufficient|do not|does not|doesn't)\b.{0,48}\b(?:determine|know|tell|establish|conclude|infer|information|evidence|data|prove)\b|\b(?:undetermined|unknown|inconclusive)\b/i;
const CONTRADICTION = /\b(?:contradict(?:ion|ory|s)?|inconsistent premises|mutually exclusive)\b/i;

function normalized(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim().replace(/\s+/g, ' ');
}

function numericTokens(value) {
  const matches = String(value ?? '').match(/(?<![\p{L}\p{N}])[-+]?\d+(?:,\d{3})*(?:\.\d+)?(?![\p{L}\p{N}])/gu) || [];
  return matches.map((token) => Number(token.replace(/,/g, ''))).filter(Number.isFinite);
}

function validNumbers(value, field, id) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20
    || value.some((item) => !(typeof item === 'number' && Number.isFinite(item)))) {
    throw new TypeError('case ' + id + ' ' + field + ' must be an array of finite numbers');
  }
  return [...value];
}

export function validateReasoningEvalSet(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1
    || !Array.isArray(value.cases) || value.cases.length < 1 || value.cases.length > MAX_CASES) {
    throw new TypeError('reasoning evaluation set must have version 1 and 1-' + MAX_CASES + ' cases');
  }
  const ids = new Set();
  const cases = value.cases.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new TypeError('case ' + (index + 1) + ' must be an object');
    }
    if (typeof item.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(item.id) || ids.has(item.id)) {
      throw new TypeError('case ' + (index + 1) + ' has an invalid or duplicate id');
    }
    ids.add(item.id);
    if (typeof item.category !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(item.category)
      || typeof item.prompt !== 'string' || item.prompt.trim().length < 8 || item.prompt.length > 4_000) {
      throw new TypeError('case ' + item.id + ' needs a category and prompt');
    }
    const expect = item.expect === undefined ? [] : item.expect;
    const forbid = item.forbid === undefined ? [] : item.forbid;
    for (const [field, list] of [['expect', expect], ['forbid', forbid]]) {
      if (!Array.isArray(list) || list.length > 20
        || list.some((entry) => typeof entry !== 'string' || !entry.trim() || entry.length > 160)) {
        throw new TypeError('case ' + item.id + ' ' + field + ' must contain bounded non-empty strings');
      }
    }
    const expectNumbers = validNumbers(item.expectNumbers, 'expectNumbers', item.id);
    const forbidNumbers = validNumbers(item.forbidNumbers, 'forbidNumbers', item.id);
    if (item.expectMode !== undefined && !['computed', 'unknown'].includes(item.expectMode)) {
      throw new TypeError('case ' + item.id + ' has unsupported expectMode');
    }
    if (item.expectAbstention !== undefined && typeof item.expectAbstention !== 'boolean') {
      throw new TypeError('case ' + item.id + ' expectAbstention must be boolean');
    }
    if (item.expectContradiction !== undefined && typeof item.expectContradiction !== 'boolean') {
      throw new TypeError('case ' + item.id + ' expectContradiction must be boolean');
    }
    if (!expect.length && !expectNumbers.length && !item.expectMode
      && item.expectAbstention === undefined && item.expectContradiction === undefined) {
      throw new TypeError('case ' + item.id + ' must define at least one scoring condition');
    }
    const allowed = new Set(['id','category','prompt','expect','forbid','expectNumbers','forbidNumbers','expectMode','expectAbstention','expectContradiction']);
    for (const key of Object.keys(item)) if (!allowed.has(key)) {
      throw new TypeError('case ' + item.id + ' has unknown field: ' + key);
    }
    return Object.freeze({
      ...item,
      prompt: item.prompt.trim(),
      expect: Object.freeze([...expect]),
      forbid: Object.freeze([...forbid]),
      expectNumbers: Object.freeze(expectNumbers),
      forbidNumbers: Object.freeze(forbidNumbers),
    });
  });
  return Object.freeze({ version: 1, description: String(value.description || '').slice(0, 500), cases: Object.freeze(cases) });
}

export function scoreReasoningCase(testCase, reply) {
  const answer = String(reply?.answer ?? '');
  const text = ' ' + normalized(answer) + ' ';
  const numbers = numericTokens(answer);
  const reasons = [];
  for (const phrase of testCase.expect || []) {
    const needle = ' ' + normalized(phrase) + ' ';
    if (needle.trim() && !text.includes(needle)) reasons.push('missing phrase "' + phrase + '"');
  }
  for (const phrase of testCase.forbid || []) {
    const needle = ' ' + normalized(phrase) + ' ';
    if (needle.trim() && text.includes(needle)) reasons.push('forbidden phrase "' + phrase + '"');
  }
  for (const expected of testCase.expectNumbers || []) {
    if (!numbers.some((actual) => Math.abs(actual - expected) < 1e-9)) {
      reasons.push('missing exact numeric value ' + expected);
    }
  }
  for (const forbidden of testCase.forbidNumbers || []) {
    if (numbers.some((actual) => Math.abs(actual - forbidden) < 1e-9)) {
      reasons.push('contains forbidden numeric value ' + forbidden);
    }
  }
  if (testCase.expectMode && reply?.mode !== testCase.expectMode) {
    reasons.push('mode ' + String(reply?.mode) + ' != ' + testCase.expectMode);
  }
  if (testCase.expectAbstention !== undefined && ABSTENTION.test(answer) !== testCase.expectAbstention) {
    reasons.push(testCase.expectAbstention ? 'expected an explicit uncertainty/abstention signal' : 'unexpected abstention signal');
  }
  if (testCase.expectContradiction !== undefined
    && CONTRADICTION.test(answer) !== testCase.expectContradiction) {
    reasons.push(testCase.expectContradiction ? 'expected contradiction to be identified' : 'unexpected contradiction claim');
  }
  return { pass: reasons.length === 0, reasons, numericValues: numbers };
}

export function summarizeReasoningResults(results = []) {
  const groups = new Map();
  for (const result of results) {
    const category = String(result.category || 'uncategorized');
    if (!groups.has(category)) groups.set(category, { passed: 0, failed: 0 });
    const group = groups.get(category);
    if (result.pass) group.passed += 1;
    else group.failed += 1;
  }
  const categories = Object.fromEntries([...groups.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([name, counts]) => [name, { ...counts, total: counts.passed + counts.failed,
      passRate: Number((counts.passed / (counts.passed + counts.failed || 1)).toFixed(3)) }]));
  const passed = results.filter((item) => item.pass).length;
  return {
    cases: results.length,
    passed,
    failed: results.length - passed,
    passRate: Number((passed / (results.length || 1)).toFixed(3)),
    categories,
  };
}

export function reasoningSetDigest(source) {
  return crypto.createHash('sha256').update(String(source)).digest('hex');
}
