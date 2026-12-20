#!/usr/bin/env node
/**
 * Gate helper: recorded evaluation reports must be real measured evidence.
 *
 * A report is accepted only when it names a real suite hash, covers every task
 * in the frozen suite, carries per-task evidence (reply, failures, latency)
 * and its scores match the task results. An invented or partial score fails.
 * Status classes: not_run | blocked | failed | passed | measured.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function normalizeCategories(categories = {}) {
  const out = {};
  for (const key of Object.keys(categories).sort()) {
    const entry = categories[key] || {};
    out[key] = { passed: entry.passed, total: entry.total };
  }
  return out;
}

/** Validate a measured report against the frozen suite file it claims to run. */
export function validateMeasuredReport(report, { suitePath, label = 'report' } = {}) {
  const problems = [];
  if (!report || typeof report !== 'object' || Array.isArray(report)) return [`${label}: not an object`];
  if (report.status !== 'measured') {
    problems.push(`${label}: status is "${report.status}", not "measured"`);
    return problems;
  }
  if (!report.model || typeof report.model !== 'string') problems.push(`${label}: model label missing`);
  if (!suitePath || !fs.existsSync(suitePath)) {
    problems.push(`${label}: suite file not found: ${suitePath || '(none)'}`);
    return problems;
  }
  const raw = fs.readFileSync(suitePath);
  const suite = JSON.parse(raw.toString('utf8'));
  const suiteTasks = Array.isArray(suite.tasks) ? suite.tasks : [];
  if (!/^[0-9a-f]{64}$/.test(String(report.suite_sha256 || ''))) {
    problems.push(`${label}: suite_sha256 missing or malformed`);
  } else if (report.suite_sha256 !== sha256Buffer(raw)) {
    problems.push(`${label}: suite_sha256 does not match the current suite file`);
  }
  if (report.suite !== suite.name) problems.push(`${label}: suite name mismatch (${report.suite} != ${suite.name})`);
  if (report.tasks !== suiteTasks.length) problems.push(`${label}: tasks ${report.tasks} != suite tasks ${suiteTasks.length}`);
  const results = Array.isArray(report.results) ? report.results : [];
  if (!Array.isArray(report.results)) problems.push(`${label}: results must be an array`);
  if (results.length !== suiteTasks.length) problems.push(`${label}: results ${results.length} != tasks ${suiteTasks.length}`);
  const suiteIds = suiteTasks.map((task) => task.id);
  const resultIds = results.map((entry) => entry && entry.id);
  if (new Set(resultIds).size !== resultIds.length) problems.push(`${label}: duplicate result ids`);
  const missing = suiteIds.filter((id) => !resultIds.includes(id));
  const extra = resultIds.filter((id) => !suiteIds.includes(id));
  if (missing.length) problems.push(`${label}: missing results for ${missing.join(', ')}`);
  if (extra.length) problems.push(`${label}: results for unknown tasks ${extra.join(', ')}`);

  const categoryById = new Map(suiteTasks.map((task) => [task.id, task.category]));
  const expectedCategories = {};
  results.forEach((entry, index) => {
    const id = entry && entry.id ? entry.id : `#${index}`;
    if (!entry || typeof entry !== 'object') {
      problems.push(`${label}: result ${id} is not an object`);
      return;
    }
    if (typeof entry.passed !== 'boolean') problems.push(`${label}: result ${id} passed must be boolean`);
    if (!Array.isArray(entry.failures)) {
      problems.push(`${label}: result ${id} failures must be an array`);
    } else if (typeof entry.passed === 'boolean' && entry.passed !== (entry.failures.length === 0)) {
      problems.push(`${label}: result ${id} passed does not match its failures`);
    }
    if (!Number.isFinite(entry.latencyMs) || entry.latencyMs < 0) problems.push(`${label}: result ${id} latencyMs evidence missing`);
    if (typeof entry.reply !== 'string') {
      problems.push(`${label}: result ${id} reply evidence missing`);
    } else if (entry.passed === true && !entry.reply.trim()) {
      problems.push(`${label}: result ${id} passed with an empty reply`);
    }
    const category = categoryById.get(entry.id);
    if (category) {
      const slot = expectedCategories[category] || { passed: 0, total: 0 };
      slot.total += 1;
      if (entry.passed === true) slot.passed += 1;
      expectedCategories[category] = slot;
    }
  });

  const passedCount = results.filter((entry) => entry && entry.passed === true).length;
  if (report.passed !== passedCount) problems.push(`${label}: passed ${report.passed} != counted ${passedCount}`);
  const expectedOverall = suiteTasks.length ? Number((passedCount / suiteTasks.length).toFixed(4)) : null;
  if (report.overall !== expectedOverall) problems.push(`${label}: overall ${report.overall} != computed ${expectedOverall}`);
  if (JSON.stringify(normalizeCategories(report.by_category || {})) !== JSON.stringify(normalizeCategories(expectedCategories))) {
    problems.push(`${label}: by_category does not match task results`);
  }
  return problems;
}

