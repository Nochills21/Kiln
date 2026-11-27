#!/usr/bin/env node
/**
 * Measures the Worker's cold-start and warm query latency, then checks the
 * explicit budgets in BUDGETS below.
 *
 *   node scripts/perf-budget.mjs                 # measure, print a table
 *   node scripts/perf-budget.mjs --check         # exit 1 when over budget
 *   node scripts/perf-budget.mjs --json          # machine-readable result
 *   node scripts/perf-budget.mjs --no-semantic   # lexical path only
 *
 * Cold start is module evaluation in a fresh Node process, followed by the
 * first request's lexical model load (parse weights, build the lexical engine,
 * templates and apps). The semantic vector index is deferred until after the
 * first answer, so its parse and decode are reported separately. Node is a
 * local proxy for workerd, not a Cloudflare measurement; the script reports
 * the phase breakdown so the largest first-answer contributor stays visible.
 *
 * Query latency is end-to-end for POST /api/chat through the Worker's own
 * fetch handler, including the intentional 6 ms typewriter pacing. The
 * compute time (handler response) and time-to-first-byte are reported
 * separately so pacing is never mistaken for retrieval cost.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const jsonMode = process.argv.includes('--json');
const checkMode = process.argv.includes('--check');
const semantic = !process.argv.includes('--no-semantic');
const coldRuns = Number(arg('cold-runs', '5'));
const samples = Number(arg('samples', '240'));
const outPath = arg('out', '') ? path.resolve(ROOT, arg('out')) : '';

/** Budgets for the current 20,120-pair snapshot. Cold start is measured to the
 * first answer, because the model assets are lazy-loaded after module
 * evaluation; the semantic vectors are deferred past that answer. It uses
 * Cloudflare's 1-second startup ceiling as the target. Query budgets are
 * end-to-end (typewriter pacing included) and server compute separately. */
const BUDGETS = {
  coldStartToFirstAnswerMs: 1000,
  queryP95TotalMs: 1500,
  queryP95ComputeMs: 400,
};

const CHILD = String.raw`
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.env.PERF_ROOT;
const phase = process.env.PERF_PHASE;
const file = (relative) => pathToFileURL(path.join(root, relative)).href;
const started = performance.now();
const detail = {};

if (phase === 'weights') {
  await import(file('model/weights.js'));
} else if (phase === 'vectors') {
  await import(file('model/memory-vectors.js'));
} else if (phase === 'decode') {
  const payload = (await import(file('model/memory-vectors.js'))).default;
  const { decodeMemoryVectors } = await import(file('worker/embedding.js'));
  const decoded = decodeMemoryVectors(payload);
  detail.vectors = decoded?.rows ?? 0;
} else if (phase === 'lexical-engine') {
  const weights = (await import(file('model/weights.js'))).default;
  const { createEngine } = await import(file('worker/engine-core.js'));
  const engine = createEngine(weights);
  detail.pairs = engine.modelInfo().pairs;
} else if (phase === 'templates') {
  const payload = (await import(file('model/templates.js'))).default;
  const { createTemplates } = await import(file('worker/templates.js'));
  const pages = createTemplates(payload);
  detail.templates = pages?.size ?? 0;
} else if (phase === 'worker') {
  await import(file('worker/index.js'));
} else {
  throw new Error('unknown phase ' + phase);
}

console.log(JSON.stringify({ phase, ms: performance.now() - started, detail }));
`;

function runPhase(phase) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, PERF_ROOT: ROOT, PERF_PHASE: phase },
    timeout: 120_000,
  });
  if (child.status !== 0) {
    throw new Error(`cold-start phase ${phase} failed: ${child.stderr || child.stdout}`);
  }
  const line = child.stdout.trim().split(/\r?\n/).filter(Boolean).pop();
  return JSON.parse(line);
}

const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const percentile = (values, fraction) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)];
};
const round = (value) => Number(value.toFixed(1));

