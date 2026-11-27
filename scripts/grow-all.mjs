/**
 * Runs every corpus source in priority order and keeps going when one hits its
 * quota.
 *
 *   node scripts/grow-all.mjs --target 20000
 *   node scripts/grow-all.mjs --target 20000 --lessons model/lessons/deepseek-session-6.json
 *   node scripts/grow-all.mjs --sources openrouter --concurrency 4
 *
 * Workers AI has a small free daily allocation, so it is tried first and
 * abandoned as soon as Cloudflare says it is used up. OpenRouter is next. Any
 * hand-authored lesson files given with --lessons are imported whatever the
 * providers do, because those need no quota at all.
 *
 * grow-corpus.mjs exits 3 when a provider refuses or rate limits, 0 when the
 * target was reached or the request slice finished, and any other code is a
 * real failure. Nothing here retries a source that already reported quota.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const GROW = path.join(ROOT, 'scripts', 'grow-corpus.mjs');

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}
function numArg(name, fallback) {
  const value = Number(arg(name, fallback));
  return Number.isFinite(value) ? value : fallback;
}
function listArg(name) {
  const values = [];
  for (let index = 0; index < process.argv.length; index += 1) {
    if (process.argv[index] === `--${name}` && process.argv[index + 1]) values.push(process.argv[index + 1]);
  }
  return values;
}

const target = Math.max(1, numArg('target', 20000));
const count = Math.max(1, numArg('count', 32));
const concurrency = Math.max(1, numArg('concurrency', 4));
const lessons = listArg('lessons');
const maxNeurons = arg('max-neurons', '');
const budgetArgs = maxNeurons ? ['--max-neurons', String(maxNeurons)] : [];
const sources = String(arg('sources', 'workers-ai,openrouter'))
  .split(',')
  .map((source) => source.trim())
  .filter(Boolean);

function corpusSize() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'model', 'corpus.json'), 'utf8')).length;
  } catch {
    return 0;
  }
}

function run(args) {
  console.log(`\n$ node scripts/grow-corpus.mjs ${args.join(' ')}`);
  const result = spawnSync(process.execPath, [GROW, ...args], { stdio: 'inherit', cwd: ROOT });
  return result.status ?? 1;
}

const outcomes = [];
let current = corpusSize();
console.log(`grow-all: corpus ${current}/${target}, sources ${sources.join(' -> ')}`);

for (const source of sources) {
  if (current >= target) break;
  const code = run([
    '--source',
    source,
    '--target',
    String(target),
    '--count',
    String(count),
    '--concurrency',
    String(concurrency),
    ...budgetArgs,
  ]);
  current = corpusSize();
  const outcome = code === 3 ? 'quota' : code === 0 ? 'ran' : `failed (${code})`;
  outcomes.push({ source, code, outcome, pairs: current });
  console.log(`grow-all: ${source} -> ${outcome}; corpus ${current}/${target}`);
}

// Authored pairs cost no quota, so they are imported even after every provider
// is exhausted. grow-corpus handles validation, duplicates, and locking.
for (const file of lessons) {
  if (current >= target) break;
  if (!fs.existsSync(path.resolve(ROOT, file))) {
    console.log(`grow-all: lesson file not found, skipped: ${file}`);
    continue;
  }
  const code = run(['--from', file, '--target', String(target)]);
  current = corpusSize();
  outcomes.push({ source: file, code, outcome: code === 0 ? 'imported' : `failed (${code})`, pairs: current });
  console.log(`grow-all: ${file} -> ${code === 0 ? 'imported' : `failed (${code})`}; corpus ${current}/${target}`);
}

console.log('\ngrow-all summary');
for (const row of outcomes) console.log(`  ${row.source.padEnd(42)} ${row.outcome.padEnd(12)} corpus ${row.pairs}`);
console.log(`  ${'final'.padEnd(42)} ${String(current).padStart(5)}/${target}`);

const exhausted = outcomes.length > 0 && outcomes.every((row) => row.outcome === 'quota');
if (current < target && exhausted) {
  console.log('\nEvery provider is out of quota. Author more lesson files or wait for the daily reset.');
  process.exitCode = 3;
} else if (current < target) {
  console.log('\nTarget not reached. Run again, or add --lessons with authored pairs.');
}
