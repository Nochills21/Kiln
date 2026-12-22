#!/usr/bin/env node
/**
 * v0.0.3 real-runtime measurements on the pinned Qwen3-14B-Base Q4_K_M GGUF.
 *
 * Starts llama-server on loopback for each context size (default 4096, 8192,
 * 16384), waits for the model to load, then records:
 *   - model load / cold-start time
 *   - time to first token on the first (cold) request and warm repeats
 *   - prompt processing speed from llama.cpp timings
 *   - generation tokens per second from usage tokens
 *   - process working set and peak RSS sampled during the run
 *   - CPU time and average CPU use
 *   - GGUF file size and SHA-256 verification state
 *
 * Writes docs/evidence/v0.0.3/runtime-measurements.json and server logs.
 * Usage: node scripts/verify-v0.0.3-runtime.mjs [--contexts 4096,8192,16384]
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyFile } from './model-manager.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE = path.resolve(ROOT, process.env.KILN_EVIDENCE_DIR || 'docs/evidence/v0.0.3');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'model/manifest.json'), 'utf8'));
const gguf = manifest.inference.gguf;
const MODEL = process.env.KILN_MANAGED_MODEL_PATH || path.join(process.env.KILN_MODEL_DIR || path.join(process.env.USERPROFILE || process.env.HOME, '.kiln', 'models'), 'gguf', gguf.file);
const SERVER = process.env.KILN_LLAMA_SERVER_PATH || path.join(process.env.USERPROFILE || process.env.HOME, '.kiln', 'tools', 'llama', 'llama-server.exe');
const PORT = Number(process.env.KILN_MEASURE_PORT || 18080);
const BASE = `http://127.0.0.1:${PORT}`;
const THREADS = Number(process.env.KILN_MANAGED_THREADS || 6);
const ALIAS = 'kiln-local';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const contexts = flag('--contexts', '4096,8192,16384').split(',').map((v) => Number(v.trim())).filter((v) => Number.isInteger(v) && v > 0);
const report = {
  schema: 'kiln.v0.0.3-runtime-measurements.v1',
  startedAt: new Date().toISOString(),
  host: null,
  model: { path: MODEL, file: gguf.file, quantization: gguf.quantization, repo: gguf.repo, revision: gguf.revision, expectedSha256: gguf.sha256, expectedSize: gguf.size },
  serverBinary: SERVER,
  serverVersion: null,
  conditions: { threads: THREADS, gpuLayers: 0, parallel: 1, host: '127.0.0.1', port: PORT, note: 'CPU-only llama.cpp build; no discrete GPU offload; other applications on the desktop shared the machine.' },
  runs: [],
  notes: [],
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function psJson(command) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8', timeout: 15_000 });
  if (result.status !== 0 || !result.stdout.trim()) return null;
  try { return JSON.parse(result.stdout); } catch { return null; }
}

function processStats(pid) {
  const data = psJson(`Get-Process -Id ${pid} | Select-Object WorkingSet64,PrivateMemorySize64,PeakWorkingSet64,CPU,Threads | ConvertTo-Json -Depth 2`);
  if (!data) return null;
  return {
    workingSetBytes: Number(data.WorkingSet64),
    privateBytes: Number(data.PrivateMemorySize64),
    peakWorkingSetBytes: Number(data.PeakWorkingSet64),
    cpuSeconds: Number(data.CPU),
    threads: Array.isArray(data.Threads) ? data.Threads.length : Number(data.Threads || 0),
  };
}

async function hostInfo() {
  const cpu = psJson('Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors | ConvertTo-Json');
  const mem = psJson('Get-CimInstance Win32_ComputerSystem | Select-Object TotalPhysicalMemory | ConvertTo-Json');
  const os = psJson('Get-CimInstance Win32_OperatingSystem | Select-Object Caption,Version,BuildNumber,FreePhysicalMemory | ConvertTo-Json');
  return {
    cpu: cpu ? { name: cpu.Name, cores: cpu.NumberOfCores, logical: cpu.NumberOfLogicalProcessors } : null,
    totalRamBytes: mem ? Number(mem.TotalPhysicalMemory) : null,
    os: os ? { caption: os.Caption, version: os.Version, build: os.BuildNumber } : null,
    gpu: psJson('Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json'),
  };
}

async function waitHealth(pid, timeoutMs = 600_000, logs = []) {
  const started = Date.now();
  for (;;) {
    if (Date.now() - started > timeoutMs) throw new Error(`llama-server did not become healthy within ${timeoutMs} ms`);
    try {
      const health = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2000) });
      if (health.ok) {
        const body = await health.json().catch(() => ({}));
        if (body.status === 'ok' || body.ok !== false) return Date.now() - started;
      }
    } catch { /* not ready yet */ }
    await sleep(250);
  }
}

