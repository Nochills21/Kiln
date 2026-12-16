#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  parseModelList,
  runLocalAgentBenchmark,
} from '../agent/benchmark/local-agent.mjs';

function parseArgs(argv) {
  const options = {};
  const flags = new Set(['--keep-workspaces', '--help', '-h']);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (flags.has(token)) {
      options[token] = true;
      continue;
    }
    if (!token.startsWith('--')) throw new Error(`unexpected argument: ${token}`);
    const equal = token.indexOf('=');
    const key = equal > 0 ? token.slice(0, equal) : token;
    const value = equal > 0 ? token.slice(equal + 1) : argv[++index];
    if (typeof value !== 'string' || !value || value.startsWith('--')) {
      throw new Error(`missing value for ${key}`);
    }
    if (!['--models', '--tasks', '--out', '--base-url', '--repeat', '--timeout-ms'].includes(key)) {
      throw new Error(`unknown option: ${key}`);
    }
    options[key] = value;
  }
  return options;
}

function usage() {
  console.log(`Kiln local-agent benchmark

Usage:
  npm run benchmark:local-agent -- [options]

Options:
  --models <id,id>       Compare one or more installed local model ids
  --tasks <file>         JSON benchmark suite (default: eval/local-agent-benchmarks.json)
  --base-url <url>       Loopback OpenAI-compatible server URL
  --repeat <n>           Repeat every model/task pair 1-5 times (default: 1)
  --timeout-ms <n>       Per-model-request timeout (default: 120000)
  --out <file>           JSON report path (default: .kiln/benchmarks/local-agent-latest.json)
  --keep-workspaces      Keep the isolated task workspaces for inspection
  --help                 Show this help

Environment:
  KILN_LOCAL_MODEL       Default model id when --models is omitted
  KILN_LOCAL_FAST_MODEL  Also benchmarked when --models is omitted
  KILN_LOCAL_STRONG_MODEL Also benchmarked when --models is omitted
  KILN_LOCAL_MODEL_BASE_URL  Defaults to http://127.0.0.1:11434/v1
  KILN_LOCAL_API_KEY     Optional key for a local server that requires it

Example:
  npm run benchmark:local-agent -- --models qwen2.5-coder:7b,qwen2.5-coder:14b
`);
}

function integerOption(value, fallback, name) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number)) throw new Error(`${name} must be an integer`);
  return number;
}

function printTable(summary) {
  const headers = ['Model', 'Success', 'Median', 'P90', 'Avg calls'];
  const rows = summary.map((entry) => [
    entry.model,
    `${entry.successes}/${entry.tasks} (${Math.round(entry.successRate * 100)}%)`,
    entry.medianDurationMs === null ? 'n/a' : `${(entry.medianDurationMs / 1000).toFixed(1)}s`,
    entry.p90DurationMs === null ? 'n/a' : `${(entry.p90DurationMs / 1000).toFixed(1)}s`,
    String(entry.averageModelCalls),
  ]);
  const widths = headers.map((header, column) =>
    Math.max(header.length, ...rows.map((row) => row[column].length)));
  const render = (row) => row.map((cell, column) => cell.padEnd(widths[column])).join('  ');
  console.log(render(headers));
  console.log(widths.map((width) => '-'.repeat(width)).join('  '));
  for (const row of rows) console.log(render(row));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options['--help'] || options['-h']) {
    usage();
    return;
  }
  let models = options['--models'];
  if (!models) {
    const configured = [
      process.env.KILN_LOCAL_MODEL,
      process.env.KILN_LOCAL_FAST_MODEL,
      process.env.KILN_LOCAL_STRONG_MODEL,
    ].filter(Boolean);
    models = configured.join(',');
  }
  const modelList = parseModelList(models);
  const tasksPath = path.resolve(options['--tasks'] || 'eval/local-agent-benchmarks.json');
  const suite = JSON.parse(fs.readFileSync(tasksPath, 'utf8'));
  const outPath = path.resolve(options['--out'] || '.kiln/benchmarks/local-agent-latest.json');
  const repeat = integerOption(options['--repeat'], 1, '--repeat');
  const timeoutMs = integerOption(options['--timeout-ms'], 120_000, '--timeout-ms');
  const baseUrl = options['--base-url'] || process.env.KILN_LOCAL_MODEL_BASE_URL
    || 'http://127.0.0.1:11434/v1';

  console.log(`Running ${suite.tasks?.length || 0} tasks against ${modelList.length} local model(s).`);
  console.log(`Endpoint: ${baseUrl} (loopback only; no hosted fallback)`);
  console.log('Each task runs in a fresh temporary workspace.');
  const report = await runLocalAgentBenchmark({
    models: modelList,
    suite,
    baseUrl,
    apiKey: process.env.KILN_LOCAL_API_KEY || '',
    timeoutMs,
    repeat,
    outputFile: outPath,
    keepWorkspaces: options['--keep-workspaces'] === true,
    onProgress: ({ completed, totalRuns, row }) => {
      const status = row.ok ? 'PASS' : 'FAIL';
      const detail = row.error || row.reason || '';
      console.log(`[${completed}/${totalRuns}] ${status}  ${row.model}  ${row.taskId}  ${(row.durationMs / 1000).toFixed(1)}s  ${detail}`);
    },
  });

  console.log('');
  printTable(report.summary);
  console.log('');
  console.log(`Report: ${outPath}`);
  if (options['--keep-workspaces']) {
    console.log('Temporary workspaces were retained; their paths are included in the JSON report.');
  }
}

main().catch((error) => {
  console.error(`Local benchmark failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
