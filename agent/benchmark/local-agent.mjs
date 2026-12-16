import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runVerification } from '../verify.mjs';
import { createModelAdapters, validateLocalModelBaseUrl } from '../adapters/models.mjs';
import { createOrchestrator } from '../orchestrator.mjs';

const MAX_TASKS = 50;
const MAX_FILES_PER_TASK = 24;
const MAX_FILE_BYTES = 80_000;
const MAX_TASK_BYTES = 240_000;

function safeRelativePath(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 240) return false;
  if (path.isAbsolute(value) || /^[A-Za-z]:/.test(value) || value.includes(String.fromCharCode(92)) || value.includes(String.fromCharCode(0))) return false;
  const parts = value.split('/');
  return parts.every((part) => part && part !== '.' && part !== '..')
    && path.posix.normalize(value) === value;
}

export function validateBenchmarkSuite(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1) {
    throw new TypeError('benchmark suite must be an object with version: 1');
  }
  if (!Array.isArray(value.tasks) || value.tasks.length < 1 || value.tasks.length > MAX_TASKS) {
    throw new RangeError(`benchmark suite must contain 1-${MAX_TASKS} tasks`);
  }
  const ids = new Set();
  const tasks = value.tasks.map((task, index) => {
    if (!task || typeof task !== 'object' || Array.isArray(task)) {
      throw new TypeError(`task ${index + 1} must be an object`);
    }
    if (typeof task.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(task.id) || ids.has(task.id)) {
      throw new TypeError(`task ${index + 1} has an invalid or duplicate id`);
    }
    ids.add(task.id);
    if (typeof task.brief !== 'string' || task.brief.trim().length < 12 || task.brief.length > 4_000) {
      throw new TypeError(`task ${task.id} needs a brief between 12 and 4000 characters`);
    }
    if (!task.files || typeof task.files !== 'object' || Array.isArray(task.files)) {
      throw new TypeError(`task ${task.id} files must be a path-to-content object`);
    }
    const entries = Object.entries(task.files);
    if (!entries.length || entries.length > MAX_FILES_PER_TASK) {
      throw new RangeError(`task ${task.id} must define 1-${MAX_FILES_PER_TASK} fixture files`);
    }
    let totalBytes = 0;
    for (const [relative, source] of entries) {
      if (!safeRelativePath(relative)) throw new TypeError(`task ${task.id} contains an unsafe path: ${relative}`);
      if (typeof source !== 'string') throw new TypeError(`task ${task.id} file ${relative} must be text`);
      const size = Buffer.byteLength(source, 'utf8');
      if (size > MAX_FILE_BYTES) throw new RangeError(`task ${task.id} file ${relative} exceeds the file size limit`);
      totalBytes += size;
    }
    if (totalBytes > MAX_TASK_BYTES) throw new RangeError(`task ${task.id} exceeds the fixture size limit`);
    if (!safeRelativePath(task.testFile) || !Object.hasOwn(task.files, task.testFile)) {
      throw new TypeError(`task ${task.id} testFile must name one of its fixture files`);
    }
    return Object.freeze({
      id: task.id,
      brief: task.brief.trim(),
      files: Object.freeze(Object.fromEntries(entries)),
      testFile: task.testFile,
      effort: ['fast', 'standard', 'deep'].includes(task.effort) ? task.effort : 'deep',
      maxAttempts: Number.isInteger(task.maxAttempts) ? Math.min(4, Math.max(0, task.maxAttempts)) : 2,
      maxModelCalls: Number.isInteger(task.maxModelCalls) ? Math.min(24, Math.max(3, task.maxModelCalls)) : 12,
      verifyTimeoutMs: Number.isInteger(task.verifyTimeoutMs)
        ? Math.min(120_000, Math.max(1_000, task.verifyTimeoutMs))
        : 30_000,
    });
  });
  return Object.freeze({ version: 1, tasks: Object.freeze(tasks) });
}

export function parseModelList(value) {
  const list = Array.isArray(value)
    ? value
    : String(value || '').split(',');
  const models = [...new Set(list.map((item) => String(item || '').trim()).filter(Boolean))];
  if (!models.length) throw new TypeError('provide at least one local model id');
  if (models.length > 12 || models.some((model) => model.length > 160 || model.includes(String.fromCharCode(10)) || model.includes(String.fromCharCode(13)))) {
    throw new RangeError('model list must contain at most 12 valid model ids');
  }
  return models;
}

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))];
}