async function streamChat(prompt, maxTokens, timeoutMs = 300_000) {
  const started = Date.now();
  const response = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: ALIAS,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: maxTokens,
      temperature: 0.2,
      stream: true,
      stream_options: { include_usage: true },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok || !response.body) throw new Error(`chat request failed: HTTP ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let firstTokenMs = null;
  let text = '';
  let usage = null;
  let chunks = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let parsed;
      try { parsed = JSON.parse(payload); } catch { continue; }
      const delta = parsed?.choices?.[0]?.delta?.content;
      if (delta) {
        chunks += 1;
        if (firstTokenMs === null) firstTokenMs = Date.now() - started;
        text += delta;
      }
      if (parsed?.usage) usage = parsed.usage;
    }
  }
  const elapsedMs = Date.now() - started;
  const completionTokens = Number(usage?.completion_tokens || 0);
  const promptTokens = Number(usage?.prompt_tokens || 0);
  return {
    firstTokenMs,
    elapsedMs,
    chunks,
    text: text.trim(),
    usage: usage || null,
    completionTokens,
    promptTokens,
    decodeTokensPerSecond: completionTokens > 0 && firstTokenMs !== null && elapsedMs > firstTokenMs
      ? Number((completionTokens / ((elapsedMs - firstTokenMs) / 1000)).toFixed(2))
      : null,
    endToEndTokensPerSecond: completionTokens > 0 ? Number((completionTokens / (elapsedMs / 1000)).toFixed(2)) : null,
  };
}

async function completionTimings(prompt, nPredict = 8, timeoutMs = 300_000) {
  const started = Date.now();
  const response = await fetch(`${BASE}/completion`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt, n_predict: nPredict, temperature: 0.2, cache_prompt: true }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`completion failed: HTTP ${response.status} ${JSON.stringify(body).slice(0, 200)}`);
  return {
    elapsedMs: Date.now() - started,
    promptTokens: body?.timings?.prompt_n ?? body?.tokens_evaluated ?? null,
    promptTokensPerSecond: body?.timings?.prompt_per_second ?? null,
    predictedTokens: body?.timings?.predicted_n ?? body?.tokens_predicted ?? null,
    predictedTokensPerSecond: body?.timings?.predicted_per_second ?? null,
  };
}

async function runContext(contextSize) {
  const run = { contextSize, startedAt: new Date().toISOString() };
  const serverArgs = [
    '--model', MODEL,
    '--host', '127.0.0.1',
    '--port', String(PORT),
    '--alias', ALIAS,
    '--ctx-size', String(contextSize),
    '--threads', String(THREADS),
    '--n-gpu-layers', '0',
    '--parallel', '1',
    '--no-webui',
  ];
  run.serverArgs = serverArgs;
  const logFile = path.join(EVIDENCE, `llama-server-ctx${contextSize}.log`);
  const logStream = fs.createWriteStream(logFile);
  const spawnStarted = Date.now();
  const child = spawn(SERVER, serverArgs, { cwd: path.dirname(MODEL), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); logStream.write(chunk); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); logStream.write(chunk); });
  let exitInfo = null;
  child.on('exit', (code, signal) => { exitInfo = { code, signal }; });
  try {
    const readyAfterMs = await waitHealth(child.pid, Number(process.env.KILN_MEASURE_LOAD_TIMEOUT_MS || 900_000));
    run.loadMs = Date.now() - spawnStarted;
    run.readyMs = readyAfterMs;
    const idle = processStats(child.pid);
    run.idleProcess = idle ? {
      workingSetGb: Number((idle.workingSetBytes / 1024 ** 3).toFixed(2)),
      privateGb: Number((idle.privateBytes / 1024 ** 3).toFixed(2)),
      threads: idle.threads,
    } : null;
    const models = await fetch(`${BASE}/v1/models`).then((r) => r.json());
    run.models = models;

    let peakWorkingSet = idle?.workingSetBytes || 0;
    let peakPrivate = idle?.privateBytes || 0;
    let lastStats = idle;
    const sampler = setInterval(() => {
      const stats = processStats(child.pid);
      if (!stats) return;
      lastStats = stats;
      peakWorkingSet = Math.max(peakWorkingSet, stats.workingSetBytes, stats.peakWorkingSetBytes);
      peakPrivate = Math.max(peakPrivate, stats.privateBytes);
    }, 500);

    const cpuStart = processStats(child.pid)?.cpuSeconds ?? null;
    const genStart = Date.now();
    // First request is cold: it includes any first-touch memory work.
    run.coldFirstToken = await streamChat('Explain what a hash map is in one short paragraph.', 64);
    run.warmSecondToken = await streamChat('Give one short example of a hash map key in a contacts app.', 48);
    run.warmThirdToken = await streamChat('Say in one sentence why local models keep data private.', 40);
    run.promptProcessing = await completionTimings('The Kiln local runtime runs a language model on the user computer. '.repeat(40), 8);
    const genElapsedMs = Date.now() - genStart;
    clearInterval(sampler);
    lastStats = processStats(child.pid) || lastStats;
    const cpuEnd = lastStats?.cpuSeconds ?? null;
    run.process = {
      idleWorkingSetGb: idle ? Number((idle.workingSetBytes / 1024 ** 3).toFixed(2)) : null,
      peakWorkingSetGb: Number((peakWorkingSet / 1024 ** 3).toFixed(2)),
      peakPrivateGb: Number((peakPrivate / 1024 ** 3).toFixed(2)),
      cpuSecondsDuringMeasurements: cpuStart !== null && cpuEnd !== null ? Number((cpuEnd - cpuStart).toFixed(2)) : null,
      averageCpuPercentOfOneCore: cpuStart !== null && cpuEnd !== null ? Number((((cpuEnd - cpuStart) / (genElapsedMs / 1000)) * 100).toFixed(0)) : null,
    };
    run.status = 'measured';
  } catch (error) {
    run.status = 'failed';
    run.error = String(error?.message || error);
    run.serverLogTail = (stderr + '\n' + stdout).slice(-3000);
  } finally {
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    await sleep(1500);
    if (!exitInfo) { try { child.kill('SIGKILL'); } catch { /* ignore */ } }
    logStream.end();
    await sleep(500);
  }
  run.finishedAt = new Date().toISOString();
  return run;
}

async function main() {
  await fsp.mkdir(EVIDENCE, { recursive: true });
  report.host = await hostInfo();
  const version = spawnSync(SERVER, ['--version'], { encoding: 'utf8', timeout: 15_000 });
  report.serverVersion = (version.stdout || version.stderr || '').trim();
  const ggufStat = await fsp.stat(MODEL);
  report.model.fileSizeBytes = ggufStat.size;
  report.model.fileSizeGb = Number((ggufStat.size / 1024 ** 3).toFixed(3));
  const verification = await verifyFile(MODEL, gguf.size, gguf.sha256);
  report.model.integrity = verification;

  for (const contextSize of contexts) {
    console.log(`\n=== context ${contextSize} ===`);
    const run = await runContext(contextSize);
    report.runs.push(run);
    if (run.status === 'measured') {
      console.log(`load ${run.loadMs} ms; cold TTFT ${run.coldFirstToken.firstTokenMs} ms; warm TTFT ${run.warmSecondToken.firstTokenMs}/${run.warmThirdToken.firstTokenMs} ms`);
      console.log(`tokens/s: ${run.coldFirstToken.decodeTokensPerSecond}/${run.warmSecondToken.decodeTokensPerSecond}/${run.warmThirdToken.decodeTokensPerSecond}; peak RSS ${run.process.peakWorkingSetGb} GB`);
    } else {
      console.log(`FAILED: ${run.error}`);
      if (run.serverLogTail) console.log(run.serverLogTail.slice(-800));
    }
  }
  report.finishedAt = new Date().toISOString();
  await fsp.writeFile(path.join(EVIDENCE, 'runtime-measurements.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log('\nWrote docs/evidence/v0.0.3/runtime-measurements.json');
  if (report.runs.some((run) => run.status !== 'measured')) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
