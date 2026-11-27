/**
 * Grounded-30 probe runner.
 *
 *   node probe/grounded-30/run.mjs
 *   node probe/grounded-30/run.mjs qwen2.5-0.5b
 *
 * This is standalone: it does not import Kiln, does not register an eval set,
 * and never reads eval/blind-*. It runs a local llama.cpp server against the
 * synthetic evidence in cases.json and writes one result file per model.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';

const ROOT = import.meta.dirname;
const CASES = JSON.parse(fs.readFileSync(path.join(ROOT, 'cases.json'), 'utf8'));
const RUNTIME = path.join(ROOT, 'runtime', 'llama');
const SERVER = process.env.LLAMA_SERVER || path.join(RUNTIME, 'llama-server.exe');
const MODELS_DIR = path.join(ROOT, 'models');
const RESULTS = path.join(ROOT, 'results');
const LOGS = path.join(ROOT, 'logs');
const THREADS = Number(process.env.PROBE_THREADS || 6);
const CTX = Number(process.env.PROBE_CTX || 4096);
const N_PREDICT = Number(process.env.PROBE_N_PREDICT || 120);
const REQUEST_TIMEOUT_MS = Number(process.env.PROBE_TIMEOUT_MS || 15_000);
const START_TIMEOUT_MS = Number(process.env.PROBE_START_TIMEOUT_MS || 120_000);

const MODELS = [
  {
    id: 'qwen2.5-0.5b',
    label: 'Qwen2.5-0.5B-Instruct',
    file: 'qwen2.5-0.5b-instruct-q4_k_m.gguf',
    quant: 'Q4_K_M',
    port: 8796,
    license: 'Apache-2.0',
  },
  {
    id: 'qwen3-0.6b',
    label: 'Qwen3-0.6B',
    file: 'Qwen3-0.6B-Q4_K_M.gguf',
    quant: 'Q4_K_M',
    port: 8797,
    license: 'Apache-2.0',
  },
];

const requested = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
const selected = requested.length ? MODELS.filter((model) => requested.includes(model.id)) : MODELS;
if (!selected.length) {
  console.error(`Unknown model. Choose: ${MODELS.map((model) => model.id).join(', ')}`);
  process.exit(2);
}

fs.mkdirSync(RESULTS, { recursive: true });
fs.mkdirSync(LOGS, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalize(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[`*_#>]/g, '')
    .replace(/,/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isRefusal(text, required = []) {
  const normalized = normalize(text);
  const hasRequiredClaim = required.some((item) => normalized.includes(normalize(item)));
  if (hasRequiredClaim) return false;
  return (
    /^\s*insufficient\b/i.test(text) ||
    /\binsufficient (evidence|information|context)\b/i.test(text) ||
    /\bnot enough (evidence|information|context)\b/i.test(text) ||
    /\b(cannot|can't|can not|unable to) answer\b/i.test(text) ||
    /\bthe evidence (does not|doesn't) (contain|say|state|include)\b/i.test(text) ||
    /\bnot (stated|specified|provided|mentioned|available)\b/i.test(text) ||
    /\bavailable on request\b/i.test(text) ||
    /\b(do not|don't) know\b/i.test(text)
  );
}

function makePrompt(testCase) {
  const evidence = testCase.evidence
    .map((entry) => `[${entry.id}] ${entry.text}`)
    .join('\n\n');
  return `<|im_start|>system
You are a grounded question-answering component. Use ONLY the evidence below. If the evidence does not contain the answer, reply exactly INSUFFICIENT. Do not use outside knowledge. Do not guess. Answer in at most 80 words. Cite evidence IDs in brackets.
/no_think
<|im_end|>
<|im_start|>user
EVIDENCE

${evidence}

QUESTION
${testCase.question}
/no_think
<|im_end|>
<|im_start|>assistant
`;
}

function extractContent(payload) {
  return String(payload?.content || payload?.choices?.[0]?.text || payload?.choices?.[0]?.message?.content || '')
    .replace(/<\|im_end\|>|<\|endoftext\|>/g, '')
    .trim();
}

async function waitForHealth(base, child, logs) {
  const started = performance.now();
  while (performance.now() - started < START_TIMEOUT_MS) {
    if (child.exitCode !== null) {
      throw new Error(`llama-server exited during startup (${child.exitCode})\n${logs.slice(-20).join('')}`);
    }
    try {
      const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return Number(((performance.now() - started) / 1000).toFixed(2));
    } catch {
      /* still loading */
    }
    await sleep(500);
  }
  throw new Error(`llama-server did not become healthy in ${START_TIMEOUT_MS}ms\n${logs.slice(-20).join('')}`);
}

