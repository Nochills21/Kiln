#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { evaluateReasoningCases, sha256, validateReasoningSuite } from '../agent/brain/reasoning-evaluation.mjs';

const root = path.resolve(import.meta.dirname, '..');
const suitePath = path.resolve(root, process.argv.find((arg) => arg.startsWith('--set='))?.slice(6) || 'eval/reasoning-holdout.json');
const outputArg = process.argv.find((arg) => arg.startsWith('--out='));
const outputPath = outputArg ? path.resolve(root, outputArg.slice(6)) : null;
const suiteBytes = fs.readFileSync(suitePath);
const suite = JSON.parse(suiteBytes.toString('utf8'));
validateReasoningSuite(suite);
const { reasoningReply } = await import(pathToFileURL(path.join(root, 'worker/reasoning.js')).href);
const report = evaluateReasoningCases(suite.cases, reasoningReply);
const runtimeFiles = ['worker/reasoning.js', 'agent/brain/reasoning-evaluation.mjs'];
const runtime = Object.fromEntries(runtimeFiles.map((file) => [file, sha256(fs.readFileSync(path.join(root, file)))]));
const result = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  node: process.version,
  suite: path.relative(root, suitePath),
  suiteSha256: sha256(suiteBytes),
  runtime,
  runtimeSha256: sha256(JSON.stringify(runtime)),
  ...report,
};
if (outputPath) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const temporary = `${outputPath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' });
    fs.renameSync(temporary, outputPath);
  } finally {
    if (fs.existsSync(temporary)) fs.rmSync(temporary, { force: true });
  }
}
console.log(`Kiln reasoning holdout: ${result.passed}/${result.total} (${(result.passRate * 100).toFixed(1)}%)`);
for (const [category, counts] of Object.entries(result.categories)) console.log(`  ${category.padEnd(12)} ${counts.passed}/${counts.total}`);
if (result.failed) {
  for (const row of result.results.filter((entry) => !entry.pass)) console.error(`  FAIL ${row.id}: ${row.reason}`);
  process.exitCode = 1;
}
if (outputPath) console.log(`wrote ${path.relative(root, outputPath)}`);
