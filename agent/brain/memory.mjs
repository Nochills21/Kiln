import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULT_DIR = path.join('.kiln', 'brain');
const FILE_NAME = 'lessons.jsonl';
const FEEDBACK_NAME = 'lesson-feedback.jsonl';
const MAX_PATCH_CHARS = 6_000;
const MAX_MESSAGE_CHARS = 400;
const MAX_LEDGER_BYTES = 20 * 1024 * 1024;
const MAX_FEEDBACK_BYTES = 5 * 1024 * 1024;
const MAX_FEEDBACK_EVENTS = 10_000;
const RECALL_MIN_SCORE = 0.25;
const DAY_MS = 86_400_000;

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}
function normalize(value) {
  return String(value ?? '').toLowerCase().replace(/\b\d{4,}\b/g, '<n>').replace(/\s+/g, ' ').trim();
}
function boundedString(value, max, fallback = '') {
  return String(value ?? fallback).replace(/\u0000/g, '').trim().slice(0, max);
}
export function signatureTokens(diagnostics = []) {
  const parts = [];
  for (const entry of Array.isArray(diagnostics) ? diagnostics : []) {
    if (!entry) continue;
    parts.push(String(entry.code || 'ERROR'));
    if (entry.file) parts.push(String(entry.file));
    if (entry.message) parts.push(String(entry.message).slice(0, MAX_MESSAGE_CHARS));
  }
  return [...new Set(normalize(parts.join(' ')).match(/[a-z0-9_@./-]+/g) || [])].slice(0, 40);
}
export function signatureKey(diagnostics = []) {
  return signatureTokens(diagnostics).sort().join('|').slice(0, 400);
}
function overlapScore(queryTokens, lessonTokens) {
  if (!queryTokens.length || !lessonTokens.length) return 0;
  const left = new Set(queryTokens);
  const right = new Set(lessonTokens);
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / Math.min(left.size, right.size);
}
function assertSafeTarget(file) {
  const absolute = path.resolve(file);
  const root = path.parse(absolute).root;
  let current = root;
  for (const segment of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    let stat;
    try { stat = fs.lstatSync(current); }
    catch (error) {
      if (error?.code === 'ENOENT') break;
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error(`refusing symlink in lesson-store path: ${current}`);
    const isLeaf = current === absolute;
    if (isLeaf ? !stat.isFile() : !stat.isDirectory()) {
      throw new Error(`unsafe lesson-store path component: ${current}`);
    }
  }
}

function readJsonl(file, maxBytes) {
  if (!fs.existsSync(file)) return { records: [], corrupt: 0, oversized: false };
  try {
    assertSafeTarget(file);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > maxBytes) return { records: [], corrupt: 1, oversized: true };
    const records = [];
    let corrupt = 0;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed && typeof parsed === 'object' && typeof parsed.id === 'string') records.push(parsed);
        else corrupt += 1;
      } catch { corrupt += 1; }
    }
    return { records, corrupt, oversized: false };
  } catch { return { records: [], corrupt: 1, oversized: false }; }
}
function validAttestation(value) {
  return value?.ok === true && value?.acceptancePassed === true
    && value?.uiPassed === true && value?.source === 'kiln-orchestrator';
}
function feedbackSummary(events, id) {
  const matches = events.filter((event) => event.lessonId === id);
  return {
    helpful: matches.filter((event) => event.outcome === 'helpful').length,
    harmful: matches.filter((event) => event.outcome === 'harmful').length,
    neutral: matches.filter((event) => event.outcome === 'neutral').length,
  };
}

