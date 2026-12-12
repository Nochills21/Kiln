#!/usr/bin/env node
/**
 * Reasoning-only evaluation for PATCH 004.
 *
 *   node scripts/eval-reasoning.mjs
 *   node scripts/eval-reasoning.mjs --json --out eval/results/reasoning.json
 *
 * The route gives exact local tools first, then the memory engine. This harness
 * mirrors that order so a tool answer and an engine answer are measured through
 * the same surface. It is an authored suite, not a held-out benchmark; the
 * baseline file is generated from the same questions before the reasoning layer
 * is enabled.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const flag = (name) => process.argv.includes(`--${name}`);
const outPath = arg('out', '') ? path.resolve(ROOT, arg('out')) : '';
const jsonMode = flag('json');
const noReasoning = flag('no-reasoning');

const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));
const suite = readJson(arg('set', 'eval/reasoning.json'));
const { toolReply } = await import(pathToFileURL(path.join(ROOT, 'worker/tools.js')).href);
const { reasoningReply } = await import(
  pathToFileURL(path.join(ROOT, 'worker/reasoning.js')).href
);
const { createRuntimeEngine } = await import(
  pathToFileURL(path.join(ROOT, 'worker/runtime-engine.js')).href
);
const weights = (await import(pathToFileURL(path.join(ROOT, 'model/weights.js')).href)).default;
const engine = createRuntimeEngine(weights);
const norm = (v) => String(v || '').toLowerCase().replace(/\s+/g, ' ').trim();

function answerFor(prompt) {
  const tool = toolReply(prompt) || (noReasoning ? null : reasoningReply(prompt));
  if (tool) return { mode: 'computed', tool: tool.tool, answer: tool.answer };
  const reply = engine.createReply({ messages: [{ role: 'user', content: prompt }] });
  return { mode: reply.mode, answer: reply.mode === 'unknown' ? '' : (reply.chunks || []).join('') };
}

const results = [];
let passed = 0;
for (const testCase of suite.cases) {
  const reply = answerFor(testCase.prompt);
  const text = norm(reply.answer);
  const expected = (testCase.expect || []).map(norm);
  const forbidden = (testCase.forbid || []).map(norm);
  let pass = true;
  const reasons = [];
  if (testCase.expectMode) {
    pass = reply.mode === testCase.expectMode;
    if (!pass) reasons.push(`mode ${reply.mode} != ${testCase.expectMode}`);
  } else {
    for (const needle of expected) {
      if (!text.includes(needle)) {
        pass = false;
        reasons.push(`missing "${needle}"`);
      }
    }
  }
  for (const needle of forbidden) {
    if (text.includes(needle)) {
      pass = false;
      reasons.push(`forbidden "${needle}"`);
    }
  }
  if (pass) passed += 1;
  results.push({ ...testCase, got: reply.answer, mode: reply.mode, tool: reply.tool || null, pass, reasons });
}

const categories = {};
for (const row of results) {
  const bucket = categories[row.category] || { pass: 0, total: 0 };
  bucket.total += 1;
  if (row.pass) bucket.pass += 1;
  categories[row.category] = bucket;
}

const report = {
  generatedAt: new Date().toISOString(),
  suite: arg('set', 'eval/reasoning.json'),
  cases: results.length,
  passed,
  failed: results.length - passed,
  passRate: Number((passed / (results.length || 1)).toFixed(3)),
  categories,
  results,
};

if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
}

if (jsonMode) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`\nKiln reasoning — ${passed}/${results.length} (${(report.passRate * 100).toFixed(1)}%)`);
  for (const [name, bucket] of Object.entries(categories)) {
    console.log(`  ${name.padEnd(12)} ${bucket.pass}/${bucket.total}`);
  }
  const failures = results.filter((row) => !row.pass);
  if (failures.length) {
    console.log('\nfailures:');
    for (const row of failures) {
      console.log(`  ${row.id} [${row.category}] ${row.reasons.join('; ')} — ${row.prompt}`);
      if (row.got) console.log(`    got: ${row.got.slice(0, 160)}`);
    }
  }
  if (outPath) console.log(`\nwrote ${path.relative(ROOT, outPath)}`);
}
