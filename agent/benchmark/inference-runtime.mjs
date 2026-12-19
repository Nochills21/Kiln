import fs from 'node:fs/promises';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { validateLocalModelBaseUrl } from '../adapters/models.mjs';

const GIB = 1024 ** 3;
const DEFAULT_PROMPT = [
  'Generate a compact but useful engineering response about improving a local-first coding agent.',
  'Give a numbered list of practical steps, each with a short explanation.',
  'Continue until you have produced enough detail to use most of the allowed output budget.',
].join(' ');

function positiveInteger(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(name + ' must be an integer from ' + min + ' to ' + max);
  }
  return value;
}

function percentile(values, fraction) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * fraction) - 1))];
}

function promptOf(characters, runIndex = 0) {
  const marker = `Benchmark iteration ${runIndex}: `;
  const seed = 'Kiln is a local-first coding agent. Measure prompt prefill and token generation without using a hosted model. ';
  const bodyLength = Math.max(0, characters - marker.length);
  return marker + seed.repeat(Math.ceil(bodyLength / seed.length)).slice(0, bodyLength);
}

function deltaText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((part) => typeof part === 'string' ? part : part?.text || '').join('');
  }
  return '';
}

function consumeEvent(payload, stats, startedAt) {
  if (payload?.usage && typeof payload.usage === 'object') {
    if (Number.isFinite(payload.usage.prompt_tokens)) stats.promptTokens = payload.usage.prompt_tokens;
    if (Number.isFinite(payload.usage.completion_tokens)) stats.completionTokens = payload.usage.completion_tokens;
  }
  for (const choice of Array.isArray(payload?.choices) ? payload.choices : []) {
    const text = deltaText(choice?.delta?.content ?? choice?.message?.content);
    if (!text) continue;
    if (stats.firstTokenMs === null) stats.firstTokenMs = performance.now() - startedAt;
    stats.streamChunks += 1;
    stats.outputCharacters += text.length;
  }
}

async function readStreamingResponse(response, stats, startedAt) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    throw new Error('local inference server returned no streaming response body');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = false;

  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let payload;
    try {
      payload = JSON.parse(data);
    } catch {
      return;
    }
    consumeEvent(payload, stats, startedAt);
  };

  try {
    while (!done) {
      const chunk = await reader.read();
      done = chunk.done;
      buffer += decoder.decode(chunk.value || new Uint8Array(), { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) handleLine(line);
    }
    if (buffer) handleLine(buffer);
  } finally {
    reader.releaseLock();
  }
}