export function createLessonStore({ root = '.', dir = DEFAULT_DIR, file, feedbackFile } = {}) {
  const filePath = file ? path.resolve(file) : path.join(path.resolve(root), dir, FILE_NAME);
  const feedbackPath = feedbackFile ? path.resolve(feedbackFile) : path.join(path.dirname(filePath), FEEDBACK_NAME);
  function load() {
    const { records, corrupt, oversized } = readJsonl(filePath, MAX_LEDGER_BYTES);
    const superseded = new Set(records.map((record) => record.supersedes).filter(Boolean));
    return { records, corrupt, oversized, superseded, active: records.filter((record) => record.kind !== 'feedback' && !superseded.has(record.id)) };
  }
  function feedbackEvents() {
    return readJsonl(feedbackPath, MAX_FEEDBACK_BYTES).records
      .filter((event) => event.kind === 'feedback' && typeof event.lessonId === 'string'
        && ['helpful', 'harmful', 'neutral'].includes(event.outcome)).slice(-MAX_FEEDBACK_EVENTS);
  }
  return {
    file: filePath,
    feedbackFile: feedbackPath,
    all() { return load().records; },
    stats() {
      const state = load();
      return { total: state.records.length, active: state.active.length, superseded: state.superseded.size,
        corrupt: state.corrupt, feedbackEvents: feedbackEvents().length, oversized: state.oversized === true };
    },
    record(lesson = {}) {
      if (!validAttestation(lesson.verification)) throw new Error('lesson rejected: missing successful Kiln verification attestation');
      const diagnostics = Array.isArray(lesson.diagnostics) ? lesson.diagnostics : [];
      const tokens = Array.isArray(lesson.signatureTokens)
        ? lesson.signatureTokens.map((token) => boundedString(token, 80)).filter(Boolean).slice(0, 40)
        : signatureTokens(diagnostics);
      const key = boundedString(lesson.signatureKey || tokens.slice().sort().join('|'), 400);
      if (!key) throw new Error('a lesson needs a failure signature');
      const state = load();
      if (state.oversized) throw new Error('lesson ledger exceeds the safety size limit');
      const previous = state.active.filter((record) => record.signatureKey === key)
        .sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
      const at = new Date().toISOString();
      const record = {
        id: hash(`${key}\n${lesson.runId || ''}\n${at}\n${lesson.patch || ''}`).slice(0, 20),
        kind: 'lesson', schemaVersion: 2, at, signatureKey: key, signatureTokens: tokens,
        rootCause: boundedString(lesson.rootCause, 600, 'unknown cause'),
        fixPattern: boundedString(lesson.fixPattern, 800, 'unknown fix'),
        files: Array.isArray(lesson.files) ? [...new Set(lesson.files.map((file) => boundedString(file, 240)).filter(Boolean))].slice(0, 20) : [],
        patch: boundedString(lesson.patch, MAX_PATCH_CHARS),
        patchDigest: hash(String(lesson.patch || '')),
        versions: lesson.versions && typeof lesson.versions === 'object' ? lesson.versions : {},
        verification: { source: 'kiln-orchestrator', ok: true, acceptancePassed: true, uiPassed: true },
        runId: boundedString(lesson.runId, 100) || null, supersedes: previous ? previous.id : null,
      };
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      assertSafeTarget(filePath);
      if (fs.existsSync(filePath)) fs.chmodSync(filePath, 0o600);
      const line = `${JSON.stringify(record)}\n`;
      if (Buffer.byteLength(line) + (fs.existsSync(filePath) ? fs.statSync(filePath).size : 0) > MAX_LEDGER_BYTES) {
        throw new Error('lesson ledger size limit reached');
      }
      fs.appendFileSync(filePath, line, { mode: 0o600 });
      return record;
    },
    feedback(id, { outcome, reason = '' } = {}) {
      if (!['helpful', 'harmful', 'neutral'].includes(outcome)) throw new Error('feedback outcome must be helpful, harmful or neutral');
      const lesson = load().active.find((entry) => entry.id === id);
      if (!lesson) throw new Error('cannot rate an unknown or superseded lesson');
      const events = feedbackEvents();
      if (events.length >= MAX_FEEDBACK_EVENTS) throw new Error('lesson feedback retention limit reached');
      const event = { id: hash(`${id}\n${outcome}\n${Date.now()}\n${events.length}`).slice(0, 20),
        kind: 'feedback', lessonId: id, outcome, reason: boundedString(reason, 240), at: new Date().toISOString() };
      fs.mkdirSync(path.dirname(feedbackPath), { recursive: true });
      assertSafeTarget(feedbackPath);
      if (fs.existsSync(feedbackPath)) fs.chmodSync(feedbackPath, 0o600);
      const line = `${JSON.stringify(event)}\n`;
      if (Buffer.byteLength(line) + (fs.existsSync(feedbackPath) ? fs.statSync(feedbackPath).size : 0) > MAX_FEEDBACK_BYTES) {
        throw new Error('lesson feedback ledger size limit reached');
      }
      fs.appendFileSync(feedbackPath, line, { mode: 0o600 });
      return event;
    },
    recall({ diagnostics, tokens, limit = 3 } = {}) {
      const queryTokens = tokens || signatureTokens(diagnostics);
      if (!queryTokens.length) return [];
      const state = load();
      const events = feedbackEvents();
      const now = Date.now();
      return state.active.filter((record) => validAttestation(record.verification)).map((record) => {
        const rawScore = overlapScore(queryTokens, record.signatureTokens || []);
        const feedback = feedbackSummary(events, record.id);
        const helpfulBoost = Math.min(0.15, feedback.helpful * 0.05);
        const harmfulPenalty = Math.min(0.75, feedback.harmful * 0.25);
        const ageDays = Math.max(0, (now - Date.parse(record.at)) / DAY_MS || 0);
        const ageFactor = ageDays <= 90 ? 1 : Math.max(0.65, 1 - ((ageDays - 90) / 730));
        const score = Math.max(0, Math.min(1, rawScore * ageFactor + helpfulBoost - harmfulPenalty));
        return { ...record, score: Math.round(score * 100) / 100, rawScore: Math.round(rawScore * 100) / 100,
          ageDays: Math.floor(ageDays), feedback };
      }).filter((record) => record.score >= RECALL_MIN_SCORE)
        .sort((a, b) => b.score - a.score || String(b.at).localeCompare(String(a.at)))
        .slice(0, Math.max(1, Math.min(10, Number.isInteger(limit) ? limit : 3)));
    },
    isSuperseded(id) { return load().superseded.has(id); },
  };
}

