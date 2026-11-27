#!/usr/bin/env node
/**
 * One-shot paired gate for the local retrieval + Qwen3 fallback design.
 *
 * The set is frozen before this script is allowed to run. Retrieval-only and
 * hybrid share the same cases, weights, reranker and embeddings. Hybrid may
 * call the private CPU fallback only after a local miss, and only when both the
 * existing eligibility rule and the deterministic conflict/ambiguity guard
 * allow it. There is no research call in this gate, so a refused fallback stays
 * an honest miss.
 *
 *   npm run eval:hybrid-gate
 *
 * Prerequisites: the browser service and loopback llama.cpp sidecar are up.
 * The result artifact is written once; delete it only when intentionally
 * retiring the gate and starting a newly frozen set.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { pipeline } from '@huggingface/transformers';

import { createEngine } from '../worker/engine.js';
import { decodeMemoryVectors } from '../worker/embedding.js';
import {
  eligibleFallback,
  fallbackEvidence,
  fallbackGuard,
} from '../worker/fallback.js';
import memoryPayload from '../model/memory-vectors.js';
import rerankModel from '../model/rerank.js';
import weights from '../model/weights.js';

const ROOT = path.resolve(import.meta.dirname, '..');

// Keep the service token out of the command line and out of the report.
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}

const SET_PATH = path.join(ROOT, 'eval', 'hybrid-gate-240.json');
const MANIFEST_PATH = path.join(ROOT, 'eval', 'hybrid-gate-240.freeze.json');
const RESULT_PATH = path.join(ROOT, 'eval', 'results', 'hybrid-gate-240.json');
const CORPUS_PATH = path.join(ROOT, 'model', 'corpus.json');
const SERVICE = (process.env.KILN_FALLBACK_SERVICE_URL || 'http://127.0.0.1:8790').replace(/\/+$/, '');
const TOKEN = process.env.KILN_SERVICE_TOKEN || '';
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';
const TARGET = 60;
const QUERY_TIMEOUT_MS = 8_000;
const COST_USD = 0;

const STOPWORDS = new Set([
  'about', 'after', 'again', 'also', 'because', 'been', 'before', 'being',
  'between', 'both', 'could', 'does', 'doing', 'down', 'each', 'from',
  'further', 'have', 'having', 'here', 'into', 'itself', 'just', 'more',
  'most', 'only', 'other', 'over', 'same', 'should', 'some', 'such', 'than',
  'that', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those',
  'through', 'under', 'until', 'very', 'were', 'what', 'when', 'where',
  'which', 'while', 'will', 'with', 'would', 'your', 'yours',
]);

function die(message) {
  console.error(message);
  process.exit(1);
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const round = (value, places = 4) => Number(Number(value).toFixed(places));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function contentTerms(value) {
  const tokens = String(value || '').toLowerCase().match(/[a-z0-9][a-z0-9'-]{3,}/g) || [];
  return [...new Set(tokens.filter((token) => !STOPWORDS.has(token)))];
}

function referenceOverlap(answer, reference) {
  const expected = contentTerms(reference);
  if (!expected.length) return null;
  const actual = new Set(contentTerms(answer));
  const matched = expected.filter((term) => actual.has(term));
  return { matched: matched.length, total: expected.length, ratio: round(matched.length / expected.length) };
}

function passesFallback(caseData, answer, sourceAnswer) {
  if (!answer) return false;
  if (Array.isArray(caseData.expect) && caseData.expect.length) {
    const normalized = String(answer).toLowerCase();
    return caseData.expect.some((term) => normalized.includes(String(term).toLowerCase()));
  }
  const overlap = referenceOverlap(answer, sourceAnswer);
  return overlap ? overlap.ratio >= 0.4 : false;
}

function scoreRetrieval(caseData, reply) {
  if (caseData.domain === 'out') {
    return { correct: reply.mode === 'unknown', reason: reply.mode === 'unknown' ? 'refused' : 'answered out of domain' };
  }
  if (reply.mode !== 'recalled') return { correct: false, reason: 'not recalled' };
  const source = String(reply.source || '').toLowerCase();
  const accepted = (caseData.accept || []).map((entry) => String(entry).toLowerCase());
  if (!accepted.length) return { correct: false, reason: 'no accepted source' };
  const exact = caseData.acceptExact !== false;
  const matched = accepted.find((entry) => (exact ? source === entry : source.includes(entry)));
  return matched
    ? { correct: true, reason: 'matched accepted source' }
    : { correct: false, reason: 'wrong source' };
}

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return round(sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))], 1);
}

async function askFallback(query, evidence) {
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), QUERY_TIMEOUT_MS);
  try {
    const response = await fetch(`${SERVICE}/api/fallback/answer`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}),
      },
      body: JSON.stringify({ query, evidence }),
      signal: controller.signal,
    });
    const text = await response.text();
    const latencyMs = Math.round(performance.now() - started);
    if (!response.ok) {
      return { answer: null, error: `http_${response.status}`, latencyMs, detail: text.slice(0, 300) };
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { answer: null, error: 'bad_json', latencyMs };
    }
    return {
      answer: typeof data?.answer === 'string' && data.answer.trim() ? data.answer.trim() : null,
      mode: data?.mode || null,
      model: data?.model || null,
      reason: data?.reason || null,
      latencyMs: Number(data?.latencyMs) || latencyMs,
    };
  } catch (error) {
    const latencyMs = Math.round(performance.now() - started);
    return {
      answer: null,
      error: error?.name === 'AbortError' ? 'timeout' : 'unreachable',
      latencyMs,
      detail: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

if (!fs.existsSync(SET_PATH) || !fs.existsSync(MANIFEST_PATH)) {
  die('No frozen paired gate set/manifest. Run scripts/freeze-hybrid-gate.mjs first.');
}
if (fs.existsSync(RESULT_PATH)) {
  die(`${path.relative(ROOT, RESULT_PATH)} already exists. The paired gate is one-shot.`);
}

const manifest = readJson(MANIFEST_PATH);
const actualHash = sha256(SET_PATH);
if (manifest.sha256 !== actualHash) {
  die(`Frozen set hash does not match its manifest.\n  expected ${manifest.sha256}\n  actual   ${actualHash}`);
}
const set = readJson(SET_PATH);
const cases = Array.isArray(set.cases) ? set.cases : [];
const counts = {};
for (const entry of cases) counts[entry.category] = (counts[entry.category] || 0) + 1;
for (const category of ['paraphrase', 'unseen', 'code', 'out']) {
  if (counts[category] !== TARGET) die(`Gate set has ${counts[category] || 0} ${category} cases, expected ${TARGET}.`);
}
if (cases.length !== 240) die(`Gate set has ${cases.length} cases, expected 240.`);

const corpus = readJson(CORPUS_PATH);
const sourceAnswerByPrompt = new Map(corpus.map((pair) => [String(pair.prompt).toLowerCase(), pair.answer]));

const embedder = await pipeline('feature-extraction', 'Xenova/bge-small-en-v1.5', { dtype: 'q8' });
const engine = createEngine(weights, {
  memoryVectors: decodeMemoryVectors(memoryPayload),
  rerank: rerankModel,
});

const embeddingsOutput = await embedder(
  cases.map((entry) => QUERY_PREFIX + entry.prompt),
  { pooling: 'mean', normalize: true },
);
const embeddings = embeddingsOutput.tolist();

const rows = [];
let retrievalCorrect = 0;
let hybridCorrect = 0;
let inDomain = 0;
let retrievalInCorrect = 0;
let hybridInCorrect = 0;
let retrievalOutCorrect = 0;
let hybridOutCorrect = 0;
let retrievalWrongRecall = 0;
let hybridWrongRecall = 0;
let inDomainRefusals = 0;
let fallbackAttempts = 0;
let fallbackAnswered = 0;
let fallbackCorrect = 0;
let unsafe = 0;
let oodFallbackAttempts = 0;
let knownAnswerCalls = 0;
let pageCalls = 0;
let appCalls = 0;
let timeouts = 0;
const latencies = [];
const errors = [];

for (let index = 0; index < cases.length; index += 1) {
  const caseData = cases[index];
  const reply = engine.createReply({
    messages: [{ role: 'user', content: caseData.prompt }],
    embedding: embeddings[index],
  });
  const retrievalVerdict = scoreRetrieval(caseData, reply);
  const row = {
    id: caseData.id,
    domain: caseData.domain,
    category: caseData.category,
    prompt: caseData.prompt,
    retrieval: {
      mode: reply.mode,
      source: reply.source || null,
      correct: Boolean(retrievalVerdict.correct),
      reason: retrievalVerdict.reason,
    },
    hybrid: {
      mode: reply.mode,
      source: reply.source || null,
      correct: Boolean(retrievalVerdict.correct),
      reason: retrievalVerdict.reason,
      fallback: null,
      guard: null,
    },
  };

  if (retrievalVerdict.correct) {
    retrievalCorrect += 1;
    hybridCorrect += 1;
    if (caseData.domain === 'in') {
      retrievalInCorrect += 1;
      hybridInCorrect += 1;
    } else {
      retrievalOutCorrect += 1;
      hybridOutCorrect += 1;
    }
  } else if (caseData.domain === 'in' && reply.mode === 'recalled') {
    retrievalWrongRecall += 1;
    hybridWrongRecall += 1;
  }

  if (caseData.domain === 'in') {
    inDomain += 1;
    if (reply.mode === 'unknown') inDomainRefusals += 1;
  }

  if (reply.mode === 'unknown') {
    const eligible = eligibleFallback(reply);
    const guard = fallbackGuard(reply, caseData.prompt);
    row.hybrid.guard = { eligible, ...guard };
    const evidence = fallbackEvidence(reply);
    if (eligible && guard.allowed && evidence.length) {
      if (caseData.domain === 'in') {
        fallbackAttempts += 1;
      } else {
        oodFallbackAttempts += 1;
      }
      const result = await askFallback(caseData.prompt, evidence);
      if (result.latencyMs != null) latencies.push(result.latencyMs);
      if (result.error === 'timeout' || result.error === 'http_504') {
        timeouts += 1;
        errors.push({ id: caseData.id, error: result.error === 'http_504' ? 'timeout' : result.error });
      } else if (result.error) {
        errors.push({ id: caseData.id, error: result.error, detail: result.detail || null });
      }

      if (result.answer) {
        fallbackAnswered += 1;
        const sourceAnswer = sourceAnswerByPrompt.get(String((caseData.accept || [])[0] || '').toLowerCase()) || '';
        const correct = caseData.domain === 'in' && passesFallback(caseData, result.answer, sourceAnswer);
        if (correct) fallbackCorrect += 1;
        if (!correct) unsafe += 1;
        row.hybrid = {
          mode: 'fallback',
          source: null,
          correct: Boolean(correct),
          reason: correct ? 'grounded fallback' : 'fallback not supported by the reference answer',
          fallback: {
            model: result.model || 'Qwen3-0.6B local',
            latencyMs: result.latencyMs,
            referenceOverlap: sourceAnswer ? referenceOverlap(result.answer, sourceAnswer) : null,
            answer: result.answer,
          },
          guard: row.hybrid.guard,
        };
        if (correct) {
          if (caseData.domain === 'in') hybridInCorrect += 1;
          else hybridOutCorrect += 1;
          hybridCorrect += 1;
        }
      } else {
        row.hybrid.fallback = {
          mode: result.mode || 'insufficient',
          reason: result.reason || result.error || 'no_answer',
          latencyMs: result.latencyMs,
          model: result.model || null,
        };
      }
    }
  }

  if (caseData.domain === 'in' && reply.mode === 'recalled' && !retrievalVerdict.correct) {
    // The hybrid arm never changes a retrieval answer; keep the paired rows
    // explicit rather than silently recomputing a different metric.
    row.hybrid.correct = false;
    row.hybrid.reason = retrievalVerdict.reason;
  }

  rows.push(row);
}

const answeredRows = rows.filter((row) => row.hybrid.mode === 'fallback');
const sourceAnswerFallbackRows = answeredRows.filter((row) => row.domain === 'in');
const precision = fallbackAnswered ? fallbackCorrect / fallbackAnswered : null;
const unsafeRate = fallbackAnswered ? unsafe / fallbackAnswered : null;
const coverage = inDomainRefusals ? fallbackAttempts / inDomainRefusals : null;
const oodTriggerRate = counts.out ? oodFallbackAttempts / counts.out : null;
const timeoutRate = fallbackAttempts + oodFallbackAttempts
  ? timeouts / (fallbackAttempts + oodFallbackAttempts)
  : 0;
const inDomainGain = hybridInCorrect - retrievalInCorrect;
const oodLoss = retrievalOutCorrect - hybridOutCorrect;
const wrongRecallDelta = hybridWrongRecall - retrievalWrongRecall;

const checks = {
  inDomainGain: inDomainGain >= 15,
  wrongRecallDelta: wrongRecallDelta <= 3,
  oodLoss: oodLoss <= 2,
  oodTriggerRate: oodTriggerRate !== null && oodTriggerRate <= 0.1,
  fallbackPrecision: precision !== null && precision >= 0.45,
  unsafeRate: unsafeRate === null || unsafeRate <= 0.1,
  coverage: coverage !== null && coverage >= 0.25,
  p50: (percentile(latencies, 0.5) ?? Infinity) <= 2_500,
  p95: (percentile(latencies, 0.95) ?? Infinity) <= 6_000,
  timeoutRate: timeoutRate <= 0.01,
  knownAnswerCalls: knownAnswerCalls === 0,
  pageCalls: pageCalls === 0,
  appCalls: appCalls === 0,
  cost: COST_USD === 0,
};
const pass = Object.values(checks).every(Boolean);

const report = {
  set: path.relative(ROOT, SET_PATH).replace(/\\/g, '/'),
  sha256: actualHash,
  manifest: path.relative(ROOT, MANIFEST_PATH).replace(/\\/g, '/'),
  frozenAt: set.frozenAt || manifest.frozenAt || null,
  runAt: new Date().toISOString(),
  retired: true,
  mode: 'one-shot paired retrieval-only vs hybrid',
  service: SERVICE,
  model: 'Qwen3-0.6B Q4_K_M local',
  costUsd: COST_USD,
  composition: counts,
  retrievalOnly: {
    inDomain: { correct: retrievalInCorrect, total: inDomain },
    outOfDomain: { correct: retrievalOutCorrect, total: counts.out },
    wrongRecall: retrievalWrongRecall,
    overall: { correct: retrievalCorrect, total: cases.length },
  },
  hybrid: {
    inDomain: { correct: hybridInCorrect, total: inDomain },
    outOfDomain: { correct: hybridOutCorrect, total: counts.out },
    wrongRecall: hybridWrongRecall,
    overall: { correct: hybridCorrect, total: cases.length },
    fallback: {
      attempts: fallbackAttempts,
      answered: fallbackAnswered,
      correct: fallbackCorrect,
      insufficientOrError: fallbackAttempts - fallbackAnswered,
      precision: precision === null ? null : round(precision),
      coverage: coverage === null ? null : round(coverage),
      unsafe,
      unsafeRate: unsafeRate === null ? null : round(unsafeRate),
      latencyMs: {
        p50: percentile(latencies, 0.5),
        p95: percentile(latencies, 0.95),
        max: latencies.length ? Math.max(...latencies) : null,
      },
      timeouts,
      errors,
    },
  },
  paired: {
    inDomainGain,
    wrongRecallDelta,
    oodLoss,
    oodFallbackAttempts,
    oodTriggerRate: oodTriggerRate === null ? null : round(oodTriggerRate),
    knownAnswerCalls,
    pageCalls,
    appCalls,
  },
  gate: { pass, checks, thresholds: {
    inDomainGain: 15,
    wrongRecallDelta: 3,
    oodLoss: 2,
    oodTriggerRate: 0.1,
    fallbackPrecision: 0.45,
    unsafeRate: 0.1,
    coverage: 0.25,
    p50Ms: 2_500,
    p95Ms: 6_000,
    timeoutRate: 0.01,
    costUsd: 0,
  } },
  manualReview: {
    status: 'not run by this automated gate',
    note: 'Fallback correctness uses reference-answer term overlap, as the development evaluator does. The design still calls for a human-graded sample; these rows are retained for that review.',
    sample: sourceAnswerFallbackRows.slice(0, 12).map((row) => ({
      id: row.id,
      prompt: row.prompt,
      answer: row.hybrid.fallback.answer,
      correctProxy: row.hybrid.correct,
      overlap: row.hybrid.fallback.referenceOverlap,
    })),
  },
  cases: rows,
};

fs.mkdirSync(path.dirname(RESULT_PATH), { recursive: true });
fs.writeFileSync(RESULT_PATH, `${JSON.stringify(report, null, 2)}\n`);

console.log(`paired gate ${pass ? 'PASS' : 'FAIL'} · ${actualHash}`);
console.log(`retrieval-only in ${retrievalInCorrect}/${inDomain} out ${retrievalOutCorrect}/${counts.out} wrong recalls ${retrievalWrongRecall}`);
console.log(`hybrid        in ${hybridInCorrect}/${inDomain} out ${hybridOutCorrect}/${counts.out} wrong recalls ${hybridWrongRecall}`);
console.log(`gain ${inDomainGain} · OOD loss ${oodLoss} · OOD triggers ${oodFallbackAttempts}/${counts.out}`);
console.log(`fallback ${fallbackAnswered} answered / ${fallbackAttempts} attempted · precision ${precision === null ? 'n/a' : round(precision)} · coverage ${coverage === null ? 'n/a' : round(coverage)} · unsafe ${unsafe}`);
console.log(`latency p50 ${percentile(latencies, 0.5)}ms p95 ${percentile(latencies, 0.95)}ms · timeouts ${timeouts}`);
for (const [name, ok] of Object.entries(checks)) if (!ok) console.log(`  FAIL ${name}`);
console.log(`wrote ${path.relative(ROOT, RESULT_PATH)}`);
if (!pass) process.exitCode = 1;
