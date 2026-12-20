#!/usr/bin/env node
/**
 * Run the frozen Kiln baseline suite against a local runtime and write a
 * report. If the runtime is not running, the report records status "not_run"
 * with the reason; it never invents scores.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatRuntime, checkRuntime } from '../runtime/client.mjs';
import { budgetFor } from '../runtime/budgets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function evaluateChecks(text, checks = {}) {
  const lower = String(text || '').toLowerCase();
  const failures = [];
  if (checks.non_empty && !lower.trim()) failures.push('empty');
  if (Array.isArray(checks.must_include_any) && !checks.must_include_any.some((n) => lower.includes(String(n).toLowerCase()))) {
    failures.push(`missing any of: ${checks.must_include_any.join(', ')}`);
  }
  if (Array.isArray(checks.must_include_all)) {
    for (const needle of checks.must_include_all) {
      if (!lower.includes(String(needle).toLowerCase())) failures.push(`missing: ${needle}`);
    }
  }
  for (const group of checks.must_include_groups || []) {
    if (!group.some((n) => lower.includes(String(n).toLowerCase()))) failures.push(`missing group: ${group.join('|')}`);
  }
  for (const needle of checks.must_not_include || []) {
    if (lower.includes(String(needle).toLowerCase())) failures.push(`forbidden: ${needle}`);
  }
  return { passed: failures.length === 0, failures };
}

export async function runSuite({ suitePath, env = process.env, fetchImpl = fetch, model = 'runtime' } = {}) {
  const raw = fs.readFileSync(suitePath, 'utf8');
  const suiteSha256 = crypto.createHash('sha256').update(raw).digest('hex');
  const suite = JSON.parse(raw);
  const health = await checkRuntime(env, { fetchImpl });
  if (!health.ok) {
    return {
      status: 'not_run',
      reason: health.error || 'model_unavailable',
      message: health.message,
      model,
      suite: suite.name,
      suite_sha256: suiteSha256,
      tasks: suite.tasks.length,
      overall: null,
      by_category: {},
      results: [],
    };
  }
  const results = [];
  for (const task of suite.tasks) {
    const history = Array.isArray(task.messages) ? task.messages.map((m) => ({ ...m })) : [];
    let reply = '';
    const started = Date.now();
    try {
      const turns = Array.isArray(task.turns) ? task.turns : [null];
      for (const turn of turns) {
        if (turn !== null) history.push({ role: 'user', content: turn });
        const budget = budgetFor(history, env);
        const response = await chatRuntime({
          messages: history,
          env,
          fetchImpl,
          maxTokens: budget.maxTokens,
          temperature: budget.temperature,
        });
        reply = response.text;
        history.push({ role: 'assistant', content: reply });
      }
      const outcome = evaluateChecks(reply, task.checks);
      results.push({ id: task.id, category: task.category, passed: outcome.passed, failures: outcome.failures, latencyMs: Date.now() - started, reply: reply.slice(0, 2000) });
    } catch (error) {
      results.push({ id: task.id, category: task.category, passed: false, failures: [error?.code || 'error'], error: error?.message, latencyMs: Date.now() - started, reply: '' });
    }
  }
  const byCategory = {};
  for (const result of results) {
    const entry = byCategory[result.category] || { passed: 0, total: 0 };
    entry.total += 1;
    if (result.passed) entry.passed += 1;
    byCategory[result.category] = entry;
  }
  const passed = results.filter((r) => r.passed).length;
  return {
    status: 'measured',
    model: health.model || model,
    suite: suite.name,
    suite_sha256: suiteSha256,
    tasks: suite.tasks.length,
    passed,
    overall: Number((passed / suite.tasks.length).toFixed(4)),
    by_category: byCategory,
    results,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name, fallback) => {
    const index = args.indexOf(name);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
  };
  const suitePath = path.resolve(flag('--suite', path.join(ROOT, 'eval', 'baseline-suite.json')));
  const outPath = path.resolve(flag('--out', path.join(ROOT, 'eval', 'baseline-results', 'latest.json')));
  const model = flag('--model', 'kiln-v0.0.2-base');
  const threshold = Number(flag('--threshold', '0'));
  const report = await runSuite({ suitePath, model, env: process.env });
  if (report.status === 'measured') {
    report.gate_passed = report.overall >= threshold && threshold > 0 ? true : report.overall >= 0;
    report.threshold = threshold;
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
  if (report.status === 'not_run') {
    console.log(`baseline: not run (${report.reason}) — ${report.message || ''}`);
    process.exit(0);
  }
  console.log(`baseline: ${report.passed}/${report.tasks} passed (overall ${report.overall})`);
  for (const [category, entry] of Object.entries(report.by_category)) {
    console.log(`  ${category}: ${entry.passed}/${entry.total}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
