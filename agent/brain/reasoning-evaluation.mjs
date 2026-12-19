import crypto from 'node:crypto';

const CASE_KEYS = new Set(['id','category','prompt','expected','abstain','note']);
const CATEGORIES = new Set(['arithmetic','units','logic','causal','abstention']);

export function validateReasoningSuite(suite) {
  if (!suite || typeof suite !== 'object' || Array.isArray(suite)) throw new TypeError('suite must be an object');
  if (suite.version !== 1) throw new Error('unsupported reasoning suite version');
  if (!Array.isArray(suite.cases) || suite.cases.length < 1 || suite.cases.length > 500) throw new Error('cases must contain 1..500 entries');
  const ids = new Set();
  for (const item of suite.cases) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('case must be an object');
    for (const key of Object.keys(item)) if (!CASE_KEYS.has(key)) throw new Error(`unknown case field: ${key}`);
    if (typeof item.id !== 'string' || !item.id.trim()) throw new Error('case id is required');
    if (ids.has(item.id)) throw new Error(`duplicate case id: ${item.id}`);
    ids.add(item.id);
    if (!CATEGORIES.has(item.category)) throw new Error(`unsupported category: ${item.category}`);
    if (typeof item.prompt !== 'string' || !item.prompt.trim() || item.prompt.length > 1000) throw new Error(`invalid prompt: ${item.id}`);
    if (item.abstain === true) {
      if (item.expected !== undefined) throw new Error(`abstention case cannot define expected result: ${item.id}`);
    } else {
      if (!item.expected || typeof item.expected !== 'object' || Array.isArray(item.expected)) throw new Error(`expected result required: ${item.id}`);
      if (typeof item.expected.tool !== 'string' || !item.expected.tool.trim()) throw new Error(`expected tool required: ${item.id}`);
      if (!['string','number'].includes(typeof item.expected.result) || (typeof item.expected.result === 'number' && !Number.isFinite(item.expected.result))) {
        throw new Error(`expected result must be finite string or number: ${item.id}`);
      }
    }
    if (item.note !== undefined && (typeof item.note !== 'string' || item.note.length > 300)) throw new Error(`invalid note: ${item.id}`);
  }
  return { caseCount: suite.cases.length, caseIds: [...ids] };
}

export function evaluateReasoningCases(cases, solve) {
  if (!Array.isArray(cases) || typeof solve !== 'function') throw new TypeError('cases and solver are required');
  const rows = cases.map((item) => {
    let actual = null;
    let error = null;
    try { actual = solve(item.prompt); }
    catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    const abstained = actual === null || actual === undefined;
    let pass = false;
    let reason = '';
    if (error) reason = `solver threw: ${error}`;
    else if (item.abstain === true) {
      pass = abstained;
      if (!pass) reason = 'answered a case that requires abstention';
    } else if (abstained) reason = 'abstained when a deterministic answer was expected';
    else if (actual.tool !== item.expected.tool) reason = `tool ${String(actual.tool)} != ${item.expected.tool}`;
    else if (typeof item.expected.result === 'number') {
      pass = typeof actual.result === 'number' && Number.isFinite(actual.result)
        && Math.abs(actual.result - item.expected.result) <= Math.max(1e-9, Math.abs(item.expected.result) * 1e-9);
      if (!pass) reason = `result ${String(actual.result)} != ${item.expected.result}`;
    } else {
      pass = actual.result === item.expected.result;
      if (!pass) reason = `result ${String(actual.result)} != ${item.expected.result}`;
    }
    return { id: item.id, category: item.category, pass, abstained, tool: actual?.tool || null, result: actual?.result ?? null, reason };
  });
  const passed = rows.filter((row) => row.pass).length;
  const categories = {};
  for (const row of rows) {
    const bucket = categories[row.category] ||= { passed: 0, failed: 0, total: 0 };
    bucket.total += 1;
    if (row.pass) bucket.passed += 1;
    else bucket.failed += 1;
  }
  return {
    total: rows.length,
    passed,
    failed: rows.length - passed,
    passRate: Number((passed / (rows.length || 1)).toFixed(4)),
    falseAnswers: rows.filter((row) => row.category === 'abstention' && !row.abstained).length,
    missedAnswers: rows.filter((row) => row.reason.startsWith('abstained when')).length,
    categories: Object.fromEntries(Object.entries(categories).sort(([a],[b]) => a.localeCompare(b))),
    results: rows,
  };
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}
