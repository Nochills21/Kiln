import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Per-task pipeline telemetry and privacy-scrubbed trajectory export.
 *
 * Records live in local JSONL under `.kiln/`; they are runtime evidence, not
 * project source. The store keeps a bounded in-memory view, summarizes cost and
 * cache efficiency, and can export OpenAI-style chat trajectories after
 * removing credentials, email addresses and home-directory names.
 */

const DEFAULT_FILE = '.kiln/telemetry/pipeline.jsonl';
const DEFAULT_MAX_RECORDS = 5_000;
const DEFAULT_MAX_TEXT = 12_000;
const REDACTED_KEY = /^(authorization|cookie|set-cookie|api[_-]?key|secret|password|passwd|token|access[_-]?token|refresh[_-]?token)$/i;

const SECRET_PATTERNS = [
  [/\bsk-(?:live|test|proj)-[A-Za-z0-9_-]{12,}\b/g, '[redacted-key]'],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[redacted-key]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, '[redacted-token]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[redacted-token]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[redacted-token]'],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, '[redacted-key]'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted-token]'],
  [/\b(?:api[_-]?key|access[_-]?token|secret|password)\s*[:=]\s*["']?[^"'\s,;]{8,}/gi, '[redacted-secret]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted-private-key]'],
  [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email]'],
  [/\b(?:C:\\Users\\|\/Users\/|\/home\/)[^\\/\s"']+/g, '<home>'],
  [/\b(?:password|passwd|secret)\s*[:=]\s*\S+/gi, '[redacted-secret]'],
];

function clean(value, limit = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function finite(value, fallback = 0) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

function nonNegative(value) {
  return Math.max(0, finite(value));
}

function integer(value) {
  return Math.max(0, Math.trunc(finite(value)));
}

function scrubText(value, max = DEFAULT_MAX_TEXT) {
  let text = String(value ?? '');
  if (text.length > max) text = `${text.slice(0, max)}… [truncated]`;
  for (const [pattern, replacement] of SECRET_PATTERNS) text = text.replace(pattern, replacement);
  return text;
}

export function scrubTelemetry(value, { maxText = DEFAULT_MAX_TEXT, depth = 0 } = {}) {
  if (value == null) return value;
  if (typeof value === 'string') return scrubText(value, maxText);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= 6) return '[depth]';
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((entry) => scrubTelemetry(entry, { maxText, depth: depth + 1 }));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if (REDACTED_KEY.test(key)) {
        out[key] = '[redacted]';
        continue;
      }
      out[key] = scrubTelemetry(entry, { maxText, depth: depth + 1 });
    }
    return out;
  }
  return scrubText(value, maxText);
}

export const scrubTextForExport = scrubText;

function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return null;
  return messages
    .filter((entry) => entry && typeof entry === 'object')
    .slice(0, 40)
    .map((entry) => ({
      role: ['system', 'user', 'assistant', 'tool'].includes(String(entry.role)) ? String(entry.role) : 'user',
      content: String(entry.content ?? entry.text ?? ''),
    }));
}

