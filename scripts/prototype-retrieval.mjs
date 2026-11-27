/**
 * Development-only retrieval/reranking prototype.
 *
 *   node scripts/prototype-retrieval.mjs
 *
 * Compares the shipped engine with the prototype override enabled. It reads
 * the three development sets only. The frozen 240-case blind set is never read
 * or scored here.
 *
 * The prototype replaces an already-accepted memory when the reranker's top
 * candidate is clearly ahead, clears a slightly lower recall floor, and has
 * independent retrieval evidence. The default engine path is unchanged.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from '@huggingface/transformers';

import { createEngine } from '../worker/engine.js';
import { decodeMemoryVectors } from '../worker/embedding.js';
import memoryPayload from '../model/memory-vectors.js';
import weights from '../model/weights.js';
import rerankModel from '../model/rerank.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';
const FILES = [
  { name: 'calib (paraphrase fit)', path: 'eval/calib.json' },
  { name: 'main dev', path: 'eval/set.json' },
  { name: 'fresh dev', path: 'eval/fresh.json' },
];

const read = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));
const normalized = (value) => String(value || '').toLowerCase().trim();

function judge(testCase, reply) {
  if (testCase.domain === 'out') return reply.mode === 'unknown';
  const source = normalized(reply.source);
  const answer = normalized(reply.chunks.join(''));
  if (testCase.gold) return reply.mode === 'recalled' && source === normalized(testCase.gold);
  if (Array.isArray(testCase.accept)) {
    return reply.mode === 'recalled' && testCase.accept.some((entry) => source.includes(normalized(entry)));
  }
  if (Array.isArray(testCase.expect)) {
    return reply.mode === 'recalled' && testCase.expect.some((entry) => answer.includes(normalized(entry)));
  }
  return false;
}

function tally(rows) {
  const total = rows.length;
  const correct = rows.filter((row) => row.correct).length;
  const refused = rows.filter((row) => row.mode === 'unknown').length;
  const wrong = rows.filter((row) => !row.correct && row.mode !== 'unknown').length;
  return { total, correct, refused, wrong };
}

function format(label, stats) {
  return `${label.padEnd(10)} ${String(stats.correct).padStart(3)}/${String(stats.total).padEnd(3)} correct · ${String(stats.refused).padStart(2)} refused · ${String(stats.wrong).padStart(2)} wrong`;
}

const memoryVectors = decodeMemoryVectors(memoryPayload);
const retrieval = createEngine(weights, { memoryVectors });
const shipped = createEngine(weights, { memoryVectors, rerank: rerankModel });
const prototype = createEngine(weights, {
  memoryVectors,
  rerank: rerankModel,
  rerankOverride: true,
});

const embedder = await pipeline(
  'feature-extraction',
  process.env.KILN_EMBED_MODEL || 'Xenova/bge-small-en-v1.5',
  { dtype: 'q8' },
);

const loaded = FILES.map((file) => {
  const payload = read(file.path);
  return {
    ...file,
    cases: (payload.cases || []).filter(
      (testCase) => !testCase.behavior && (testCase.domain === 'out' || testCase.gold || testCase.accept || testCase.expect),
    ),
  };
});

const allCases = loaded.flatMap((file) => file.cases.map((testCase) => ({ testCase, file: file.name })));
const output = await embedder(
  allCases.map(({ testCase }) => QUERY_PREFIX + testCase.prompt),
  { pooling: 'mean', normalize: true },
);
const embeddings = output.tolist();

const rows = allCases.map(({ testCase, file }, index) => {
  const input = {
    messages: [{ role: 'user', content: testCase.prompt }],
    embedding: embeddings[index],
  };
  const baseline = retrieval.createReply(input);
  const current = shipped.createReply(input);
  const after = prototype.createReply(input);
  return {
    id: testCase.id,
    file,
    domain: testCase.domain || 'in',
    baseline: { mode: baseline.mode, source: baseline.source, correct: judge(testCase, baseline) },
    current: { mode: current.mode, source: current.source, correct: judge(testCase, current) },
    after: { mode: after.mode, source: after.source, correct: judge(testCase, after) },
  };
});

console.log('Kiln retrieval prototype — development sets only');
console.log('baseline: no reranker (same protocol as the frozen blind run)');
console.log('shipped: reranker adds recall on refusal, defers to current');
console.log('prototype: same reranker + evidence-gated override + 0.89 recall floor');
console.log('');

let totalBaseline = 0;
let totalCurrent = 0;
let totalAfter = 0;
let totalCases = 0;
for (const file of loaded) {
  const subset = rows.filter((row) => row.file === file.name);
  const baseline = tally(subset.map((row) => row.baseline));
  const current = tally(subset.map((row) => row.current));
  const after = tally(subset.map((row) => row.after));
  totalBaseline += baseline.correct;
  totalCurrent += current.correct;
  totalAfter += after.correct;
  totalCases += subset.length;
  console.log(file.name);
  console.log(`  ${format('baseline', baseline)}`);
  console.log(`  ${format('shipped', current)}`);
  console.log(`  ${format('prototype', after)}`);
  console.log(
    `  delta vs shipped ${after.correct - current.correct >= 0 ? '+' : ''}${after.correct - current.correct} correct`,
  );
}

const inRows = rows.filter((row) => row.domain === 'in');
const outRows = rows.filter((row) => row.domain === 'out');
console.log('');
console.log('in-domain');
console.log(`  ${format('baseline', tally(inRows.map((row) => row.baseline)))}`);
console.log(`  ${format('shipped', tally(inRows.map((row) => row.current)))}`);
console.log(`  ${format('prototype', tally(inRows.map((row) => row.after)))}`);
console.log('out-of-domain');
console.log(`  ${format('baseline', tally(outRows.map((row) => row.baseline)))}`);
console.log(`  ${format('shipped', tally(outRows.map((row) => row.current)))}`);
console.log(`  ${format('prototype', tally(outRows.map((row) => row.after)))}`);
console.log('');
console.log(
  `overall ${totalBaseline}/${totalCases} baseline → ${totalCurrent}/${totalCases} shipped → ` +
    `${totalAfter}/${totalCases} prototype ` +
    `(${((totalBaseline / totalCases) * 100).toFixed(1)}% → ` +
    `${((totalCurrent / totalCases) * 100).toFixed(1)}% → ${((totalAfter / totalCases) * 100).toFixed(1)}%)`,
);

const fixed = rows.filter((row) => !row.current.correct && row.after.correct);
const regressed = rows.filter((row) => row.current.correct && !row.after.correct);
const changed = rows.filter((row) => row.current.source !== row.after.source);
console.log('');
console.log(`vs shipped: changed ${changed.length} · fixed ${fixed.length} · regressed ${regressed.length}`);
if (fixed.length) console.log(`fixed ids: ${fixed.map((row) => row.id).join(', ')}`);
if (regressed.length) {
  console.log(`regressed ids: ${regressed.map((row) => row.id).join(', ')}`);
  for (const row of regressed) {
    console.log(
      `  ${row.id}: ${row.current.mode}/${row.current.source} → ${row.after.mode}/${row.after.source}`,
    );
  }
}
console.log('blind set: not read (one-shot score remains unchanged).');