async function runOne({
  baseUrl, model, apiKey, promptChars, maxTokens, timeoutMs, fetchImpl, runIndex = 0,
}) {
  const startedAt = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const stats = {
    promptTokens: null,
    completionTokens: null,
    firstTokenMs: null,
    streamChunks: 0,
    outputCharacters: 0,
  };

  try {
    const response = await fetchImpl(baseUrl + '/chat/completions', {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: 'Bearer ' + apiKey } : {}),
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: 'You are running a local inference performance test. Do not mention network providers.' },
          { role: 'user', content: promptOf(promptChars, runIndex) + '\n\n' + DEFAULT_PROMPT },
        ],
        temperature: 0,
        max_tokens: maxTokens,
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = (await response.text()).replace(/\s+/g, ' ').trim().slice(0, 500);
      throw new Error('local model server returned ' + response.status + (detail ? ': ' + detail : ''));
    }

    await readStreamingResponse(response, stats, startedAt);
    const durationMs = performance.now() - startedAt;
    if (stats.streamChunks === 0 || stats.outputCharacters === 0) {
      throw new Error('local model server completed the stream without any text output');
    }

    const decodeMs = stats.firstTokenMs === null ? durationMs : Math.max(1, durationMs - stats.firstTokenMs);
    const exactTokensPerSecond = Number.isFinite(stats.completionTokens) && stats.completionTokens > 0
      ? Number((stats.completionTokens / (decodeMs / 1000)).toFixed(2))
      : null;

    return {
      promptCharacters: promptChars + DEFAULT_PROMPT.length + 2,
      promptTokens: stats.promptTokens,
      completionTokens: stats.completionTokens,
      firstTokenMs: Math.round(stats.firstTokenMs ?? durationMs),
      durationMs: Math.round(durationMs),
      decodeMs: Math.round(decodeMs),
      tokensPerSecond: exactTokensPerSecond,
      streamChunksPerSecond: Number((stats.streamChunks / (decodeMs / 1000)).toFixed(2)),
      streamChunks: stats.streamChunks,
      outputCharacters: stats.outputCharacters,
      tokenRateIsExact: exactTokensPerSecond !== null,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function parseLinuxProcessMetrics(statusText, statText) {
  const rssMatch = String(statusText).match(/^VmRSS:\s+(\d+)\s+kB$/m);
  const close = String(statText).lastIndexOf(')');
  if (!rssMatch || close < 0) return null;
  const fields = String(statText).slice(close + 1).trim().split(/\s+/);
  const userTicks = Number(fields[11]);
  const systemTicks = Number(fields[12]);
  if (!Number.isFinite(userTicks) || !Number.isFinite(systemTicks)) return null;
  return {
    rssBytes: Number(rssMatch[1]) * 1024,
    cpuSeconds: (userTicks + systemTicks) / 100,
    source: 'procfs',
  };
}

function parseCpuClock(value) {
  const text = String(value || '').trim();
  const dayMatch = text.match(/^(\d+)-(\d+):(\d+):(\d+(?:\.\d+)?)$/);
  if (dayMatch) {
    return Number(dayMatch[1]) * 86400 + Number(dayMatch[2]) * 3600
      + Number(dayMatch[3]) * 60 + Number(dayMatch[4]);
  }
  const match = text.match(/^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/);
  if (!match) return null;
  return Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

async function readProcessMetrics(pid) {
  if (process.platform === 'linux') {
    try {
      const [statusText, statText] = await Promise.all([
        fs.readFile('/proc/' + pid + '/status', 'utf8'),
        fs.readFile('/proc/' + pid + '/stat', 'utf8'),
      ]);
      return parseLinuxProcessMetrics(statusText, statText);
    } catch {
      return null;
    }
  }

  if (process.platform === 'win32') {
    const script = '$p=Get-Process -Id ' + pid + ' -ErrorAction Stop; [pscustomobject]@{rssBytes=$p.WorkingSet64; cpuSeconds=$p.TotalProcessorTime.TotalSeconds} | ConvertTo-Json -Compress';
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 2_000,
      windowsHide: true,
      maxBuffer: 64 * 1024,
    });
    if (result.status !== 0) return null;
    try {
      const parsed = JSON.parse(result.stdout.trim());
      if (!Number.isFinite(parsed.rssBytes) || !Number.isFinite(parsed.cpuSeconds)) return null;
      return { rssBytes: parsed.rssBytes, cpuSeconds: parsed.cpuSeconds, source: 'powershell' };
    } catch {
      return null;
    }
  }

  if (process.platform === 'darwin') {
    const result = spawnSync('ps', ['-o', 'rss=', '-o', 'cputime=', '-p', String(pid)], {
      encoding: 'utf8',
      timeout: 2_000,
      maxBuffer: 64 * 1024,
    });
    if (result.status !== 0) return null;
    const [rssText, cpuText] = result.stdout.trim().split(/\s+/);
    const rssKb = Number(rssText);
    const cpuSeconds = parseCpuClock(cpuText);
    if (!Number.isFinite(rssKb) || cpuSeconds === null) return null;
    return { rssBytes: rssKb * 1024, cpuSeconds, source: 'ps' };
  }

  return null;
}

export function summarizeProcessSamples(samples) {
  const valid = (Array.isArray(samples) ? samples : []).filter((sample) =>
    Number.isFinite(sample?.atMs) && Number.isFinite(sample?.rssBytes) && Number.isFinite(sample?.cpuSeconds));
  if (!valid.length) return { measured: false, reason: 'server process metrics were unavailable' };
  const peakRssBytes = Math.max(...valid.map((sample) => sample.rssBytes));
  const first = valid[0];
  const last = valid[valid.length - 1];
  const wallSeconds = Math.max(0, (last.atMs - first.atMs) / 1000);
  const cpuSeconds = Math.max(0, last.cpuSeconds - first.cpuSeconds);
  return {
    measured: true,
    samples: valid.length,
    peakRssGb: Number((peakRssBytes / GIB).toFixed(3)),
    cpuSeconds: Number(cpuSeconds.toFixed(3)),
    averageCpuPercentOfOneCore: wallSeconds > 0
      ? Number((cpuSeconds / wallSeconds * 100).toFixed(1))
      : null,
    source: last.source,
    note: 'CPU percentage is normalized to one logical core; values can exceed 100% when multiple cores are used.',
  };
}

