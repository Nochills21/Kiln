#!/usr/bin/env node
/**
 * Retrieval-only evaluation, separate from answer correctness.
 *
 *   node scripts/eval-retrieval.mjs                    # all sets, all paths
 *   node scripts/eval-retrieval.mjs --set calib        # one set
 *   node scripts/eval-retrieval.mjs --no-semantic      # lexical paths only
 *   node scripts/eval-retrieval.mjs --json --out eval/results/retrieval.json
 *
 * The benchmark is a diagnostic, not a leaderboard. It measures where the
 * accepted (gold) memory lands in the ranked list:
 *
 *   calib   — 58 teacher-written paraphrases with a named gold prompt; this
 *             set also trained the reranker, so treat it as development data.
 *   exact   — a deterministic stride sample of corpus prompts; gold is the
 *             prompt itself. Measures exact-keyword retention.
 *   fresh   — the 24 in-domain cases of eval/fresh.json whose `accept` list
 *             names gold prompts. This is a held-out set; it is reported, not
 *             tuned against.
 *   abbrev  — short technical queries that use an abbreviation the corpus
 *             never contains (docs, db, llm, infra); gold is a corpus prompt
 *             that spells the idea out.
 *
 * Relevance is a set of accepted prompts: a case is a hit at K when any
 * accepted prompt is in the top K. Recall@K, MRR@10 and NDCG@10 (binary
 * relevance, one relevant item) are reported per set. Precision@5 is the
 * share of the first five slots that are accepted, so a single-gold case can
 * only reach 0.2; it is shown for completeness and labelled as such.
 *
 * Latency is wall-clock for the retrieve() call in Node. Cached latency is
 * the same query repeated, which exercises the per-engine ranking cache.
 * Workerd may differ; this is a local proxy, not a Cloudflare measurement.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntimeEngine } from '../worker/runtime-engine.js';
import { decodeMemoryVectors } from '../worker/embedding.js';
import { selectEvidence } from '../worker/retrieval.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const flag = (name) => process.argv.includes(`--${name}`);
const jsonMode = flag('json');
const semantic = !flag('no-semantic');
const limit = Math.max(5, Number(arg('limit', '10')) || 10);
const sample = Math.max(20, Number(arg('sample', '100')) || 100);
const outPath = arg('out', '') ? path.resolve(ROOT, arg('out')) : '';
const selectedSets = String(arg('set', 'all'))
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean);

const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));
const corpus = readJson('model/corpus.json');
const corpusPrompts = new Set(corpus.map((pair) => pair.prompt));
const norm = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function exactSample() {
  // A fixed stride over corpus order keeps the sample deterministic without
  // sorting 20,120 prompts on every run.
  const stride = Math.max(1, Math.floor(corpus.length / sample));
  const cases = [];
  const seen = new Set();
  for (let index = 0; index < corpus.length && cases.length < sample; index += stride) {
    const prompt = corpus[index].prompt;
    if (!prompt || seen.has(prompt)) continue;
    seen.add(prompt);
    cases.push({ id: `x-${String(cases.length + 1).padStart(3, '0')}`, prompt, gold: [prompt] });
  }
  return cases;
}

function freshCases() {
  return readJson('eval/fresh.json').cases
    .filter((entry) => entry.domain === 'in' && Array.isArray(entry.accept) && entry.accept.length)
    .map((entry) => ({ id: entry.id, prompt: entry.prompt, gold: entry.accept }));
}

const SETS = {
  calib: () =>
    readJson('eval/calib.json').cases.map((entry) => ({
      id: entry.id,
      prompt: entry.prompt,
      gold: [entry.gold],
    })),
  exact: exactSample,
  fresh: freshCases,
  abbrev: () =>
    readJson('eval/retrieval-abbrev.json').cases.map((entry) => ({
      id: entry.id,
      prompt: entry.prompt,
      gold: [entry.gold],
    })),
};

for (const setName of Object.keys(SETS)) {
  if (selectedSets.includes('all') || selectedSets.includes(setName)) continue;
  delete SETS[setName];
}
if (!Object.keys(SETS).length) {
  console.error(`Unknown --set value. Choose all, ${Object.keys(SETS).join(', ')}.`);
  process.exit(2);
}

// BGE's retrieval instruction is part of how the model is meant to be used;
// the same string is sent from the browser.
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

const weightSet = (await import(pathToFileURL(path.join(ROOT, 'model/weights.js')).href)).default;
const memoryPayload = (await import(pathToFileURL(path.join(ROOT, 'model/memory-vectors.js')).href))
  .default;
const memoryVectors = semantic ? decodeMemoryVectors(memoryPayload) : null;
const engine = createRuntimeEngine(weightSet, { memoryVectors });

let embedder = null;
if (semantic) {
  const { pipeline } = await import('@huggingface/transformers');
  embedder = await pipeline(
    'feature-extraction',
    process.env.KILN_EMBED_MODEL || 'Xenova/bge-small-en-v1.5',
    { dtype: 'q8' },
  );
}

const MODES = semantic
  ? [
      { id: 'lexical', label: 'lexical', options: { mode: 'lexical', expand: false } },
      { id: 'expanded', label: 'lexical+expansion', options: { mode: 'lexical', expand: true } },
      { id: 'semantic', label: 'semantic', options: { mode: 'semantic' } },
      { id: 'fused', label: 'fused', options: { mode: 'fused' } },
    ]
  : [
      { id: 'lexical', label: 'lexical', options: { mode: 'lexical', expand: false } },
      { id: 'expanded', label: 'lexical+expansion', options: { mode: 'lexical', expand: true } },
    ];

const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
};
const percentile = (values, fraction) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)] : 0;
};
const round = (value, places = 3) => Number(Number(value).toFixed(places));

function matchesGold(source, gold) {
  const haystack = norm(source);
  return gold.some((entry) => {
    const needle = norm(entry);
    return needle && haystack.includes(needle);
  });
}

function firstRelevantRank(rows, gold) {
  const at = rows.findIndex((row) => matchesGold(row.source, gold));
  return at < 0 ? Infinity : at + 1;
}

function summarize(ranks, precision) {
  const total = ranks.length || 1;
  const share = (k) => ranks.filter((rank) => rank <= k).length / total;
  const mrr = ranks.reduce((sum, rank) => sum + (rank === Infinity ? 0 : 1 / rank), 0) / total;
  const ndcg =
    ranks.reduce((sum, rank) => sum + (rank === Infinity || rank > limit ? 0 : 1 / Math.log2(rank + 1)), 0) /
    total;
  return {
    cases: ranks.length,
    recallAt1: share(1),
    recallAt5: share(5),
    recallAt10: share(10),
    mrr,
    ndcg,
    precisionAt5: precision.reduce((sum, value) => sum + value, 0) / (precision.length || 1),
  };
}

const results = {};

async function runSet(setName, cases) {
  let embeddings = null;
  if (embedder && cases.length) {
    const output = await embedder(
      cases.map((entry) => QUERY_PREFIX + entry.prompt),
      { pooling: 'mean', normalize: true },
    );
    embeddings = output.tolist();
  }

  for (const mode of MODES) {
    const ranks = [];
    const precision = [];
    const latencies = [];
    let duplicateCases = 0;
    let duplicateRows = 0;
    let conflictCases = 0;
    let conflictRows = 0;
    let keptRows = 0;

    for (let index = 0; index < cases.length; index += 1) {
      const testCase = cases[index];
      const options = { ...mode.options, limit };
      if (mode.id === 'semantic' || mode.id === 'fused') options.embedding = embeddings[index];
      const started = process.hrtime.bigint();
      const output = engine.retrieve(testCase.prompt, options);
      latencies.push(Number(process.hrtime.bigint() - started) / 1e6);

      const rank = firstRelevantRank(output.rows, testCase.gold);
      ranks.push(rank);
      const hits = output.rows
        .slice(0, 5)
        .filter((row) => matchesGold(row.source, testCase.gold)).length;
      precision.push(hits / 5);

      if (mode.id === 'fused' && output.rows.length > 1) {
        const evidence = selectEvidence(output.rows, {
          primary: output.rows[0],
          limit: 5,
          threshold: 0,
        });
        keptRows += evidence.kept.length;
        duplicateRows += evidence.duplicates.length;
        conflictRows += evidence.conflicts.length;
        if (evidence.duplicates.length) duplicateCases += 1;
        if (evidence.conflicts.length) conflictCases += 1;
      }
    }

    // A cached repeat of the first query measures the per-engine ranking cache
    // without pretending it is a cold query.
    let cachedMs = 0;
    if (cases.length) {
      const options = { ...mode.options, limit };
      if (mode.id === 'semantic' || mode.id === 'fused') options.embedding = embeddings[0];
      engine.retrieve(cases[0].prompt, options);
      const started = process.hrtime.bigint();
      const repeat = engine.retrieve(cases[0].prompt, options);
      cachedMs = Number(process.hrtime.bigint() - started) / 1e6;
      if (!repeat.cached) cachedMs = NaN;
    }

    results[`${setName}/${mode.id}`] = {
      set: setName,
      mode: mode.id,
      label: mode.label,
      ...summarize(ranks, precision),
      latency: {
        p50Ms: round(median(latencies), 1),
        p95Ms: round(percentile(latencies, 0.95), 1),
        cachedMs: Number.isFinite(cachedMs) ? round(cachedMs, 2) : null,
      },
      evidence: {
        duplicateCases,
        duplicateRows,
        conflictCases,
        conflictRows,
        keptRows,
      },
    };
  }
}

for (const [setName, build] of Object.entries(SETS)) {
  const cases = build();
  if (!cases.length) continue;
  await runSet(setName, cases);
}

const report = {
  generatedAt: new Date().toISOString(),
  pairs: weightSet.pairs,
  semantic,
  limit,
  sets: Object.fromEntries(Object.keys(SETS).map((setName) => [setName, casesCount(setName)])),
  results: Object.values(results),
};

function casesCount(setName) {
  return Object.values(results).find((row) => row.set === setName)?.cases || 0;
}

if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
}

const pct = (value) => `${(value * 100).toFixed(1)}%`;
if (jsonMode) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`\nKiln retrieval — ${report.pairs} pairs · top ${limit}`);
  const sets = [...new Set(report.results.map((row) => row.set))];
  for (const setName of sets) {
    console.log(`\n${setName}`);
    console.log(
      '  path              R@1     R@5     R@10    MRR     NDCG    P@5     p50ms   p95ms   cached',
    );
    for (const row of report.results.filter((entry) => entry.set === setName)) {
      console.log(
        `  ${row.label.padEnd(17)} ${pct(row.recallAt1).padEnd(7)} ${pct(row.recallAt5).padEnd(7)} ` +
          `${pct(row.recallAt10).padEnd(7)} ${row.mrr.toFixed(3)}   ${row.ndcg.toFixed(3)}   ` +
          `${pct(row.precisionAt5).padEnd(7)} ${String(row.latency.p50Ms).padEnd(7)} ` +
          `${String(row.latency.p95Ms).padEnd(7)} ${row.latency.cachedMs ?? 'n/a'}`,
      );
    }
  }
  const fused = report.results.filter((row) => row.mode === 'fused');
  if (fused.length) {
    const total = fused.reduce(
      (accumulator, row) => ({
        duplicateCases: accumulator.duplicateCases + row.evidence.duplicateCases,
        conflictCases: accumulator.conflictCases + row.evidence.conflictCases,
        keptRows: accumulator.keptRows + row.evidence.keptRows,
      }),
      { duplicateCases: 0, conflictCases: 0, keptRows: 0 },
    );
    console.log(
      `\nevidence selection (fused): ${total.keptRows} kept · ` +
        `${total.duplicateCases} case(s) with a filtered near-duplicate · ` +
        `${total.conflictCases} case(s) with a filtered contradiction`,
    );
  }
  if (outPath) console.log(`\nwrote ${path.relative(ROOT, outPath)}`);
}
