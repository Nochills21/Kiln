/**
 * Prototype and calibrate the candidate-union reranker.
 *
 *   node scripts/train-rerank.mjs
 *
 * Fit data: eval/set.json (main dev) and eval/calib.json (teacher paraphrases).
 * Judgment: eval/fresh.json, a separate development set. No blind holdout is
 * read or scored by this script.
 *
 * The reranker receives lexical, phrasing, exact-phrase, alias and semantic
 * candidates from the normal engine. It fits a small standardized logistic
 * model over fixed candidate features, chooses a refusal threshold on the fit
 * queries, writes model/rerank.js, and reports the dev comparison.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from '@huggingface/transformers';

import { createEngine } from '../worker/engine.js';
import { decodeMemoryVectors } from '../worker/embedding.js';
import { candidateFeatures, RERANK_FEATURES } from '../worker/rerank.js';
import memoryPayload from '../model/memory-vectors.js';
import weights from '../model/weights.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));

const PREFIX = 'Represent this sentence for searching relevant passages: ';
const MODEL = process.env.KILN_EMBED_MODEL || 'Xenova/bge-small-en-v1.5';
const embed = await pipeline('feature-extraction', MODEL, { dtype: 'q8' });
const memoryVectors = decodeMemoryVectors(memoryPayload);
const engine = createEngine(weights, { memoryVectors });

const main = read('eval/set.json').cases;
const calib = read('eval/calib.json').cases;
const fresh = read('eval/fresh.json').cases;

const normalized = (value) => String(value || '').toLowerCase().trim();

function candidateMatches(testCase, candidate) {
  if (testCase.domain === 'out') return false;
  if (testCase.gold) return normalized(candidate.source) === normalized(testCase.gold);
  if (Array.isArray(testCase.accept)) {
    const source = normalized(candidate.source);
    return testCase.accept.some((entry) => source.includes(normalized(entry)));
  }
  if (Array.isArray(testCase.expect)) {
    const answer = normalized(candidate.answer);
    return testCase.expect.some((entry) => answer.includes(normalized(entry)));
  }
  return false;
}

function replyMatches(testCase, reply) {
  if (testCase.domain === 'out') return reply.mode === 'unknown';
  if (testCase.gold) return normalized(reply.source) === normalized(testCase.gold);
  const answer = normalized(reply.chunks.join(''));
  const source = normalized(reply.source);
  if (Array.isArray(testCase.accept)) {
    return reply.mode === 'recalled' && testCase.accept.some((entry) => source.includes(normalized(entry)));
  }
  if (Array.isArray(testCase.expect)) {
    return reply.mode === 'recalled' && testCase.expect.some((entry) => answer.includes(normalized(entry)));
  }
  return false;
}

async function embedAll(cases) {
  const output = await embed(
    cases.map((testCase) => PREFIX + testCase.prompt),
    { pooling: 'mean', normalize: true },
  );
  return output.tolist();
}

async function buildQueries(cases) {
  const embeddings = await embedAll(cases);
  return cases.map((testCase, index) => {
    const reply = engine.createReply({
      messages: [{ role: 'user', content: testCase.prompt }],
      embedding: embeddings[index],
      debugCandidates: true,
    });
    const candidates = (reply.candidates || []).map((candidate) => ({
      ...candidate,
      label: candidateMatches(testCase, candidate),
      features: candidateFeatures(candidate),
    }));
    return { case: testCase, candidates };
  });
}

const fitQueries = [...(await buildQueries(main)), ...(await buildQueries(calib))];
const freshQueries = await buildQueries(fresh);
// Behaviour cases are answered by worker/behavior.js before the memory
// engine, so a memory candidate reranker cannot change them. Keep the dev
// judgment to source-labelled cases and report the omission explicitly.
const rerankable = (testCase) =>
  testCase.domain === 'out' ||
  testCase.gold ||
  Array.isArray(testCase.accept) ||
  Array.isArray(testCase.expect);
const freshJudge = fresh.filter(rerankable);
const freshJudgeQueries = freshQueries.filter((query) => rerankable(query.case));

const fitRows = fitQueries.flatMap((query) => query.candidates);
const featureCount = RERANK_FEATURES.length;
const mean = new Array(featureCount).fill(0);
const std = new Array(featureCount).fill(0);
for (const row of fitRows) {
  for (let index = 0; index < featureCount; index += 1) mean[index] += row.features[index];
}
for (let index = 0; index < featureCount; index += 1) mean[index] /= fitRows.length || 1;
for (const row of fitRows) {
  for (let index = 0; index < featureCount; index += 1) {
    const difference = row.features[index] - mean[index];
    std[index] += difference * difference;
  }
}
for (let index = 0; index < featureCount; index += 1) {
  std[index] = Math.sqrt(std[index] / (fitRows.length || 1)) || 1;
}

const normalizedRows = fitRows.map((row) => ({
  ...row,
  values: row.features.map((value, index) => (value - mean[index]) / std[index]),
}));
const positives = normalizedRows.filter((row) => row.label).length;
const negatives = normalizedRows.length - positives;
const positiveWeight = Math.max(1, Math.min(10, negatives / Math.max(1, positives)));

let bias = Math.log((positives + 1) / (negatives + 1));
const modelWeights = new Array(featureCount).fill(0);
const learningRate = 0.08;
const l2 = 0.03;
const sigmoid = (value) => 1 / (1 + Math.exp(-value));

for (let epoch = 0; epoch < 900; epoch += 1) {
  const gradient = new Array(featureCount).fill(0);
  let biasGradient = 0;
  for (const row of normalizedRows) {
    let z = bias;
    for (let index = 0; index < featureCount; index += 1) z += modelWeights[index] * row.values[index];
    const error = (sigmoid(z) - (row.label ? 1 : 0)) * (row.label ? positiveWeight : 1);
    biasGradient += error;
    for (let index = 0; index < featureCount; index += 1) {
      gradient[index] += error * row.values[index];
    }
  }
  bias -= (learningRate * biasGradient) / normalizedRows.length;
  for (let index = 0; index < featureCount; index += 1) {
    modelWeights[index] -=
      (learningRate * (gradient[index] / normalizedRows.length + l2 * modelWeights[index]));
  }
}

function probability(features) {
  let z = bias;
  for (let index = 0; index < featureCount; index += 1) {
    z += modelWeights[index] * ((features[index] - mean[index]) / std[index]);
  }
  return sigmoid(z);
}

function topFor(query) {
  const rows = query.candidates
    .map((candidate) => ({ candidate, probability: probability(candidate.features) }))
    .sort((left, right) => right.probability - left.probability);
  // Match the engine's conservative guard: an already-accepted current
  // memory is kept unless the reranker has a candidate to add when the old
  // path refused.
  return rows.find((row) => row.candidate.current) || rows[0] || null;
}

function fitStats(threshold) {
  let inCorrect = 0;
  let inWrong = 0;
  let inRefused = 0;
  let outCorrect = 0;
  let outWrong = 0;
  for (const query of fitQueries) {
    const top = topFor(query);
    if (query.case.domain === 'out') {
      if (!top || top.probability < threshold) outCorrect += 1;
      else outWrong += 1;
      continue;
    }
    if (!top || top.probability < threshold) inRefused += 1;
    else if (top.candidate.label) inCorrect += 1;
    else inWrong += 1;
  }
  return { inCorrect, inWrong, inRefused, outCorrect, outWrong };
}

let threshold = 0.5;
let best = null;
function compareScore(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  // Prefer the higher cut when the fit metrics tie; this avoids accepting a
  // marginal candidate just because a lower threshold also fit the training
  // questions.
  return left[3] - right[3];
}
for (let candidate = 0.05; candidate <= 0.951; candidate += 0.01) {
  const stats = fitStats(candidate);
  if (stats.outWrong > 0) continue;
  const score = [stats.outCorrect, stats.inCorrect, -stats.inWrong, candidate];
  if (!best || compareScore(score, best.score) > 0) {
    best = { score, threshold: candidate, stats };
  }
}
if (best) threshold = best.threshold;

function evaluateQueries(queries, cut) {
  let inCorrect = 0;
  let inRefused = 0;
  let inWrong = 0;
  let outCorrect = 0;
  let outWrong = 0;
  for (const query of queries) {
    const top = topFor(query);
    if (query.case.domain === 'out') {
      if (!top || top.probability < cut) outCorrect += 1;
      else outWrong += 1;
      continue;
    }
    if (!top || (!top.candidate.current && top.probability < cut)) inRefused += 1;
    else if (top.candidate.label) inCorrect += 1;
    else inWrong += 1;
  }
  return { inCorrect, inRefused, inWrong, outCorrect, outWrong };
}

function evaluateCurrent(cases) {
  let inCorrect = 0;
  let inRefused = 0;
  let inWrong = 0;
  let outCorrect = 0;
  let outWrong = 0;
  for (const testCase of cases) {
    const reply = engine.createReply({ messages: [{ role: 'user', content: testCase.prompt }] });
    if (testCase.domain === 'out') {
      if (reply.mode === 'unknown') outCorrect += 1;
      else outWrong += 1;
    } else if (replyMatches(testCase, reply)) inCorrect += 1;
    else if (reply.mode === 'unknown') inRefused += 1;
    else inWrong += 1;
  }
  return { inCorrect, inRefused, inWrong, outCorrect, outWrong };
}

const training = {
  fit: 'eval/set.json + eval/calib.json',
  judgment: 'eval/fresh.json',
  candidates: fitRows.length,
  positives,
  negatives,
  positiveWeight: Number(positiveWeight.toFixed(2)),
  threshold: Number(threshold.toFixed(2)),
  featureCount,
};
const payload = {
  version: '1',
  name: 'kiln-candidate-union-rerank',
  trainedAt: new Date().toISOString(),
  features: RERANK_FEATURES,
  mean,
  std,
  weights: modelWeights,
  bias,
  threshold,
  training,
};
const body =
  '// Generated by scripts/train-rerank.mjs from development sets. Do not edit by hand.\n' +
  `export default ${JSON.stringify(payload)};\n`;
fs.writeFileSync(path.join(ROOT, 'model', 'rerank.js'), body);

const datasets = [
  { name: 'main (fit)', cases: main, fitQueries: fitQueries.slice(0, main.length) },
  { name: 'calib (fit)', cases: calib, fitQueries: fitQueries.slice(main.length) },
  { name: 'fresh (dev judge)', cases: freshJudge, fitQueries: freshJudgeQueries },
];
console.log('Kiln candidate-union reranker — development report');
console.log(
  `fit ${fitRows.length} candidates (${positives} positive, ${negatives} negative) · ` +
    `threshold ${threshold.toFixed(2)} · features ${featureCount}`,
);
console.log(
  `\nfresh development judgment: ${freshJudge.length}/${fresh.length} source-labelled cases ` +
    `(${fresh.length - freshJudge.length} behaviour cases excluded; they run before the reranker).`,
);
console.log('\nset                 current in           rerank in            current out  rerank out');
for (const dataset of datasets) {
  const current = evaluateCurrent(dataset.cases);
  const reranked = evaluateQueries(dataset.fitQueries, threshold);
  const currentIn = `${current.inCorrect}/${current.cases?.length ?? dataset.cases.filter((c) => c.domain === 'in').length}`;
  const rerankIn = `${reranked.inCorrect}/${dataset.cases.filter((c) => c.domain === 'in').length}`;
  const outTotal = dataset.cases.filter((c) => c.domain === 'out').length;
  console.log(
    `${dataset.name.padEnd(19)} ${currentIn.padEnd(20)} ${rerankIn.padEnd(20)} ` +
      `${current.outCorrect}/${outTotal}`.padEnd(14) +
      `${reranked.outCorrect}/${outTotal}`,
  );
  console.log(
    `  current  in correct ${current.inCorrect} · refused ${current.inRefused} · wrong ${current.inWrong} · ` +
      `out correct ${current.outCorrect} · wrong ${current.outWrong}`,
  );
  console.log(
    `  rerank   in correct ${reranked.inCorrect} · refused ${reranked.inRefused} · wrong ${reranked.inWrong} · ` +
      `out correct ${reranked.outCorrect} · wrong ${reranked.outWrong}`,
  );
}
console.log(`\nwrote model/rerank.js · threshold ${threshold.toFixed(2)} · no blind set was read.`);
