/**
 * Checks that corpus provenance still means what it says.
 *
 * A pair labelled "human authored" must be byte-identical to a reviewed pair in
 * model/lessons/*.json, because that label is what tells a reader the answer was
 * written and reviewed here rather than produced by a teacher model. Earlier
 * local imports inherited a teacher-shaped label, so this check keeps the two
 * groups from being confused again.
 *
 *   node scripts/check-provenance.mjs
 *
 * Exits 1 and lists the offending prompts when a claim does not hold.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const corpus = JSON.parse(fs.readFileSync(path.join(ROOT, 'model', 'corpus.json'), 'utf8'));
const lessonsDir = path.join(ROOT, 'model', 'lessons');

const authored = new Map();
for (const file of fs.readdirSync(lessonsDir).filter((name) => name.endsWith('.json'))) {
  const body = JSON.parse(fs.readFileSync(path.join(lessonsDir, file), 'utf8'));
  for (const pair of Array.isArray(body) ? body : body?.pairs || []) {
    if (typeof pair?.prompt === 'string') authored.set(pair.prompt.trim(), String(pair.answer || '').trim());
  }
}

const problems = [];
let claimed = 0;
let inSession = 0;

for (const [index, pair] of corpus.entries()) {
  if (!pair?.teacher || !pair?.model) {
    problems.push(`pair ${index + 1} has no teacher or model: ${pair?.prompt || '(no prompt)'}`);
    continue;
  }
  if (pair.domain && !['web', 'app', 'chat'].includes(pair.domain)) {
    problems.push(`pair ${index + 1} has an unknown domain "${pair.domain}": ${pair.prompt}`);
  }
  if (pair.model === 'in-session authored') {
    inSession += 1;
    continue;
  }
  if (pair.model !== 'human authored') continue;
  claimed += 1;
  const prompt = String(pair.prompt || '').trim();
  const answer = String(pair.answer || '').trim();
  if (pair.teacher !== 'Kiln editor') {
    problems.push(`claimed editor authorship under teacher "${pair.teacher}": ${prompt}`);
  } else if (!authored.has(prompt)) {
    problems.push(`claimed editor authorship but no lesson file has this prompt: ${prompt}`);
  } else if (authored.get(prompt) !== answer) {
    problems.push(`claimed editor authorship but the lesson answer differs: ${prompt}`);
  }
}

const seen = new Set();
for (const pair of corpus) {
  const key = String(pair?.prompt || '').trim().toLowerCase();
  if (seen.has(key)) problems.push(`duplicate prompt: ${pair.prompt}`);
  seen.add(key);
}

if (problems.length) {
  console.error(`provenance check failed at ${corpus.length} pairs:`);
  for (const problem of problems.slice(0, 20)) console.error(`  - ${problem}`);
  if (problems.length > 20) console.error(`  ... ${problems.length - 20} more`);
  process.exit(1);
}

console.log(
  `provenance OK: ${corpus.length} pairs, ${claimed} editor pairs match a reviewed lesson file, ` +
    `${inSession} in-session pairs labelled separately, no duplicate prompts`,
);