export function summarizeBenchmarkRows(rows = []) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.model)) groups.set(row.model, []);
    groups.get(row.model).push(row);
  }
  return [...groups.entries()].map(([model, records]) => {
    const durations = records.map((row) => row.durationMs).filter(Number.isFinite);
    const calls = records.reduce((sum, row) => sum + (row.modelCalls || 0), 0);
    const successes = records.filter((row) => row.ok).length;
    const taskCount = records.length;
    return {
      model,
      tasks: taskCount,
      successes,
      successRate: taskCount ? Number((successes / taskCount).toFixed(3)) : 0,
      medianDurationMs: percentile(durations, 0.5),
      p90DurationMs: percentile(durations, 0.9),
      averageDurationMs: durations.length
        ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length)
        : null,
      totalModelCalls: calls,
      averageModelCalls: taskCount ? Number((calls / taskCount).toFixed(2)) : 0,
    };
  }).sort((left, right) => right.successRate - left.successRate
    || (left.medianDurationMs ?? Number.MAX_SAFE_INTEGER) - (right.medianDurationMs ?? Number.MAX_SAFE_INTEGER));
}

function testCounts(verification) {
  const output = (verification?.stages || [])
    .map((stage) => stage.output || '')
    .join(String.fromCharCode(10));
  const read = (label) => {
    const prefix = `# ${label} `;
    const line = output.split(String.fromCharCode(10))
      .map((entry) => entry.trim())
      .find((entry) => entry.startsWith(prefix));
    if (!line) return null;
    const value = Number(line.slice(prefix.length));
    return Number.isInteger(value) ? value : null;
  };
  return { tests: read('tests'), passed: read('pass'), failed: read('fail') };
}