function normalizeRecord(input = {}) {
  if (typeof input !== 'object' || input === null) throw new Error('telemetry record must be an object');
  const qa = input.qa && typeof input.qa === 'object' ? input.qa : {};
  const cache = input.cache && typeof input.cache === 'object' ? input.cache : {};
  const id = clean(input.id || input.recordId || `task_${crypto.randomBytes(6).toString('hex')}`, 120);
  const startedAt = clean(input.startedAt || input.startTime || input.at || '', 40);
  const endedAt = clean(input.endedAt || input.endTime || input.at || '', 40);
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  const durationMs = Number.isFinite(Number(input.durationMs ?? input.duration ?? input.ms))
    ? nonNegative(input.durationMs ?? input.duration ?? input.ms)
    : Number.isFinite(start) && Number.isFinite(end)
      ? Math.max(0, end - start)
      : 0;
  const cacheHits = integer(
    input.cacheHits ?? cache.hits ?? (input.cacheHit === true ? 1 : 0),
  );
  const cacheMisses = integer(
    input.cacheMisses ?? cache.misses ?? (input.cacheHit === false ? 1 : 0),
  );
  const inputTokens = integer(input.inputTokens ?? input.promptTokens ?? input.tokensIn ?? input.tokens?.input);
  const outputTokens = integer(
    input.outputTokens ?? input.completionTokens ?? input.tokensOut ?? input.tokens?.output,
  );
  const totalTokens = integer(input.totalTokens ?? input.tokens?.total ?? inputTokens + outputTokens);
  const qaScore = Number.isFinite(Number(input.qaScore ?? qa.score))
    ? Number(input.qaScore ?? qa.score)
    : null;
  const messages = normalizeMessages(input.messages);
  const prompt = scrubText(
    input.prompt ?? input.input ?? input.userMessage ?? messages?.find((entry) => entry.role === 'user')?.content ?? '',
  );
  const completion = scrubText(
    input.completion ?? input.output ?? input.answer ?? messages?.find((entry) => entry.role === 'assistant')?.content ?? '',
  );
  return {
    id,
    runId: clean(input.runId || input.sessionId || input.session || '', 120),
    sessionId: clean(input.sessionId || input.session || '', 120),
    taskId: clean(input.taskId || input.task || input.name || input.subtaskId || '', 200),
    phase: clean(input.phase || input.stage || '', 80),
    route: clean(input.route || '/', 240),
    agent: clean(input.agent || input.role || '', 120),
    model: clean(input.model || input.modelId || input.provider || '', 160),
    startedAt,
    endedAt,
    at: clean(input.at || endedAt || startedAt || new Date().toISOString(), 40),
    durationMs: Math.round(durationMs),
    inputTokens,
    outputTokens,
    totalTokens,
    costUsd: Math.round(nonNegative(input.costUsd ?? input.cost ?? input.priceUsd) * 1_000_000) / 1_000_000,
    cacheHit: input.cacheHit === true || cacheHits > 0,
    cacheHits,
    cacheMisses,
    attempts: integer(input.attempts ?? input.attempt),
    success: typeof input.success === 'boolean' ? input.success : input.error ? false : null,
    error: clean(input.error || input.failure || '', 1_200),
    qaScore,
    qaStatus: clean(input.qaStatus || qa.status || '', 60),
    files: Array.isArray(input.files) ? input.files.map((file) => clean(file, 300)).filter(Boolean).slice(0, 40) : [],
    tags: Array.isArray(input.tags) ? input.tags.map((tag) => clean(tag, 60)).filter(Boolean).slice(0, 20) : [],
    prompt,
    completion,
    messages,
    metadata: input.metadata && typeof input.metadata === 'object' ? scrubTelemetry(input.metadata) : {},
  };
}

function recordKey(record) {
  return `${record.id}|${record.taskId}|${record.phase}`;
}

export class PipelineTelemetryStore {
  constructor(options = {}) {
    if (typeof options === 'string') options = { file: options };
    const root = options.cwd || options.root || process.cwd();
    this.root = path.resolve(root);
    this.file = path.resolve(this.root, options.file || options.path || DEFAULT_FILE);
    this.maxRecords = Math.max(1, Math.trunc(Number(options.maxRecords) || DEFAULT_MAX_RECORDS));
    this.maxText = Math.max(500, Number(options.maxText) || DEFAULT_MAX_TEXT);
    this.now = options.now || (() => new Date());
    this.records = [];
    this.loaded = false;
  }

  get path() {
    return this.file;
  }