// Cold start: five fresh processes, median. Fine-grained phases run once;
// their sum explains the first-answer path. Semantic vector phases are timed
// separately because the first answer no longer waits for them.
const workers = [];
const phases = {};
for (let run = 0; run < coldRuns; run += 1) workers.push(runPhase('worker').ms);
for (const phase of ['weights', 'lexical-engine', 'templates', 'vectors', 'decode']) {
  phases[phase] = runPhase(phase).ms;
}
const coldStart = {
  runs: workers.map(round),
  medianMs: round(median(workers)),
  p95Ms: round(percentile(workers, 0.95)),
};

// These phases are the first request's model load: only weights and the
// lexical index are built before it answers. The semantic vectors are decoded
// afterward, so they are not counted as first-answer contributors.
const phaseMs = {
  'weights.js parse': phases.weights,
  'lexical engine build': phases['lexical-engine'] - phases.weights,
  'templates import + build': phases.templates,
};
const deferredSemanticMs = round(phases.decode);
const phaseTotal = Object.values(phaseMs).reduce((total, ms) => total + ms, 0);
const contributors = Object.entries(phaseMs)
  .map(([name, ms]) => ({ name, ms: round(ms), sharePct: round((ms / phaseTotal) * 100) }))
  .sort((left, right) => right.ms - left.ms);

// Warm query latency through worker.fetch. Unique local IPs keep the 80/day
// rate limiter out of the measurement; it does not gate real users this way.
const worker = (await import(pathToFileURL(path.join(ROOT, 'worker/index.js')).href)).default;
const set = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/blind-240.json'), 'utf8'));
const cases = set.cases.slice(0, Math.min(samples, set.cases.length));

// The Worker lazy-loads these from env.ASSETS; feed it the same generated
// payloads the deployment serves.
const assetsDir = path.resolve(ROOT, arg('assets', 'public/model'));
const modelAssets = new Map(
  ['weights.json', 'memory-vectors.json'].map((name) => {
    const file = path.join(assetsDir, name);
    if (!fs.existsSync(file)) {
      throw new Error(`missing ${path.relative(ROOT, file)}; run npm run model:assets`);
    }
    return [`/model/${name}`, fs.readFileSync(file, 'utf8')];
  }),
);
const ENV = {
  ASSETS: {
    async fetch(request) {
      const body = modelAssets.get(new URL(request.url).pathname);
      return body === undefined
        ? new Response('not found', { status: 404 })
        : new Response(body, { headers: { 'content-type': 'application/json' } });
    },
  },
};

let embeddings = null;
if (semantic) {
  const { pipeline } = await import('@huggingface/transformers');
  const embedder = await pipeline(
    'feature-extraction',
    process.env.KILN_EMBED_MODEL || 'Xenova/bge-small-en-v1.5',
    { dtype: 'q8' },
  );
  const output = await embedder(
    cases.map((entry) => `Represent this sentence for searching relevant passages: ${entry.prompt}`),
    { pooling: 'mean', normalize: true },
  );
  embeddings = output.tolist();
}

const request = (entry, index, embedding) =>
  new Request('http://127.0.0.1:8787/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': `10.${Math.floor(index / 70)}.${index % 70}.1`,
    },
    body: JSON.stringify({
      messages: [{ role: 'user', content: entry.prompt }],
      ...(embedding ? { embedding } : {}),
    }),
  });

