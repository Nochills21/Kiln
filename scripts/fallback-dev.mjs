#!/usr/bin/env node
/**
 * Development-only fallback evaluation.
 *
 * This reads only the three development sets (calib, set, fresh). It never
 * opens the frozen blind set. It finds in-domain local misses, applies the same
 * eligibility gate and conflict/ambiguity guard as the Worker, and sends only
 * guard-allowed evidence through the private browser service at
 * /api/fallback/answer.
 *
 * Prerequisites: the browser service and the loopback sidecar are running.
 *
 *   npm run browser:build
 *   npm run browser:start
 *   KILN_FALLBACK_MODEL=... npm run fallback:sidecar
 *   npm run fallback:dev
 */

import fs from 'node:fs';
import { pipeline } from '@huggingface/transformers';

import { createEngine } from '../worker/engine.js';
import { decodeMemoryVectors } from '../worker/embedding.js';
import { eligibleFallback, fallbackEvidence, fallbackGuard } from '../worker/fallback.js';
import memoryPayload from '../model/memory-vectors.js';
import rerankModel from '../model/rerank.js';
import weights from '../model/weights.js';

const SERVICE = (process.env.KILN_FALLBACK_SERVICE_URL || 'http://127.0.0.1:8790').replace(/\/+$/, '');
const TOKEN = process.env.KILN_SERVICE_TOKEN || '';
const DEV_SETS = ['eval/calib.json', 'eval/set.json', 'eval/fresh.json'];
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';
const STOPWORDS = new Set([
  'about', 'after', 'again', 'also', 'because', 'been', 'before', 'being',
  'between', 'both', 'could', 'does', 'doing', 'down', 'each', 'from',
  'further', 'have', 'having', 'here', 'into', 'itself', 'just', 'more',
  'most', 'only', 'other', 'over', 'same', 'should', 'some', 'such', 'than',
  'that', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those',
  'through', 'under', 'until', 'very', 'were', 'what', 'when', 'where',
  'which', 'while', 'will', 'with', 'would', 'your', 'yours',
]);

function contentTerms(value) {
  const tokens = String(value || '').toLowerCase().match(/[a-z0-9][a-z0-9'-]{3,}/g) || [];
  return [...new Set(tokens.filter((token) => !STOPWORDS.has(token)))];
}

function referenceOverlap(answer, reference) {
  const expected = contentTerms(reference);
  if (!expected.length) return null;
  const actual = new Set(contentTerms(answer));
  const matched = expected.filter((term) => actual.has(term));
  return { matched: matched.length, total: expected.length, ratio: matched.length / expected.length };
}

function passes(caseData, answer) {
  if (Array.isArray(caseData.expect) && caseData.expect.length) {
    const normalized = String(answer || '').toLowerCase();
    return caseData.expect.some((term) => normalized.includes(String(term).toLowerCase()));
  }
  const overlap = referenceOverlap(answer, caseData.answer);
  return overlap ? overlap.ratio >= 0.4 : null;
}

async function askService(query, evidence) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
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
    if (!response.ok) throw new Error(`private service returned HTTP ${response.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

const embedder = await pipeline('feature-extraction', 'Xenova/bge-small-en-v1.5', { dtype: 'q8' });
const engine = createEngine(weights, {
  memoryVectors: decodeMemoryVectors(memoryPayload),
  rerank: rerankModel,
});

let totalCases = 0;
let misses = 0;
let eligible = 0;
let guardBlocked = 0;
let attempts = 0;
let answered = 0;
let insufficient = 0;
let passed = 0;
let judged = 0;
const guardReasons = {};
const latencies = [];
const rows = [];

for (const file of DEV_SETS) {
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  const cases = (payload.cases || []).filter((entry) => !entry.behavior && entry.domain !== 'out');
  totalCases += cases.length;
  if (!cases.length) continue;

  const output = await embedder(
    cases.map((entry) => QUERY_PREFIX + entry.prompt),
    { pooling: 'mean', normalize: true },
  );
  const embeddings = output.tolist();

  for (let index = 0; index < cases.length; index += 1) {
    const caseData = cases[index];
    const reply = engine.createReply({
      messages: [{ role: 'user', content: caseData.prompt }],
      embedding: embeddings[index],
    });
    if (reply.mode !== 'unknown') continue;
    misses += 1;

    const evidence = fallbackEvidence(reply);
    if (!eligibleFallback(reply) || !evidence.length) {
      rows.push({
        file,
        id: caseData.id,
        status: 'skipped',
        reason: evidence.length ? 'weak_evidence' : 'no_evidence',
        prompt: caseData.prompt,
      });
      continue;
    }

    eligible += 1;
    const guard = fallbackGuard(reply, caseData.prompt);
    if (!guard.allowed) {
      guardBlocked += 1;
      const reason = guard.reason || 'guard_blocked';
      guardReasons[reason] = (guardReasons[reason] || 0) + 1;
      rows.push({
        file,
        id: caseData.id,
        status: 'guard_blocked',
        reason,
        prompt: caseData.prompt,
      });
      continue;
    }

    attempts += 1;
    const result = await askService(caseData.prompt, evidence);
    if (!result.answer) {
      insufficient += 1;
      rows.push({
        file,
        id: caseData.id,
        status: 'insufficient',
        reason: result.reason || result.mode || 'no_answer',
        prompt: caseData.prompt,
        latencyMs: result.latencyMs,
        model: result.model,
      });
      continue;
    }

    answered += 1;
    latencies.push(Number(result.latencyMs) || 0);
    const verdict = passes(caseData, result.answer);
    if (verdict !== null) {
      judged += 1;
      if (verdict) passed += 1;
    }
    rows.push({
      file,
      id: caseData.id,
      status: 'answered',
      prompt: caseData.prompt,
      answer: result.answer,
      mode: result.mode,
      model: result.model,
      latencyMs: result.latencyMs,
      referenceOverlap: referenceOverlap(result.answer, caseData.answer || ''),
      pass: verdict,
    });
  }
}

const sorted = latencies.slice().sort((a, b) => a - b);
const percentile = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] : null);
const summary = {
  service: SERVICE,
  totalCases,
  misses,
  eligible,
  guardBlocked,
  guardReasons,
  attempts,
  answered,
  insufficient,
  judged,
  passed,
  refusalRate: attempts ? insufficient / attempts : null,
  passRate: judged ? passed / judged : null,
  latencyMs: {
    p50: percentile(0.5),
    p95: percentile(0.95),
    max: sorted.at(-1) ?? null,
  },
  rows,
};

console.log(JSON.stringify(summary, null, 2));