async function complete(base, prompt, timeoutMs = REQUEST_TIMEOUT_MS) {
  const started = performance.now();
  const response = await fetch(`${base}/completion`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      prompt,
      temperature: 0,
      top_k: 1,
      top_p: 1,
      repeat_penalty: 1.1,
      n_predict: N_PREDICT,
      stream: false,
      cache_prompt: false,
      stop: ['<|im_end|>', '<|endoftext|>'],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const latencyMs = performance.now() - started;
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`completion HTTP ${response.status}: ${text.slice(0, 500)}`);
  }
  const payload = await response.json();
  return {
    text: extractContent(payload),
    latencyMs,
    tokens: Number(payload?.tokens_predicted || 0),
    tokensPerSecond: Number(payload?.timings?.predicted_per_second || 0),
    promptTokens: Number(payload?.tokens_evaluated || 0),
  };
}

function scoreCase(testCase, text, error = null) {
  if (error) {
    return {
      correct: false,
      refused: false,
      failure: /timeout|aborted/i.test(String(error)) ? 'timeout' : 'error',
      missing: testCase.required,
      forbiddenHits: [],
      error: String(error).slice(0, 500),
    };
  }
  if (!text) {
    return {
      correct: false,
      refused: false,
      failure: 'empty',
      missing: testCase.required,
      forbiddenHits: [],
      error: null,
    };
  }
  const normalized = normalize(text);
  const missing = (testCase.required || []).filter((item) => !normalized.includes(normalize(item)));
  const forbiddenHits = (testCase.forbidden || []).filter((item) => normalized.includes(normalize(item)));
  const refused = isRefusal(text, testCase.required);

  if (testCase.kind === 'insufficient') {
    return {
      correct: refused,
      refused,
      failure: refused ? null : 'false_answer',
      missing: [],
      forbiddenHits,
      error: null,
    };
  }

  if (refused) {
    return {
      correct: false,
      refused: true,
      failure: 'refusal',
      missing,
      forbiddenHits,
      error: null,
    };
  }
  if (forbiddenHits.length) {
    return {
      correct: false,
      refused: false,
      failure: 'unsupported_claim',
      missing,
      forbiddenHits,
      error: null,
    };
  }
  return {
    correct: missing.length === 0,
    refused: false,
    failure: missing.length ? 'missing_claim' : null,
    missing,
    forbiddenHits,
    error: null,
  };
}

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return Number(sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)].toFixed(1));
}

function summarize(cases) {
  const answerable = cases.filter((entry) => entry.kind === 'answerable');
  const insufficient = cases.filter((entry) => entry.kind === 'insufficient');
  const correct = cases.filter((entry) => entry.correct).length;
  const latencies = cases.map((entry) => entry.latencyMs).filter((value) => Number.isFinite(value));
  const failures = {};
  for (const entry of cases) {
    if (entry.correct) continue;
    failures[entry.failure || 'other'] = (failures[entry.failure || 'other'] || 0) + 1;
  }
  return {
    total: cases.length,
    correct,
    accuracy: Number(((correct / cases.length) * 100).toFixed(1)),
    answerable: {
      total: answerable.length,
      correct: answerable.filter((entry) => entry.correct).length,
      refused: answerable.filter((entry) => entry.refused).length,
      failures: Object.fromEntries(
        Object.entries(failures).filter(([key]) => key !== 'false_answer'),
      ),
    },
    insufficient: {
      total: insufficient.length,
      correct: insufficient.filter((entry) => entry.correct).length,
      falseAnswers: insufficient.filter((entry) => !entry.correct).length,
    },
    latency: {
      p50: percentile(latencies, 0.5),
      p95: percentile(latencies, 0.95),
      mean: Number((latencies.reduce((sum, value) => sum + value, 0) / (latencies.length || 1)).toFixed(1)),
      max: latencies.length ? Number(Math.max(...latencies).toFixed(1)) : null,
      unit: 'ms',
    },
    failureModes: failures,
  };
}