async function ask(entry, index, embedding = null) {
  const started = performance.now();
  const response = await worker.fetch(request(entry, index, embedding), ENV);
  const computed = performance.now() - started;
  if (response.status !== 200) throw new Error(`chat ${entry.id} returned ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let firstByte = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!firstByte) firstByte = performance.now() - started;
    text += decoder.decode(value, { stream: true });
  }
  const total = performance.now() - started;
  if (!text.includes('"done":true')) throw new Error(`chat ${entry.id} did not finish`);
  return { computed, firstByte, total };
}

// The first request after module evaluation is the real cold path: it fetches
// and decodes the model assets before the engine can answer.
const coldFirst = await ask(cases[0], 0, embeddings?.[0] || null);
coldStart.toFirstAnswerMs = round(coldStart.medianMs + coldFirst.total);
coldStart.firstQuery = {
  computeMs: round(coldFirst.computed),
  totalMs: round(coldFirst.total),
};

for (let warm = 0; warm < 5; warm += 1) {
  await ask(cases[warm % cases.length], warm, embeddings?.[warm % cases.length] || null);
}
const latencies = [];
for (let index = 0; index < cases.length; index += 1) {
  latencies.push(await ask(cases[index], index + 10, embeddings?.[index] || null));
}
const metric = (key) => {
  const values = latencies.map((entry) => entry[key]);
  return {
    p50Ms: round(percentile(values, 0.5)),
    p95Ms: round(percentile(values, 0.95)),
    maxMs: round(Math.max(...values)),
  };
};
const latency = {
  samples: latencies.length,
  compute: metric('computed'),
  firstByte: metric('firstByte'),
  total: metric('total'),
};

const modelInfoLine = (await import(pathToFileURL(path.join(ROOT, 'worker/engine.js')).href))
  .modelInfo();
const report = {
  measuredAt: new Date().toISOString(),
  snapshot: {
    pairs: modelInfoLine.pairs,
    weights: 'model/weights.js',
    vectors: 'model/memory-vectors.js',
    vectorsCount: (await import(pathToFileURL(path.join(ROOT, 'model/memory-vectors.js')).href))
      .default.count,
  },
  coldStart,
  moduleEvaluationMs: round(coldStart.medianMs),
  modelLoadContributors: contributors,
  deferredSemanticMs,
  latency,
  budgets: BUDGETS,
};

const failures = [];
if (coldStart.toFirstAnswerMs > BUDGETS.coldStartToFirstAnswerMs) {
  failures.push(
    `cold start to first answer ${coldStart.toFirstAnswerMs}ms > ${BUDGETS.coldStartToFirstAnswerMs}ms`,
  );
}
if (latency.total.p95Ms > BUDGETS.queryP95TotalMs) {
  failures.push(`query p95 ${latency.total.p95Ms}ms > ${BUDGETS.queryP95TotalMs}ms`);
}
if (latency.compute.p95Ms > BUDGETS.queryP95ComputeMs) {
  failures.push(`compute p95 ${latency.compute.p95Ms}ms > ${BUDGETS.queryP95ComputeMs}ms`);
}
report.failures = failures;
report.ok = failures.length === 0;

if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
  if (!jsonMode) console.log(`\nwrote ${path.relative(ROOT, outPath)}`);
}

if (jsonMode) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`\nKiln Worker performance — ${report.snapshot.pairs} pairs, ${latencies.length} queries`);
  console.log(`cold start module (fresh process, ${coldRuns} runs): median ${coldStart.medianMs}ms · p95 ${coldStart.p95Ms}ms`);
  console.log(`cold start to first answer: ${coldStart.toFirstAnswerMs}ms (first query ${coldStart.firstQuery.totalMs}ms)`);
  console.log('model-load contributors (first request):');
  for (const entry of contributors) {
    console.log(`  ${String(entry.ms).padStart(8)}ms  ${String(entry.sharePct).padStart(5)}%  ${entry.name}`);
  }
  console.log(`deferred semantic load (after first answer): ${deferredSemanticMs}ms`);
  console.log(`query total:   p50 ${latency.total.p50Ms}ms · p95 ${latency.total.p95Ms}ms · max ${latency.total.maxMs}ms`);
  console.log(`query compute: p50 ${latency.compute.p50Ms}ms · p95 ${latency.compute.p95Ms}ms · max ${latency.compute.maxMs}ms`);
  console.log(`first byte:    p50 ${latency.firstByte.p50Ms}ms · p95 ${latency.firstByte.p95Ms}ms · max ${latency.firstByte.maxMs}ms`);
  console.log('budgets:');
  console.log(`  cold start to first answer <= ${BUDGETS.coldStartToFirstAnswerMs}ms`);
  console.log(`  query p95 total   <= ${BUDGETS.queryP95TotalMs}ms`);
  console.log(`  query p95 compute <= ${BUDGETS.queryP95ComputeMs}ms`);
  console.log(report.ok ? '\nbudget check: PASS' : `\nbudget check: FAIL\n  ${failures.join('\n  ')}`);
}

if (checkMode && !report.ok) process.exit(1);
