#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  runInferenceRuntimeBenchmark,
} from '../agent/benchmark/inference-runtime.mjs';

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--help' || token === '-h') {
      options.help = true;
      continue;
    }
    if (!token.startsWith('--')) throw new Error('unexpected argument: ' + token);
    const equal = token.indexOf('=');
    const key = equal > 0 ? token.slice(0, equal) : token;
    const value = equal > 0 ? token.slice(equal + 1) : argv[++index];
    if (typeof value !== 'string' || !value || value.startsWith('--')) {
      throw new Error('missing value for ' + key);
    }
    if (![
      '--base-url', '--model', '--pid', '--repeat', '--prompt-chars',
      '--max-tokens', '--timeout-ms', '--sample-ms', '--out',
    ].includes(key)) {
      throw new Error('unknown option: ' + key);
    }
    options[key] = value;
  }
  return options;
}

function integerOption(value, fallback, name) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number)) throw new Error(name + ' must be an integer');
  return number;
}

function usage() {
  console.log(`Kiln local inference benchmark

Usage:
  npm run benchmark:runtime -- --model <local-model-id> [options]

Options:
  --base-url <url>       Loopback OpenAI-compatible endpoint
  --model <id>           Model id expected by the local server
  --pid <pid>            Native model-server process id for CPU/RAM sampling
  --repeat <n>            Repeated requests (1-10, default 3)
  --prompt-chars <n>     Approximate prompt size (256-30000, default 2048)
  --max-tokens <n>       Maximum generated tokens (16-4096, default 128)
  --timeout-ms <n>       Request timeout (1000-600000, default 120000)
  --sample-ms <n>        Process sampling interval (100-5000, default 250)
  --out <file>           JSON report (default .kiln/benchmarks/inference-runtime-latest.json)
  --help                 Show this help

Environment:
  KILN_LOCAL_MODEL_BASE_URL  Defaults to http://127.0.0.1:11434/v1
  KILN_LOCAL_MODEL           Default model id
  KILN_LOCAL_API_KEY         Optional key for a local server
  KILN_LOCAL_MODEL_PID       Optional native server process id

The benchmark streams real responses and reports exact token rate only when the
server returns completion-token usage. Otherwise it reports an explicitly
approximate stream-chunk rate. Supply the model server's PID (for example,
llama-server.exe, not its Python launcher) to sample peak RSS and CPU time.
Only loopback model servers are accepted; no hosted fallback exists.`);
}

function display(value, suffix = '') {
  return value === null || value === undefined ? 'not measured' : String(value) + suffix;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }

  const model = options['--model'] || process.env.KILN_LOCAL_MODEL || process.env.KILN_LOCAL_FAST_MODEL;
  if (!model) throw new Error('provide --model or set KILN_LOCAL_MODEL');
  const baseUrl = options['--base-url'] || process.env.KILN_LOCAL_MODEL_BASE_URL
    || 'http://127.0.0.1:11434/v1';
  const pid = options['--pid'] === undefined
    ? (process.env.KILN_LOCAL_MODEL_PID ? Number(process.env.KILN_LOCAL_MODEL_PID) : null)
    : integerOption(options['--pid'], null, '--pid');
  const outPath = path.resolve(options['--out'] || '.kiln/benchmarks/inference-runtime-latest.json');

  const report = await runInferenceRuntimeBenchmark({
    baseUrl,
    model,
    apiKey: process.env.KILN_LOCAL_API_KEY || '',
    pid,
    repetitions: integerOption(options['--repeat'], 3, '--repeat'),
    promptChars: integerOption(options['--prompt-chars'], 2_048, '--prompt-chars'),
    maxTokens: integerOption(options['--max-tokens'], 128, '--max-tokens'),
    timeoutMs: integerOption(options['--timeout-ms'], 120_000, '--timeout-ms'),
    sampleIntervalMs: integerOption(options['--sample-ms'], 250, '--sample-ms'),
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });

  console.log('Kiln local inference benchmark');
  console.log('Model:     ' + report.model);
  console.log('Endpoint:  ' + report.endpoint + ' (loopback only)');
  console.log('Runs:      ' + report.summary.requests);
  console.log('TTFT p50:  ' + display(report.summary.medianTimeToFirstTokenMs, ' ms'));
  console.log('TTFT p90:  ' + display(report.summary.p90TimeToFirstTokenMs, ' ms'));
  console.log('Tokens/s:  ' + display(report.summary.medianTokensPerSecond));
  console.log('Chunks/s:  ' + display(report.summary.medianStreamChunksPerSecond) + ' (approximate)');
  console.log('RAM peak:  ' + (report.serverProcess.measured
    ? (report.serverProcess.peakRssGb + ' GB')
    : report.serverProcess.reason));
  console.log('CPU time:  ' + (report.serverProcess.measured
    ? (report.serverProcess.cpuSeconds + ' s; ' + report.serverProcess.averageCpuPercentOfOneCore + '% of one core')
    : 'not measured'));
  console.log('CPU/1k:    ' + display(report.serverProcess.cpuSecondsPer1kOutputTokens, ' CPU seconds / 1,000 tokens'));
  console.log('Report:    ' + outPath);
  if (report.summary.exactTokenRateSamples !== report.summary.requests) {
    console.log('Note:      ' + report.summary.note);
  }
}

main().catch((error) => {
  console.error('Inference benchmark failed: ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
