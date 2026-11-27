/**
 * Compares Workers AI models on identical topics and reports neurons per
 * accepted pair.
 *
 *   node scripts/measure-models.mjs
 *   node scripts/measure-models.mjs --a @cf/meta/llama-3.1-8b-instruct --b @cf/meta/llama-3.3-70b-instruct-fp8-fast
 *   node scripts/measure-models.mjs --requests 12 --count 12
 *
 * Each model runs in measurement mode: the same shuffled topic slice, the same
 * prompt, the same validation rules and question-mark normalisation, and no
 * writes to model/corpus.json or to the per-source topic state. Neurons per
 * accepted pair is the number that matters, because a cheaper model that
 * produces rejected pairs buys nothing.
 */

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

const models = [
  arg('a', '@cf/meta/llama-3.1-8b-instruct-fp8-fast'),
  arg('b', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'),
];
const requests = Math.max(1, numArg('requests', 8));
const count = Math.max(1, numArg('count', 12));

function measure(model) {
  console.log(`\n=== ${model} (${requests} requests x ${count} pairs) ===`);
  const run = spawnSync(
    process.execPath,
    [
      GROW,
      '--source',
      'workers-ai',
      '--measure',
      '--model',
      model,
      '--count',
      String(count),
      '--max-requests',
      String(requests),
      '--concurrency',
      '2',
    ],
    { cwd: ROOT, encoding: 'utf8' },
  );
  const output = `${run.stdout || ''}${run.stderr || ''}`;
  // Print the working lines, not just the summary, so a quota refusal is visible.
  for (const line of output.split('\n')) {
    if (line.trim()) console.log(`  ${line.trim()}`);
  }
  const match = output.match(
    /measure .*?: (\d+) requests, (\d+) returned, (\d+) accepted, ([\d.]+) neurons, ([\d.]+) neurons per accepted pair/,
  );
  if (!match) return { model, failed: true };
  return {
    model,
    requests: Number(match[1]),
    returned: Number(match[2]),
    accepted: Number(match[3]),
    neurons: Number(match[4]),
    perAccepted: Number(match[5]),
  };
}

const rows = models.map(measure);

console.log('\nmodel                                              accepted  neurons  neurons/pair');
for (const row of rows) {
  if (row.failed) {
    console.log(`${row.model.padEnd(50)} failed to run`);
    continue;
  }
  const per = row.accepted ? row.perAccepted.toFixed(2) : 'n/a';
  console.log(
    `${row.model.padEnd(50)} ${String(row.accepted).padStart(8)} ${row.neurons.toFixed(1).padStart(8)} ${String(per).padStart(12)}`,
  );
}

const [first, second] = rows;
if (!first.failed && !second.failed && first.accepted && second.accepted) {
  const ratio = second.perAccepted / first.perAccepted;
  console.log(
    `\n${first.model} costs ${ratio.toFixed(2)}x the neurons of ${second.model} per accepted pair ` +
      `(${ratio > 1 ? 'cheaper' : 'more expensive'} model is ${ratio > 1 ? first.model : second.model}).`,
  );
  const perDay = Math.floor(10_000 / Math.min(first.perAccepted, second.perAccepted));
  console.log(`At the cheaper rate, 10,000 neurons buys about ${perDay} accepted pairs per day.`);
} else {
  console.log(
    '\nNo comparison: a model produced no accepted pairs, or the daily neuron allocation is exhausted. ' +
      'Re-run after 00:00 UTC when the 10,000 neurons reset.',
  );
  process.exitCode = 3;
}
