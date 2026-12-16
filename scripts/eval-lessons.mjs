#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { evaluateLessonRetrieval } from '../agent/brain/memory.mjs';

function parseArgs(argv) {
  const options = { suite: 'eval/lesson-retrieval.json', out: '.kiln/benchmarks/lesson-retrieval-latest.json' };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!['--suite', '--out'].includes(key)) throw new Error(`unknown option: ${key}`);
    const value = argv[++index];
    if (!value || value.startsWith('--')) throw new Error(`missing value for ${key}`);
    options[key.slice(2)] = value;
  }
  return options;
}

function validateSuite(suite) {
  if (!suite || suite.version !== 1 || !Array.isArray(suite.lessons) || !Array.isArray(suite.cases)) {
    throw new TypeError('lesson evaluation suite must have version: 1, lessons and cases arrays');
  }
  if (!suite.lessons.length || suite.lessons.length > 500 || !suite.cases.length || suite.cases.length > 500) {
    throw new RangeError('lesson evaluation suite must contain 1-500 lessons and 1-500 cases');
  }
  const ids = new Set();
  for (const lesson of suite.lessons) {
    if (!lesson || typeof lesson.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(lesson.id) || ids.has(lesson.id)) {
      throw new TypeError('lesson ids must be unique lowercase identifiers');
    }
    ids.add(lesson.id);
    if (!Array.isArray(lesson.signatureTokens) || lesson.signatureTokens.length > 40
      || lesson.signatureTokens.some((token) => typeof token !== 'string' || !token || token.length > 100)) {
      throw new TypeError(`lesson ${lesson.id} has invalid signature tokens`);
    }
  }
  const caseIds = new Set();
  for (const item of suite.cases) {
    if (!item || typeof item.id !== 'string' || caseIds.has(item.id) || !Array.isArray(item.tokens)
      || !Array.isArray(item.relevantIds) || item.relevantIds.some((id) => !ids.has(id))) {
      throw new TypeError('evaluation cases need unique ids, token arrays and known relevant lesson ids');
    }
    caseIds.add(item.id);
  }
  const thresholds = suite.thresholds || [0.2, 0.25, 0.3, 0.4, 0.5];
  if (!Array.isArray(thresholds) || !thresholds.length
    || thresholds.some((value) => !Number.isFinite(value) || value < 0 || value > 1)) {
    throw new TypeError('thresholds must be numbers between 0 and 1');
  }
  return { ...suite, thresholds, k: Number.isInteger(suite.k) ? Math.max(1, Math.min(10, suite.k)) : 3 };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const suitePath = path.resolve(options.suite);
  const suite = validateSuite(JSON.parse(fs.readFileSync(suitePath, 'utf8')));
  const report = {
    version: 1,
    generatedAt: new Date().toISOString(),
    suite: path.relative(process.cwd(), suitePath),
    description: suite.description || '',
    ...evaluateLessonRetrieval({
      lessons: suite.lessons,
      cases: suite.cases,
      thresholds: suite.thresholds,
      k: suite.k,
    }),
  };
  const output = path.resolve(options.out);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  console.log('Kiln lesson retrieval evaluation');
  console.log('Threshold  Precision  Recall  F1     MRR    False-positive cases');
  for (const row of report.thresholds) {
    console.log(`${row.threshold.toFixed(2).padEnd(10)} ${String(row.precision).padEnd(11)} ${String(row.recall).padEnd(7)} ${String(row.f1).padEnd(6)} ${String(row.mrr).padEnd(6)} ${row.falsePositiveCases}`);
  }
  console.log(`Best validation threshold: ${report.recommendation?.threshold ?? 'n/a'} (diagnostic only; validate on a separate holdout)`);
  console.log(`Report: ${output}`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
