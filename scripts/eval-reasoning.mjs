#!/usr/bin/env node
/**
 * Deterministic reasoning evaluation. This suite is authored, not blind.
 * Scoring uses token-bounded phrase checks, exact numeric tokens and explicit
 * abstention/contradiction signals; it is stricter than substring scoring but
 * is still a regression signal, not a semantic truth verifier.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  reasoningSetDigest,
  scoreReasoningCase,
  summarizeReasoningResults,
  validateReasoningEvalSet,
} from '../agent/brain/reasoning-eval.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const flag = (name) => process.argv.includes(`--${name}`);
const suitePath = arg('set', 'eval/reasoning.json');
const source = fs.readFileSync(path.resolve(ROOT, suitePath), 'utf8');
const suite = validateReasoningEvalSet(JSON.parse(source));
const outArg = arg('out', '');
const outPath = outArg ? path.resolve(ROOT, outArg) : '';
const noReasoning = flag('no-reasoning');

const { toolReply } = await import(pathToFileURL(path.join(ROOT, 'worker/tools.js')).href);
const { reasoningReply } = await import(pathToFileURL(path.join(ROOT, 'worker/reasoning.js')).href);
const { createRuntimeEngine } = await import(pathToFileURL(path.join(ROOT, 'worker/runtime-engine.js')).href);
const weights = (await import(pathToFileURL(path.join(ROOT, 'model/weights.js')).href)).default;
const engine = createRuntimeEngine(weights);

function answerFor(prompt) {
  const tool = toolReply(prompt) || (noReasoning ? null : reasoningReply(prompt));
  if (tool) return { mode: 'computed', tool: tool.tool, answer: tool.answer };
  const reply = engine.createReply({ messages: [{ role: 'user', content: prompt }] });
  return { mode: reply.mode, answer: reply.mode === 'unknown' ? '' : (reply.chunks || []).join('') };
}

const results = [];
for (const testCase of suite.cases) {
  const reply = answerFor(testCase.prompt);
  const scored = scoreReasoningCase(testCase, reply);
  results.push({
    id: testCase.id,
    category: testCase.category,
    prompt: testCase.prompt,
    got: reply.answer,
    mode: reply.mode,
    tool: reply.tool || null,
    pass: scored.pass,
    reasons: scored.reasons,
    numericValues: scored.numericValues,
  });
}

const summary = summarizeReasoningResults(results);
const report = {
  schemaVersion: 2,
  benchmark: 'kiln-reasoning',
  generatedAt: new Date().toISOString(),
  suite: suitePath,
  suiteSha256: reasoningSetDigest(source),
  scorer: 'reasoning-eval-v1',
  runtime: { node: process.version, platform: process.platform, arch: process.arch },
  configuration: { reasoningEnabled: !noReasoning },
  ...summary,
  results,
};

if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const temporary = outPath + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporary, outPath);
}
if (flag('json')) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`\nKiln reasoning — ${summary.passed}/${summary.cases} (${(summary.passRate * 100).toFixed(1)}%)`);
  for (const [category, counts] of Object.entries(summary.categories)) {
    console.log(`  ${category.padEnd(16)} ${counts.passed}/${counts.total}`);
  }
  const failures = results.filter((item) => !item.pass);
  if (failures.length) {
    console.log('\nfailures:');
    for (const item of failures) {
      console.log(`  ${item.id} [${item.category}] ${item.reasons.join('; ')} — ${item.prompt}`);
      if (item.got) console.log(`    got: ${item.got.slice(0, 180)}`);
    }
  }
  if (outPath) console.log(`\nwrote ${path.relative(ROOT, outPath)}`);
}
if (summary.failed) process.exitCode = 1;