export function lessonFromRun({ diagnostics = [], files = [], patch = '', runId, verification } = {}) {
  if (!validAttestation(verification)) throw new Error('cannot derive a lesson without successful verification, acceptance and UI gates');
  const first = diagnostics[0] || {};
  const code = first.code || 'VERIFIED_FIX';
  const where = first.file ? ` in ${first.file}` : '';
  const message = boundedString(first.message, 300).replace(/\s+/g, ' ');
  const targets = [...new Set(files.map((file) => boundedString(file, 240)).filter(Boolean))].slice(0, 8);
  return {
    diagnostics, runId, rootCause: message ? `${code}${where}: ${message}` : `${code}${where}`,
    fixPattern: targets.length ? `Apply the verified patch to ${targets.join(', ')}; it cleared ${code}${where}.`
      : `Apply the verified patch; it cleared ${code}${where}.`,
    files: targets, patch, verification,
  };
}

export function lessonPrompt(matches = [], { maxChars = 4_000 } = {}) {
  if (!Array.isArray(matches) || !matches.length) return '';
  const lines = matches.slice(0, 4).map((match) => {
    const files = match.files?.length ? `\n  Files: ${match.files.join(', ')}` : '';
    const feedback = match.feedback ? `\n  Prior reuse: ${match.feedback.helpful} helpful, ${match.feedback.harmful} harmful` : '';
    return `- ${match.rootCause}\n  Verified fix pattern: ${match.fixPattern}${files}\n  Signature match: ${Math.round((match.score || 0) * 100)}%${feedback}`;
  });
  return `Past verified outcomes (reference only; inspect current evidence and verify independently):\n${lines.join('\n')}`.slice(0, Math.max(300, Math.min(8_000, maxChars)));
}