function writeFixture(root, files) {
  for (const [relative, source] of Object.entries(files)) {
    const target = path.resolve(root, relative);
    if (!target.startsWith(root + path.sep)) throw new Error(`fixture path escaped workspace: ${relative}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, source, { encoding: 'utf8', flag: 'wx' });
  }
}

function resultRow({ model, task, repeat, startedAt, durationMs, run, events, error, workspace, keepWorkspaces }) {
  const calls = events.filter((event) => event.type === 'model');
  const callTimes = calls.map((event) => Number(event.ms) || 0);
  const callKinds = {};
  for (const event of calls) callKinds[event.kind] = (callKinds[event.kind] || 0) + 1;
  const verification = run?.verification || run?.verifications?.at(-1)?.verification || null;
  return {
    model,
    taskId: task.id,
    repeat,
    ok: run?.ok === true,
    reason: run?.reason || null,
    attempts: Number.isInteger(run?.attempts) ? run.attempts : null,
    durationMs,
    modelCalls: calls.length,
    modelCallsByKind: callKinds,
    modelLatencyMs: {
      total: callTimes.reduce((sum, value) => sum + value, 0),
      average: callTimes.length ? Math.round(callTimes.reduce((sum, value) => sum + value, 0) / callTimes.length) : null,
      max: callTimes.length ? Math.max(...callTimes) : null,
    },
    calls: calls.map(({ kind, modelTier, providerModel, ms, chars }) => ({
      kind, modelTier, providerModel, ms, outputChars: chars,
    })),
    tests: testCounts(verification),
    verification: (verification?.stages || []).map((stage) => ({
      name: stage.name,
      ok: stage.ok === true,
      durationMs: stage.ms,
      diagnostics: stage.diagnostics?.length || 0,
    })),
    filesChanged: [...new Set((run?.applied || [])
      .filter((entry) => entry.ok && entry.path)
      .map((entry) => entry.path))],
    ...(error ? { error: String(error).slice(0, 1_200) } : {}),
    ...(keepWorkspaces ? { workspace } : {}),
    startedAt: new Date(startedAt).toISOString(),
  };
}

export async function runLocalAgentBenchmark({
  models,
  suite,
  baseUrl = 'http://127.0.0.1:11434/v1',
  apiKey = '',
  timeoutMs = 120_000,
  repeat = 1,
  outputFile = null,
  keepWorkspaces = false,
  workspaceParent = os.tmpdir(),
  createAdapters = createModelAdapters,
  createAgent = createOrchestrator,
  verify = null,
  onProgress = () => {},
  clock = () => Date.now(),
} = {}) {
  const safeSuite = validateBenchmarkSuite(suite);
  const modelList = parseModelList(models);
  const endpoint = validateLocalModelBaseUrl(baseUrl);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 600_000) {
    throw new RangeError('timeoutMs must be between 1000 and 600000');
  }
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 5) {
    throw new RangeError('repeat must be between 1 and 5');
  }
  if (typeof createAdapters !== 'function' || typeof createAgent !== 'function') {
    throw new TypeError('createAdapters and createAgent must be functions');
  }
  if (verify !== null && typeof verify !== 'function') {
    throw new TypeError('verify must be a function when supplied');
  }

  const rows = [];
  const totalRuns = modelList.length * safeSuite.tasks.length * repeat;
  let completed = 0;
  for (const model of modelList) {
    for (const task of safeSuite.tasks) {
      for (let repeatIndex = 1; repeatIndex <= repeat; repeatIndex += 1) {
        const startedAt = clock();
        const workspace = fs.mkdtempSync(path.join(workspaceParent, 'kiln-local-agent-bench-'));
        const events = [];
        let run = null;
        let error = null;
        try {
          writeFixture(workspace, task.files);
          const adapters = createAdapters({
            root: workspace,
            mode: 'local',
            timeoutMs,
            env: {
              KILN_LOCAL_MODEL_BASE_URL: endpoint,
              KILN_LOCAL_FAST_MODEL: model,
              KILN_LOCAL_STRONG_MODEL: model,
              ...(apiKey ? { KILN_LOCAL_API_KEY: apiKey } : {}),
            },
          });
          const verification = verify || (async () => runVerification({
            root: workspace,
            stages: [{
              name: 'benchmark-tests',
              command: process.execPath,
              args: ['--test', task.testFile],
              shell: false,
              timeoutMs: task.verifyTimeoutMs,
            }],
          }));
          const agent = createAgent({
            root: workspace,
            planner: adapters.planner,
            builder: adapters.builder,
            debugger: adapters.debugger,
            verify: verification,
            effort: task.effort,
            maxAttempts: task.maxAttempts,
            maxModelCalls: task.maxModelCalls,
            maxReplans: 1,
            uiQaEnabled: false,
            onEvent: (event) => { if (event?.type === 'model') events.push(event); },
          });
          run = await agent.run(task.brief);
        } catch (caught) {
          error = caught instanceof Error ? caught.message : String(caught);
        }
        const durationMs = Math.max(0, clock() - startedAt);
        const row = resultRow({
          model, task, repeat: repeatIndex, startedAt, durationMs, run, events, error,
          workspace, keepWorkspaces,
        });
        rows.push(row);
        completed += 1;
        try { onProgress({ completed, totalRuns, row }); } catch { /* progress output is non-critical */ }
        if (!keepWorkspaces) {
          try { fs.rmSync(workspace, { recursive: true, force: true }); } catch { /* preserve the benchmark result */ }
        }
      }
    }
  }

  const report = {
    schemaVersion: 1,
    benchmark: 'kiln-local-agent',
    createdAt: new Date(clock()).toISOString(),
    runtime: { node: process.version, platform: process.platform, arch: process.arch },
    inference: { mode: 'local', baseUrl: endpoint, hostedFallback: false },
    configuration: { models: modelList, tasks: safeSuite.tasks.map((task) => task.id), repeat, timeoutMs },
    summary: summarizeBenchmarkRows(rows),
    results: rows,
  };
  if (outputFile) {
    const target = path.resolve(outputFile);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(report, null, 2) + String.fromCharCode(10), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, target);
  }
  return report;
}
, 'm'));
    return match ? Number(match[1]) : null;
  };
  return { tests: read('tests'), passed: read('pass'), failed: read('fail') };
}

function writeFixture(root, files) {
  for (const [relative, source] of Object.entries(files)) {
    const target = path.resolve(root, relative);
    if (!target.startsWith(root + path.sep)) throw new Error(`fixture path escaped workspace: ${relative}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, source, { encoding: 'utf8', flag: 'wx' });
  }
}

function resultRow({ model, task, repeat, startedAt, durationMs, run, events, error, workspace, keepWorkspaces }) {
  const calls = events.filter((event) => event.type === 'model');
  const callTimes = calls.map((event) => Number(event.ms) || 0);
  const callKinds = {};
  for (const event of calls) callKinds[event.kind] = (callKinds[event.kind] || 0) + 1;
  const verification = run?.verification || run?.verifications?.at(-1)?.verification || null;
  return {
    model,
    taskId: task.id,
    repeat,
    ok: run?.ok === true,
    reason: run?.reason || null,
    attempts: Number.isInteger(run?.attempts) ? run.attempts : null,
    durationMs,
    modelCalls: calls.length,
    modelCallsByKind: callKinds,
    modelLatencyMs: {
      total: callTimes.reduce((sum, value) => sum + value, 0),
      average: callTimes.length ? Math.round(callTimes.reduce((sum, value) => sum + value, 0) / callTimes.length) : null,
      max: callTimes.length ? Math.max(...callTimes) : null,
    },
    calls: calls.map(({ kind, modelTier, providerModel, ms, chars }) => ({
      kind, modelTier, providerModel, ms, outputChars: chars,
    })),
    tests: testCounts(verification),
    verification: (verification?.stages || []).map((stage) => ({
      name: stage.name,
      ok: stage.ok === true,
      durationMs: stage.ms,
      diagnostics: stage.diagnostics?.length || 0,
    })),
    filesChanged: [...new Set((run?.applied || [])
      .filter((entry) => entry.ok && entry.path)
      .map((entry) => entry.path))],
    ...(error ? { error: String(error).slice(0, 1_200) } : {}),
    ...(keepWorkspaces ? { workspace } : {}),
    startedAt: new Date(startedAt).toISOString(),
  };
}