async function sampleServerProcess(pid, intervalMs, work) {
  if (pid === null || pid === undefined) {
    const value = await work();
    return { value, metrics: { measured: false, reason: 'pass --pid to sample the local model-server process' } };
  }

  const samples = [];
  let sampling = false;
  let pending = Promise.resolve();
  const sample = async () => {
    if (sampling) return;
    sampling = true;
    pending = (async () => {
      const metrics = await readProcessMetrics(pid);
      if (metrics) samples.push({ ...metrics, atMs: performance.now() });
    })().finally(() => { sampling = false; });
    await pending;
  };

  await sample();
  const timer = setInterval(() => { void sample(); }, intervalMs);
  let value;
  try {
    value = await work();
  } finally {
    clearInterval(timer);
    await pending;
    await sample();
  }

  return { value, metrics: summarizeProcessSamples(samples) };
}

export async function runInferenceRuntimeBenchmark({
  baseUrl = 'http://127.0.0.1:11434/v1',
  model,
  apiKey = '',
  repetitions = 3,
  promptChars = 2_048,
  maxTokens = 128,
  timeoutMs = 120_000,
  pid = null,
  sampleIntervalMs = 250,
  fetchImpl = globalThis.fetch,
} = {}) {
  const endpoint = validateLocalModelBaseUrl(baseUrl);
  const modelId = String(model || '').trim();
  if (!modelId || modelId.length > 160 || /[\r\n\0]/.test(modelId)) {
    throw new TypeError('model must be a non-empty single-line local model id');
  }
  positiveInteger(repetitions, 'repetitions', 1, 10);
  positiveInteger(promptChars, 'promptChars', 256, 30_000);
  positiveInteger(maxTokens, 'maxTokens', 16, 4_096);
  positiveInteger(timeoutMs, 'timeoutMs', 1_000, 600_000);
  positiveInteger(sampleIntervalMs, 'sampleIntervalMs', 100, 5_000);
  if (pid !== null && (!Number.isInteger(pid) || pid < 1)) {
    throw new RangeError('pid must be a positive integer');
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');

  const startedAt = new Date().toISOString();
  const startedClock = performance.now();
  const { value: results, metrics: serverProcess } = await sampleServerProcess(
    pid,
    sampleIntervalMs,
    async () => {
      const rows = [];
      for (let index = 0; index < repetitions; index += 1) {
        rows.push(await runOne({
          baseUrl: endpoint,
          model: modelId,
          apiKey: String(apiKey || '').trim(),
          promptChars,
          maxTokens,
          timeoutMs,
          fetchImpl,
          runIndex: index + 1,
        }));
      }
      return rows;
    },
  );

  const durationMs = performance.now() - startedClock;
  const exactRates = results.map((row) => row.tokensPerSecond).filter(Number.isFinite);
  const ttft = results.map((row) => row.firstTokenMs);
  const durations = results.map((row) => row.durationMs);
  const summary = {
    requests: results.length,
    exactTokenRateSamples: exactRates.length,
    medianTokensPerSecond: percentile(exactRates, 0.5),
    p90TokensPerSecond: percentile(exactRates, 0.9),
    medianStreamChunksPerSecond: percentile(results.map((row) => row.streamChunksPerSecond), 0.5),
    medianTimeToFirstTokenMs: percentile(ttft, 0.5),
    p90TimeToFirstTokenMs: percentile(ttft, 0.9),
    medianRequestMs: percentile(durations, 0.5),
    p90RequestMs: percentile(durations, 0.9),
    note: exactRates.length === results.length
      ? 'Server-reported completion token counts were available.'
      : 'Some servers omit completion token usage in streaming mode; stream-chunk rate is approximate and must not be labelled tokens/sec.',
  };

  const totalOutputTokens = results.every((row) => Number.isFinite(row.completionTokens))
    ? results.reduce((sum, row) => sum + row.completionTokens, 0)
    : null;
  const processMetrics = {
    ...serverProcess,
    cpuSecondsPer1kOutputTokens: serverProcess.measured && totalOutputTokens > 0
      ? Number((serverProcess.cpuSeconds / totalOutputTokens * 1_000).toFixed(3))
      : null,
  };

  const cpus = os.cpus();
  return {
    schemaVersion: 1,
    startedAt,
    model: modelId,
    endpoint: endpoint,
    hostedFallback: false,
    hardware: {
      platform: os.platform(),
      arch: os.arch(),
      logicalCores: cpus.length,
      totalRamGb: Number((os.totalmem() / GIB).toFixed(2)),
      nodeProcessRssGb: Number((process.memoryUsage().rss / GIB).toFixed(3)),
      cpuModel: cpus[0]?.model || 'unknown',
    },
    serverProcess: processMetrics,
    settings: { repetitions, promptChars, maxTokens, timeoutMs, pid, sampleIntervalMs },
    durationMs: Math.round(durationMs),
    summary,
    results,
  };
}