  ensureLoaded() {
    if (this.loaded) return this;
    this.loaded = true;
    let text = '';
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch {
      return this;
    }
    const records = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed && typeof parsed === 'object') records.push(parsed);
      } catch {
        // A corrupt line must not make the rest unreadable.
      }
    }
    this.records = records.slice(-this.maxRecords);
    return this;
  }

  reload() {
    this.loaded = false;
    return this.ensureLoaded();
  }

  read() {
    this.ensureLoaded();
    return this.records.map((entry) => ({ ...entry, metadata: { ...(entry.metadata || {}) } }));
  }

  all() {
    return this.read();
  }

  get size() {
    this.ensureLoaded();
    return this.records.length;
  }

  append(input) {
    const record = normalizeRecord(input);
    this.ensureLoaded();
    const existing = this.records.findIndex((entry) => recordKey(entry) === recordKey(record));
    if (existing >= 0) this.records[existing] = record;
    else this.records.push(record);
    if (this.records.length > this.maxRecords) this.records = this.records.slice(-this.maxRecords);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, `${JSON.stringify(record)}\n`, 'utf8');
    if (this.records.length >= this.maxRecords) this.rewrite();
    return { ...record };
  }

  record(input) {
    return this.append(input);
  }

  recordTask(input) {
    return this.append(input);
  }

  log(input) {
    return this.append(input);
  }

  rewrite() {
    this.ensureLoaded();
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const body = this.records.map((entry) => JSON.stringify(entry)).join('\n');
    const temporary = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temporary, body ? `${body}\n` : '', 'utf8');
    try {
      fs.renameSync(temporary, this.file);
    } catch {
      fs.writeFileSync(this.file, body ? `${body}\n` : '', 'utf8');
      try {
        fs.rmSync(temporary, { force: true });
      } catch {
        // best-effort cleanup
      }
    }
    return this;
  }

  clear() {
    this.records = [];
    this.loaded = true;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, '', 'utf8');
    return this;
  }

  filtered({ runId, sessionId, phase, since, until } = {}) {
    const sinceMs = since ? Date.parse(since) : null;
    const untilMs = until ? Date.parse(until) : null;
    return this.read().filter((record) => {
      if (runId && record.runId !== runId) return false;
      if (sessionId && record.sessionId !== sessionId) return false;
      if (phase && record.phase !== phase) return false;
      const at = Date.parse(record.at);
      if (sinceMs != null && Number.isFinite(at) && at < sinceMs) return false;
      if (untilMs != null && Number.isFinite(at) && at > untilMs) return false;
      return true;
    });
  }

  getSummary(options = {}) {
    return this.summary(options);
  }

  aggregate(options = {}) {
    return this.summary(options);
  }

  entries() {
    return this.read();
  }

  summary(options = {}) {
    const records = this.filtered(options);
    const totalCost = records.reduce((sum, record) => sum + (record.costUsd || 0), 0);
    const inputTokens = records.reduce((sum, record) => sum + (record.inputTokens || 0), 0);
    const outputTokens = records.reduce((sum, record) => sum + (record.outputTokens || 0), 0);
    const cacheHits = records.reduce((sum, record) => sum + (record.cacheHits || 0), 0);
    const cacheMisses = records.reduce((sum, record) => sum + (record.cacheMisses || 0), 0);
    const qaScores = records.map((record) => record.qaScore).filter((score) => Number.isFinite(score));
    const qaPassed = records.filter((record) => {
      const status = String(record.qaStatus || '').toLowerCase();
      return status === 'passed' || status === 'pass' || status === 'ok' || (Number.isFinite(record.qaScore) && record.qaScore >= 7);
    }).length;
    const withSuccess = records.filter((record) => typeof record.success === 'boolean');
    const byPhase = {};
    for (const record of records) {
      const key = record.phase || 'unknown';
      const bucket = byPhase[key] || {
        tasks: 0,
        costUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheHits: 0,
        cacheMisses: 0,
        qaScores: [],
      };
      bucket.tasks += 1;
      bucket.costUsd += record.costUsd || 0;
      bucket.inputTokens += record.inputTokens || 0;
      bucket.outputTokens += record.outputTokens || 0;
      bucket.cacheHits += record.cacheHits || 0;
      bucket.cacheMisses += record.cacheMisses || 0;
      if (Number.isFinite(record.qaScore)) bucket.qaScores.push(record.qaScore);
      byPhase[key] = bucket;
    }
    for (const bucket of Object.values(byPhase)) {
      bucket.costUsd = Math.round(bucket.costUsd * 1_000_000) / 1_000_000;
      bucket.averageQaScore = bucket.qaScores.length
        ? Math.round((bucket.qaScores.reduce((sum, score) => sum + score, 0) / bucket.qaScores.length) * 100) / 100
        : null;
      delete bucket.qaScores;
    }
    const cacheLookups = cacheHits + cacheMisses;
    return {
      tasks: records.length,
      totalCostUsd: Math.round(totalCost * 1_000_000) / 1_000_000,
      averageCostUsd: records.length ? Math.round((totalCost / records.length) * 1_000_000) / 1_000_000 : 0,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      cacheHits,
      cacheMisses,
      cacheHitRate: cacheLookups ? Math.round((cacheHits / cacheLookups) * 10_000) / 10_000 : 0,
      averageQaScore: qaScores.length
        ? Math.round((qaScores.reduce((sum, score) => sum + score, 0) / qaScores.length) * 100) / 100
        : null,
      qaPassRate: records.length ? Math.round((qaPassed / records.length) * 10_000) / 10_000 : 0,
      successRate: withSuccess.length
        ? Math.round((withSuccess.filter((record) => record.success).length / withSuccess.length) * 10_000) / 10_000
        : null,
      byPhase,
      dropped: 0,
    };
  }

  trajectories(options = {}) {
    const records = this.filtered(options);
    return records.map((record) => {
      const messages = record.messages?.length
        ? record.messages
        : [
            ...(record.prompt ? [{ role: 'user', content: record.prompt }] : []),
            ...(record.completion ? [{ role: 'assistant', content: record.completion }] : []),
          ];
      return {
        id: record.id,
        messages,
        metadata: {
          taskId: record.taskId,
          runId: record.runId,
          sessionId: record.sessionId,
          phase: record.phase,
          route: record.route,
          agent: record.agent,
          model: record.model,
          durationMs: record.durationMs,
          inputTokens: record.inputTokens,
          outputTokens: record.outputTokens,
          totalTokens: record.totalTokens,
          costUsd: record.costUsd,
          cacheHit: record.cacheHit,
          cacheHits: record.cacheHits,
          cacheMisses: record.cacheMisses,
          qaScore: record.qaScore,
          qaStatus: record.qaStatus,
          success: record.success,
          attempts: record.attempts,
          files: record.files,
          tags: record.tags,
          ...(record.metadata || {}),
        },
      };
    });
  }

  exportJSONL(target, options = {}) {
    const trajectories = this.trajectories(options);
    const scrub = options.scrub !== false;
    const body = trajectories
      .map((entry) => JSON.stringify(scrub ? scrubTelemetry(entry, { maxText: this.maxText }) : entry))
      .join('\n');
    const jsonl = body ? `${body}\n` : '';
    if (!target) return jsonl;
    const file = path.resolve(this.root, target);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, jsonl, 'utf8');
    return {
      path: file,
      records: trajectories.length,
      bytes: Buffer.byteLength(jsonl),
      jsonl,
    };
  }

  exportTrajectories(target, options = {}) {
    return this.exportJSONL(target, options);
  }

  exportTrainingData(target, options = {}) {
    return this.exportJSONL(target, options);
  }

  exportTrainingJSONL(target, options = {}) {
    return this.exportJSONL(target, options);
  }

  exportScrubbed(target, options = {}) {
    return this.exportJSONL(target, { ...options, scrub: true });
  }

  exportScrubbedJSONL(target, options = {}) {
    return this.exportJSONL(target, { ...options, scrub: true });
  }
}

export function createPipelineTelemetryStore(options = {}) {
  return new PipelineTelemetryStore(options);
}

export default PipelineTelemetryStore;
