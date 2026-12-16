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
function isDiagnosticCode(token) {
  const value = String(token || '').toLowerCase();
  if (value.startsWith('ts')) {
    const digits = value.slice(2);
    return digits.length >= 3 && [...digits].every((character) => character >= '0' && character <= '9');
  }
  return value.endsWith('_error') || value.endsWith('_failed')
    || (value.startsWith('e') && value.length > 2 && [...value.slice(1)].every((character) => /[a-z_0-9]/.test(character)));
}

function tokenWeight(token, documentFrequency, documentCount) {
  const idf = Math.log(1 + ((documentCount + 1) / (documentFrequency + 1)));
  const codeBoost = isDiagnosticCode(token) ? 2.5 : 1;
  const pathDiscount = token.includes('/') || ['.mjs', '.js', '.ts', '.tsx', '.jsx', '.json'].some((extension) => token.endsWith(extension)) ? 0.65 : 1;
  return idf * codeBoost * pathDiscount;
}

export function scoreLessonCandidates(queryTokens = [], lessons = [], events = [], now = Date.now()) {
  const query = [...new Set(queryTokens.map((token) => normalize(token)).filter(Boolean))];
  if (!query.length) return [];
  const frequencies = new Map();
  for (const lesson of lessons) {
    for (const token of new Set(lesson.signatureTokens || [])) frequencies.set(token, (frequencies.get(token) || 0) + 1);
  }
  const totalWeight = query.reduce((sum, token) => sum + tokenWeight(token, frequencies.get(token) || 0, lessons.length), 0);
  return lessons.map((record) => {
    const lessonTokens = new Set(record.signatureTokens || []);
    let matchedWeight = 0;
    let lessonWeight = 0;
    for (const token of lessonTokens) {
      lessonWeight += tokenWeight(token, frequencies.get(token) || 0, lessons.length);
      if (query.includes(token)) matchedWeight += tokenWeight(token, frequencies.get(token) || 0, lessons.length);
    }
    const recall = totalWeight ? matchedWeight / totalWeight : 0;
    const precision = lessonWeight ? matchedWeight / lessonWeight : 0;
    const lexical = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
    const queryCodes = query.filter((token) => /^(?:ts\\d{3,}|e[a-z_]+\\d*|[a-z]+_error|[a-z]+_failed)$/i.test(token));
    const lessonCodes = [...lessonTokens].filter((token) => /^(?:ts\\d{3,}|e[a-z_]+\\d*|[a-z]+_error|[a-z]+_failed)$/i.test(token));
    const codeConflict = queryCodes.length && lessonCodes.length && !queryCodes.some((token) => lessonCodes.includes(token));
    const codeBoost = queryCodes.length && queryCodes.some((token) => lessonCodes.includes(token)) ? 0.12 : 0;
    const feedback = feedbackSummary(events, record.id);
    const feedbackCount = feedback.helpful + feedback.harmful;
    const posteriorHelpful = (feedback.helpful + 1) / (feedbackCount + 2);
    const feedbackConfidence = feedbackCount / (feedbackCount + 4);
    const feedbackAdjustment = (posteriorHelpful - 0.5) * 0.3 * feedbackConfidence;
    const ageDays = Math.max(0, (now - Date.parse(record.at)) / DAY_MS || 0);
    const ageFactor = ageDays <= 90 ? 1 : Math.max(0.65, 1 - ((ageDays - 90) / 730));
    const score = Math.max(0, Math.min(1, (lexical + codeBoost - (codeConflict ? 0.25 : 0)) * ageFactor + feedbackAdjustment));
    return {
      ...record,
      score: Math.round(score * 1000) / 1000,
      lexicalScore: Math.round(lexical * 1000) / 1000,
      rawScore: Math.round(lexical * 1000) / 1000,
      ageDays: Math.floor(ageDays),
      ageFactor: Math.round(ageFactor * 1000) / 1000,
      codeConflict: Boolean(codeConflict),
      feedback,
      feedbackAdjustment: Math.round(feedbackAdjustment * 1000) / 1000,
    };
  }).sort((a, b) => b.score - a.score || String(b.at).localeCompare(String(a.at)));
}

export function evaluateLessonRetrieval({ lessons = [], cases = [], k = 3, thresholds = [0.2, 0.25, 0.3, 0.4, 0.5], now = Date.now() } = {}) {
  if (!Array.isArray(lessons) || !Array.isArray(cases)) throw new TypeError('lessons and cases must be arrays');
  const rows = [];
  for (const threshold of thresholds) {
    let relevantRetrieved = 0;
    let retrieved = 0;
    let relevantTotal = 0;
    let reciprocalRank = 0;
    let falsePositiveCases = 0;
    for (const item of cases) {
      const expected = new Set(item.relevantIds || []);
      relevantTotal += expected.size;
      const matches = scoreLessonCandidates(item.tokens || [], lessons, item.feedback || [], now)
        .filter((entry) => entry.score >= threshold).slice(0, Math.max(1, Math.min(10, k)));
      retrieved += matches.length;
      const rank = matches.findIndex((entry) => expected.has(entry.id));
      if (rank >= 0) reciprocalRank += 1 / (rank + 1);
      const hits = matches.filter((entry) => expected.has(entry.id)).length;
      relevantRetrieved += hits;
      if (matches.length && hits === 0) falsePositiveCases += 1;
    }
    const precision = retrieved ? relevantRetrieved / retrieved : 0;
    const recall = relevantTotal ? relevantRetrieved / relevantTotal : 0;
    const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
    rows.push({
      threshold,
      precision: Number(precision.toFixed(3)),
      recall: Number(recall.toFixed(3)),
      f1: Number(f1.toFixed(3)),
      mrr: cases.length ? Number((reciprocalRank / cases.length).toFixed(3)) : 0,
      falsePositiveCases,
      retrieved,
      relevant: relevantTotal,
    });
  }
  return {
    cases: cases.length,
    lessons: lessons.length,
    k,
    thresholds: rows,
    recommendation: [...rows].sort((a, b) => b.f1 - a.f1 || b.precision - a.precision || a.threshold - b.threshold)[0] || null,
    note: 'Threshold recommendation is diagnostic only; it must be validated on a separate holdout before changing production defaults.',
  };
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
    recall({ diagnostics, tokens, limit = 3, minimumScore } = {}) {
      const queryTokens = tokens || signatureTokens(diagnostics);
      if (!queryTokens.length) return [];
      const state = load();
      const events = feedbackEvents();
      const now = Date.now();
      const threshold = Number.isFinite(minimumScore)
        ? Math.max(0, Math.min(1, minimumScore))
        : RECALL_MIN_SCORE;
      return scoreLessonCandidates(
        queryTokens,
        state.active.filter((record) => validAttestation(record.verification)),
        events,
        now,
      ).filter((record) => record.score >= threshold)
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