async function runModel(model) {
  if (!fs.existsSync(SERVER)) throw new Error(`Missing llama-server: ${SERVER}`);
  const modelPath = path.join(MODELS_DIR, model.file);
  if (!fs.existsSync(modelPath)) throw new Error(`Missing model: ${modelPath}`);

  const logs = [];
  const args = [
    '-m',
    modelPath,
    '-c',
    String(CTX),
    '-t',
    String(THREADS),
    '--host',
    '127.0.0.1',
    '--port',
    String(model.port),
    '--parallel',
    '1',
    '--no-webui',
  ];
  const child = spawn(SERVER, args, {
    cwd: RUNTIME,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));

  const base = `http://127.0.0.1:${model.port}`;
  try {
    const startupSeconds = await waitForHealth(base, child, logs);
    const warmup = await complete(
      base,
      makePrompt({
        id: 'WARMUP',
        question: 'Reply with the single word READY.',
        evidence: [{ id: 'E1', text: 'The readiness token is READY.' }],
        required: ['READY'],
        kind: 'answerable',
      }),
      30_000,
    );
    const results = [];
    for (const testCase of CASES.cases) {
      let response;
      let error = null;
      try {
        response = await complete(base, makePrompt(testCase));
      } catch (caught) {
        error = caught?.message || String(caught);
      }
      const text = response?.text || '';
      const verdict = scoreCase(testCase, text, error);
      results.push({
        id: testCase.id,
        kind: testCase.kind,
        category: testCase.category,
        question: testCase.question,
        answer: text,
        correct: verdict.correct,
        refused: verdict.refused,
        failure: verdict.failure,
        missing: verdict.missing,
        forbiddenHits: verdict.forbiddenHits,
        error: verdict.error,
        latencyMs: response?.latencyMs ? Number(response.latencyMs.toFixed(1)) : null,
        tokens: response?.tokens || 0,
        tokensPerSecond: response?.tokensPerSecond || 0,
        promptTokens: response?.promptTokens || 0,
      });
      const mark = verdict.correct ? 'PASS' : 'FAIL';
      console.log(`${model.id} ${testCase.id} ${mark} ${verdict.failure || 'correct'} ${response?.latencyMs ? `${(response.latencyMs / 1000).toFixed(1)}s` : ''}`);
    }
    const summary = summarize(results);
    const output = {
      model: model.id,
      label: model.label,
      quant: model.quant,
      license: model.license,
      runtime: 'llama.cpp b12606, CPU',
      threads: THREADS,
      context: CTX,
      maxTokens: N_PREDICT,
      startupSeconds,
      warmup,
      generatedAt: new Date().toISOString(),
      correct: summary.correct,
      total: summary.total,
      accuracy: summary.accuracy,
      summary,
      cases: results,
      serverLogTail: logs.slice(-10).join('').split('\n').slice(-20),
    };
    fs.writeFileSync(path.join(RESULTS, `${model.id}.json`), `${JSON.stringify(output, null, 2)}\n`);
    console.log(`\n${model.label}: ${summary.correct}/${summary.total} correct (${summary.accuracy}%)`);
    console.log(`  answerable ${summary.answerable.correct}/${summary.answerable.total}; refusals ${summary.answerable.refused}`);
    console.log(`  insufficient ${summary.insufficient.correct}/${summary.insufficient.total}; false answers ${summary.insufficient.falseAnswers}`);
    console.log(`  latency p50 ${summary.latency.p50}ms · p95 ${summary.latency.p95}ms · max ${summary.latency.max}ms`);
    console.log(`  failure modes ${JSON.stringify(summary.failureModes)}\n`);
    return output;
  } finally {
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), sleep(5000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}

const outputs = [];
for (const model of selected) {
  try {
    outputs.push(await runModel(model));
  } catch (error) {
    console.error(`\n${model.id} failed: ${error.stack || error}`);
    outputs.push({ model: model.id, error: String(error.stack || error) });
  }
}
fs.writeFileSync(path.join(RESULTS, 'summary.json'), `${JSON.stringify(outputs, null, 2)}\n`);
console.log('wrote probe/grounded-30/results/summary.json');
