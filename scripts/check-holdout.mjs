/**
 * Proves the fresh holdout is genuinely held out.
 *
 *   npm run check:holdout
 *
 * Fails when any fresh prompt duplicates or near-duplicates a corpus pair or a
 * prompt from the original eval set.
 */

import fs from 'node:fs';
import path from 'node:path';
import { closestMatches, NEAR_DUPLICATE } from './holdout.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));

const corpus = read('model/corpus.json');
const original = read('eval/set.json');
const fresh = read('eval/fresh.json');

const references = [
  ...corpus.map((pair) => ({ kind: 'corpus', prompt: pair.prompt })),
  ...original.cases
    .filter((entry) => entry.domain === 'in')
    .map((entry) => ({ kind: 'eval', prompt: entry.prompt })),
];

const rows = closestMatches(fresh.cases, references, NEAR_DUPLICATE);
const offenders = rows.filter((row) => row.duplicate);

console.log(`fresh prompts: ${rows.length} | references: ${references.length}`);
console.log(`near-duplicate threshold: ${NEAR_DUPLICATE} word-set Jaccard`);
const worst = [...rows].sort((left, right) => right.score - left.score).slice(0, 5);
console.log('\nclosest matches:');
for (const row of worst) {
  console.log(`  ${row.id}  ${row.score.toFixed(2)}  ${row.kind}  "${row.match}"`);
}

if (offenders.length) {
  console.error(`\nFAIL: ${offenders.length} fresh prompt(s) duplicate an existing prompt:`);
  for (const row of offenders) {
    console.error(`  ${row.id} (${row.score}) duplicates ${row.kind}: "${row.match}"`);
  }
  process.exit(1);
}

console.log(`\nOK: no fresh prompt duplicates a corpus pair or an original eval prompt.`);