/** Validate a not_run or blocked report: it must carry no score. */
export function validateUnmeasuredReport(report, { suitePath, label = 'report' } = {}) {
  const problems = [];
  if (!report || typeof report !== 'object' || Array.isArray(report)) return [`${label}: not an object`];
  if (!['not_run', 'blocked'].includes(report.status)) return [`${label}: status is "${report.status}"`];
  if (!report.reason || typeof report.reason !== 'string') problems.push(`${label}: reason missing`);
  if (!report.model || typeof report.model !== 'string') problems.push(`${label}: model label missing`);
  if (report.overall !== null) problems.push(`${label}: an unmeasured report must not carry a score`);
  if (Array.isArray(report.results) && report.results.length) problems.push(`${label}: an unmeasured report must not carry task results`);
  if (Object.hasOwn(report, 'passed') && report.passed !== null && report.passed !== undefined) {
    problems.push(`${label}: an unmeasured report must not carry a passed count`);
  }
  if (suitePath && fs.existsSync(suitePath)) {
    const raw = fs.readFileSync(suitePath);
    const suite = JSON.parse(raw.toString('utf8'));
    if (report.tasks !== suite.tasks.length) problems.push(`${label}: tasks ${report.tasks} != suite tasks ${suite.tasks.length}`);
    if (report.suite !== suite.name) problems.push(`${label}: suite name mismatch (${report.suite} != ${suite.name})`);
    if (report.suite_sha256 !== sha256Buffer(raw)) problems.push(`${label}: suite_sha256 does not match the current suite file`);
  }
  return problems;
}

/** Classify a report: not_run | blocked | failed | passed | measured. */
export function classifyReport(report) {
  if (!report || typeof report !== 'object') return 'failed';
  if (report.status === 'not_run') return 'not_run';
  if (report.status === 'blocked') return 'blocked';
  if (report.status === 'measured') {
    if (report.gate_passed === true) return 'passed';
    if (report.gate_passed === false) return 'failed';
    return 'measured';
  }
  return 'failed';
}

const DEFAULT_TARGETS = [
  { name: 'baseline', report: 'eval/baseline-results/latest.json', suite: 'eval/baseline-suite.json' },
  { name: 'identity', report: 'eval/identity-results/latest.json', suite: 'eval/identity-suite.json' },
];

function parseTargets(args) {
  const flag = (name, fallback) => {
    const index = args.indexOf(name);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
  };
  return [
    {
      name: 'baseline',
      report: path.resolve(ROOT, flag('--baseline', DEFAULT_TARGETS[0].report)),
      suite: path.resolve(ROOT, flag('--baseline-suite', DEFAULT_TARGETS[0].suite)),
    },
    {
      name: 'identity',
      report: path.resolve(ROOT, flag('--identity', DEFAULT_TARGETS[1].report)),
      suite: path.resolve(ROOT, flag('--identity-suite', DEFAULT_TARGETS[1].suite)),
    },
  ];
}

export function checkMeasuredTargets(targets) {
  const problems = [];
  const reports = {};
  for (const target of targets) {
    if (!fs.existsSync(target.report)) {
      problems.push(`${target.name}: report file not found: ${path.relative(ROOT, target.report)}`);
      continue;
    }
    let report;
    try {
      report = JSON.parse(fs.readFileSync(target.report, 'utf8'));
    } catch (error) {
      problems.push(`${target.name}: report is not valid JSON (${error.message})`);
      continue;
    }
    reports[target.name] = report;
    const status = classifyReport(report);
    if (report.status !== 'measured') {
      problems.push(`${target.name}: status is "${report.status}" (${status}) - no measurement recorded`);
      continue;
    }
    problems.push(...validateMeasuredReport(report, { suitePath: target.suite, label: target.name }));
  }
  return { ok: problems.length === 0, problems, reports };
}

function main() {
  const targets = parseTargets(process.argv.slice(2));
  const { ok, problems, reports } = checkMeasuredTargets(targets);
  for (const target of targets) {
    const report = reports[target.name];
    if (report) console.log(`${target.name}: ${classifyReport(report)} (model ${report.model || 'unknown'}, suite ${report.suite || 'unknown'})`);
  }
  if (!ok) {
    for (const problem of problems) console.error(`EVAL MEASURED FAIL: ${problem}`);
    process.exit(1);
  }
  const baseline = reports.baseline;
  const identity = reports.identity;
  console.log(`EVAL MEASURED OK baseline=${baseline.tasks} identity=${identity.tasks} model=${baseline.model}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
