/**
 * Chooses the semantic acceptance threshold from labelled paraphrases.
 *
 *   node scripts/calibrate-semantic.mjs
 *
 * The calibration set (eval/calib.json) holds teacher-written rephrasings of
 * trained questions that were never trained on, plus the original eval set.
 * Nothing here reads the fresh holdout: the threshold is picked on calib +
 * eval/set.json, then measured once on the holdout by scripts/eval.mjs.
 *
 * A candidate is only shown when every out-of-domain case is still refused and
 * the original eval set does not fall below the score it had before the
 * semantic path existed.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from '@huggingface/transformers';
import { createEngine } from '../worker/engine.js';
import { decodeMemoryVectors } from '../worker/embedding.js';
import memoryPayload from '../model/memory-vectors.js';
import weights from '../model/weights.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));

const PREFIX = 'Represent this sentence for searching relevant passages: ';
const calib = read('eval/calib.json').cases;
const main = read('eval/set.json').cases;

const MODEL = process.env.KILN_EMBED_MODEL || 'Xenova/bge-small-en-v1.5';
const embed = await pipeline('feature-extraction', MODEL, { dtype: 'q8' });
const embedAll = async (prompts) =>
  (await embed(prompts.map((prompt) => PREFIX + prompt), { pooling: 'mean', normalize: true })).tolist();

const calibVectors = await embedAll(calib.map((entry) => entry.prompt));
const mainVectors = await embedAll(main.map((entry) => entry.prompt));
const memory = decodeMemoryVectors(memoryPayload);

const answerOf = (reply) => reply.chunks.join('').trim();

// The original eval set labels by expected answer text; newer cases label by
// the memory that had to be recalled. Both are checked the way eval.mjs does.
function correctFor(entry, reply) {
  const answer = answerOf(reply).toLowerCase();
  if (Array.isArray(entry.accept)) {
    return entry.accept.some((needle) => String(reply.source || '').toLowerCase().includes(needle.toLowerCase()));
  }
  return (entry.expect || []).some((needle) => answer.includes(needle.toLowerCase()));
}

function evaluate(semanticMin, semanticMargin) {
  const engine = createEngine(weights, { memoryVectors: memory, semanticMin, semanticMargin });

  let calibCorrect = 0;
  let calibWrong = 0;
  for (const [index, entry] of calib.entries()) {
    const reply = engine.createReply({
      messages: [{ role: 'user', content: entry.prompt }],
      embedding: calibVectors[index],
    });
    if (reply.mode === 'recalled' && answerOf(reply) === entry.answer.trim()) calibCorrect += 1;
    else if (reply.mode === 'recalled') calibWrong += 1;
  }

  let mainIn = 0;
  let mainWrong = 0;
  let mainOut = 0;
  for (const [index, entry] of main.entries()) {
    const reply = engine.createReply({
      messages: [{ role: 'user', content: entry.prompt }],
      embedding: mainVectors[index],
    });
    if (entry.domain === 'out') {
      if (reply.mode === 'unknown') mainOut += 1;
      continue;
    }
    if (reply.mode === 'recalled' && correctFor(entry, reply)) mainIn += 1;
    else if (reply.mode === 'recalled') mainWrong += 1;
  }

  return { calibCorrect, calibWrong, mainIn, mainWrong, mainOut };
}

const base = evaluate(2, 2);
console.log(`lexical only: calib ${base.calibCorrect}/${calib.length} wrong ${base.calibWrong} · main ${base.mainIn}/24 wrong ${base.mainWrong} · ood ${base.mainOut}/6`);

const MINS = [0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75];
const MARGINS = [0, 0.02, 0.04, 0.06, 0.08, 0.1, 0.14, 0.2, 0.3];

const rows = [];
for (const min of MINS) {
  for (const margin of MARGINS) {
    const result = evaluate(min, margin);
    rows.push({ min, margin, ...result });
  }
}

const eligible = rows
  .filter((row) => row.mainOut === 6 && row.mainIn >= 11 && row.mainWrong <= base.mainWrong)
  .sort(
    (left, right) =>
      right.calibCorrect - left.calibCorrect ||
      right.mainIn - left.mainIn ||
      left.calibWrong - right.calibWrong ||
      right.margin - left.margin,
  );

console.log(`\n${eligible.length} of ${rows.length} candidate thresholds keep OOD 6/6, main >= 11/24 and add no wrong answers.`);
for (const row of eligible.slice(0, 8)) {
  console.log(
    `  min ${row.min.toFixed(2)} margin ${row.margin.toFixed(2)} · calib ${row.calibCorrect}/${calib.length}` +
      ` (wrong ${row.calibWrong}) · main ${row.mainIn}/24 (wrong ${row.mainWrong}) · ood ${row.mainOut}/6`,
  );
}

// The frontier, including settings that buy recall with wrong answers, so the
// trade-off is visible instead of hidden behind a filter.
const frontier = rows
  .filter((row) => row.mainOut === 6)
  .sort((left, right) => right.mainIn - left.mainIn || right.calibCorrect - left.calibCorrect)
  .slice(0, 8);
console.log('\nrecall frontier (wrong counts included):');
for (const row of frontier) {
  console.log(
    `  min ${row.min.toFixed(2)} margin ${row.margin.toFixed(2)} · main ${row.mainIn}/24 (wrong ${row.mainWrong})` +
      ` · calib ${row.calibCorrect}/${calib.length} (wrong ${row.calibWrong})`,
  );
}
