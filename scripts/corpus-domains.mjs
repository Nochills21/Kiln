/**
 * Checks the authored topic banks and reports the corpus's chat / web-app mix.
 *
 *   node scripts/corpus-domains.mjs --check-banks 20000
 *   node scripts/corpus-domains.mjs --report
 *   node scripts/corpus-domains.mjs --json
 *   node scripts/corpus-domains.mjs --check-report
 *
 * The bank check is structural: it catches empty banks, duplicate topics,
 * duplicate contexts, and a bank too small to carry its share of the target.
 * The corpus report classifies pairs that carry an explicit `domain` and uses
 * a build-vocabulary heuristic only for pairs that predate domains.
 */

import fs from 'node:fs';
import path from 'node:path';
import { summarizeCorpus, validateBanks } from './domains.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CORPUS = process.env.KILN_CORPUS
  ? path.resolve(ROOT, process.env.KILN_CORPUS)
  : path.join(ROOT, 'model', 'corpus.json');
const REPORT = path.join(ROOT, 'docs', 'topic-coverage.md');
const MARKER = /<!-- corpus-domains: (.+?) -->/;

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function readCorpus() {
  return JSON.parse(fs.readFileSync(CORPUS, 'utf8'));
}

function printSummary(summary) {
  const percent = (value) => `${(value * 100).toFixed(1)}%`;
  console.log(`Corpus by domain (${summary.total} pairs)`);
  console.log(`  web        ${String(summary.counts.web).padStart(6)}  ${percent(summary.shares.web)}`);
  console.log(`  app        ${String(summary.counts.app).padStart(6)}  ${percent(summary.shares.app)}`);
  console.log(`  build      ${String(summary.build).padStart(6)}  ${percent(summary.shares.build)}`);
  console.log(`  chat       ${String(summary.chat).padStart(6)}  ${percent(summary.shares.chat)}`);
  console.log(`  explicit   ${String(summary.explicit).padStart(6)}`);
  console.log(`  inferred   ${String(summary.inferred).padStart(6)}`);
}

if (process.argv.includes('--check-banks')) {
  const target = Math.max(1, Number(arg('check-banks', 20_000)) || 20_000);
  const result = validateBanks(ROOT, target);
  for (const warning of result.warnings) console.log(`warning: ${warning}`);
  if (result.errors.length) {
    console.error('bank verification failed:');
    for (const error of result.errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  const counts = Object.entries(result.banks)
    .map(([domain, bank]) => `${domain} ${bank.topics} topics x ${bank.contexts} = ${bank.instances}`)
    .join(', ');
  console.log(`bank verification passed: ${counts}; ${result.totalInstances} instances for target ${target}.`);
  process.exit(0);
}

if (process.argv.includes('--check-report')) {
  const summary = summarizeCorpus(readCorpus());
  if (!fs.existsSync(REPORT)) {
    console.error(`coverage verification failed: ${path.relative(ROOT, REPORT)} is missing`);
    process.exit(1);
  }
  const body = fs.readFileSync(REPORT, 'utf8');
  const match = body.match(MARKER);
  if (!match) {
    console.error('coverage verification failed: the report has no corpus-domains marker');
    process.exit(1);
  }
  let recorded;
  try {
    recorded = JSON.parse(match[1]);
  } catch {
    console.error('coverage verification failed: the corpus-domains marker is not valid JSON');
    process.exit(1);
  }
  const failures = [];
  if (recorded.total !== summary.total) failures.push(`total ${recorded.total} != corpus ${summary.total}`);
  for (const key of ['web', 'app', 'chat', 'build']) {
    const current = key === 'build' ? summary.build : summary.counts[key];
    if (recorded.counts?.[key] !== current) {
      failures.push(`${key} ${recorded.counts?.[key]} != corpus ${current}`);
    }
  }
  if (!body.includes('| **Web/app** |') || !body.includes('| Chat |')) {
    failures.push('the report is missing its Web/app or Chat row');
  }
  if (failures.length) {
    console.error(`coverage verification failed: ${failures.join('; ')}`);
    process.exit(1);
  }
  console.log(`coverage verification passed: ${summary.total} pairs, ${summary.build} build, ${summary.chat} chat.`);
  process.exit(0);
}

const summary = summarizeCorpus(readCorpus());
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  printSummary(summary);
}