export async function runLocalAgentBenchmark({
  models,
  suite,
  baseUrl = 'http://127.0.0.1:11434/v1',
  apiKey = '',
  timeoutMs = 120_000,
  repeat = 1,
  outputFile = null,
  keepWorkspaces = false,
  workspaceParent = os.tmpdir(),
  createAdapters = createModelAdapters,
  createAgent = createOrchestrator,
  verify = null,
  onProgress = () => {},
  clock = () => Date.now(),
} = {}) {
  const safeSuite = validateBenchmarkSuite(suite);
  const modelList = parseModelList(models);
  const endpoint = validateLocalModelBaseUrl(baseUrl);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 600_000) {
    throw new RangeError('timeoutMs must be between 1000 and 600000');
  }
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 5) {
    throw new RangeError('repeat must be between 1 and 5');
  }
  if (typeof createAdapters !== 'function' || typeof createAgent !== 'function') {
    throw new TypeError('createAdapters and createAgent must be functions');
  }

  const rows = [];
  const totalRuns = modelList.length * safeSuite.tasks.length * repeat;
  let completed = 0;
  for (const model of modelList) {
    for (const task of safeSuite.tasks) {
      for (let repeatIndex = 1; repeatIndex <= repeat; repeatIndex += 1) {
        const startedAt = clock();
        const workspace = fs.mkdtempSync(path.join(workspaceParent, 'kiln-local-agent-bench-'));
        const events = [];
        let run = null;
        let error = null;
        try {
          writeFixture(workspace, task.files);
          const adapters = createAdapters({
            root: workspace,
            mode: 'local',
            timeoutMs,
            env: {
              KILN_LOCAL_MODEL_BASE_URL: endpoint,
              KILN_LOCAL_FAST_MODEL: model,
              KILN_LOCAL_STRONG_MODEL: model,
              ...(apiKey ? { KILN_LOCAL_API_KEY: apiKey } : {}),
            },
          });
          const verification = verify || (async () => runVerification({
            root: workspace,
            stages: [{
              name: 'benchmark-tests',
              command: process.execPath,
              args: ['--test', task.testFile],
              shell: false,
              timeoutMs: task.verifyTimeoutMs,
            }],
          }));
          const agent = createAgent({
            root: workspace,
            planner: adapters.planner,
            builder: adapters.builder,
            debugger: adapters.debugger,
            verify: verification,
            effort: task.effort,
            maxAttempts: task.maxAttempts,
            maxModelCalls: task.maxModelCalls,
            maxReplans: 1,
            uiQaEnabled: false,
            onEvent: (event) => { if (event?.type === 'model') events.push(event); },
          });
          run = await agent.run(task.brief);
        } catch (caught) {
          error = caught instanceof Error ? caught.message : String(caught);
        }
        const durationMs = Math.max(0, clock() - startedAt);
        const row = resultRow({
          model, task, repeat: repeatIndex, startedAt, durationMs, run, events, error,
          workspace, keepWorkspaces,
        });
        rows.push(row);
        completed += 1;
        try { onProgress({ completed, totalRuns, row }); } catch { /* progress output is non-critical */ }
        if (!keepWorkspaces) {
          try { fs.rmSync(workspace, { recursive: true, force: true }); } catch { /* preserve the benchmark result */ }
        }
      }
    }
  }

  const report = {
    schemaVersion: 1,
    benchmark: 'kiln-local-agent',
    createdAt: new Date(clock()).toISOString(),
    runtime: { node: process.version, platform: process.platform, arch: process.arch },
    inference: { mode: 'local', baseUrl: endpoint, hostedFallback: false },
    configuration: { models: modelList, tasks: safeSuite.tasks.map((task) => task.id), repeat, timeoutMs },
    summary: summarizeBenchmarkRows(rows),
    results: rows,
  };
  if (outputFile) {
    const target = path.resolve(outputFile);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, target);
  }
  return report;
}
