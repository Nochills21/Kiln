import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Verified-lesson memory with belief revision.
 *
 * A lesson is stored only after the project's verification passed with the fix
 * applied. Recall is by failure signature, not by embedding, so a lesson about
 * `TS2322 in src/App.tsx` is never offered for an unrelated `TS2322` elsewhere
 * unless the file or message also matches.
 *
 * The store is append-only JSONL under `.kiln/`, matching the project's other
 * local runtime state (failures, snapshots, curriculum). When a newer verified
 * fix covers the same signature, it supersedes the older one: the older record
 * stays on disk as evidence, but recall stops serving it. That is the belief
 * revision the old agent lacked.
 */

const DEFAULT_DIR = path.join('.kiln', 'brain');
const FILE_NAME = 'lessons.jsonl';
const MAX_PATCH_CHARS = 6_000;
const MAX_MESSAGE_CHARS = 400;
const RECALL_MIN_SCORE = 0.25;

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function normalize(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/\b\d{4,}\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim();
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

function readRecords(file) {
  if (!fs.existsSync(file)) return { records: [], corrupt: 0 };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { records: [], corrupt: 0 };
  }
  const records = [];
  let corrupt = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && parsed.id) records.push(parsed);
      else corrupt += 1;
    } catch {
      corrupt += 1;
    }
  }
  return { records, corrupt };
}

/**
 * Create a lesson store rooted at `root`. `dir` is relative to the project so
 * the store travels with the workspace instead of a developer's home folder.
 */
export function createLessonStore({ root = '.', dir = DEFAULT_DIR, file } = {}) {
  const absoluteRoot = path.resolve(root);
  const filePath = file ? path.resolve(file) : path.join(absoluteRoot, dir, FILE_NAME);

  function load({ persist = false } = {}) {
    const { records, corrupt } = readRecords(filePath);
    if (persist) fs.mkdirSync(path.dirname(filePath), { recursive: true });
    // A lesson is superseded when a later record names it in `supersedes`.
    const superseded = new Set(records.map((record) => record.supersedes).filter(Boolean));
    return {
      records,
      corrupt,
      active: records.filter((record) => !superseded.has(record.id)),
      superseded,
    };
  }

  const store = {
    file: filePath,
    all() {
      return load().records;
    },
    stats() {
      const { records, corrupt, active, superseded } = load();
      return { total: records.length, active: active.length, superseded: superseded.size, corrupt };
    },

    /**
     * Record a lesson that verification has already confirmed. `verified`
     * defaults to true only when a verification summary is supplied.
     */
    record(lesson = {}) {
      const diagnostics = Array.isArray(lesson.diagnostics) ? lesson.diagnostics : [];
      const tokens = lesson.signatureTokens || signatureTokens(diagnostics);
      const key = lesson.signatureKey || tokens.slice().sort().join('|').slice(0, 400);
      if (!key) throw new Error('a lesson needs a failure signature');

      const { active } = load();
      const previous = active
        .filter((record) => record.signatureKey === key)
        .sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];

      const record = {
        id: hash(`${key}\n${lesson.runId || ''}\n${Date.now()}\n${lesson.patch || ''}`).slice(0, 16),
        at: new Date().toISOString(),
        signatureKey: key,
        signatureTokens: tokens,
        rootCause: String(lesson.rootCause || 'unknown cause').slice(0, 600),
        fixPattern: String(lesson.fixPattern || 'unknown fix').slice(0, 800),
        files: Array.isArray(lesson.files) ? lesson.files.slice(0, 20) : [],
        patch: String(lesson.patch || '').slice(0, MAX_PATCH_CHARS),
        versions: lesson.versions && typeof lesson.versions === 'object' ? lesson.versions : {},
        verified: lesson.verified !== false,
        runId: lesson.runId || null,
        supersedes: previous ? previous.id : null,
      };

      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`);
      return record;
    },

    /** Recall active lessons ranked against the current failure. */
    recall({ diagnostics, tokens, limit = 3 } = {}) {
      const queryTokens = tokens || signatureTokens(diagnostics);
      if (!queryTokens.length) return [];
      const { active } = load();
      return active
        .map((record) => ({
          ...record,
          score: Math.round(overlapScore(queryTokens, record.signatureTokens || []) * 100) / 100,
        }))
        .filter((record) => record.score >= RECALL_MIN_SCORE && record.verified)
        .sort((a, b) => b.score - a.score || String(b.at).localeCompare(String(a.at)))
        .slice(0, limit);
    },

    /** True when a record was superseded, for tests and reports. */
    isSuperseded(id) {
      return load().superseded.has(id);
    },
  };

  return store;
}

/**
 * Derive a lesson from a healed run. Nothing here is a model guess: the cause
 * is the first diagnostic that was actually reported, and the fix is the patch
 * the verifier accepted.
 */
export function lessonFromRun({ diagnostics = [], files = [], patch = '', runId } = {}) {
  const first = diagnostics[0] || {};
  const code = first.code || 'VERIFIED_FIX';
  const where = first.file ? ` in ${first.file}` : '';
  const message = String(first.message || '').replace(/\s+/g, ' ').slice(0, 300);
  const targets = [...new Set(files)].slice(0, 8);
  return {
    diagnostics,
    runId,
    rootCause: message ? `${code}${where}: ${message}` : `${code}${where}`,
    fixPattern: targets.length
      ? `Apply the verified patch to ${targets.join(', ')}; it cleared ${code}${where}.`
      : `Apply the verified patch; it cleared ${code}${where}.`,
    files: targets,
    patch,
    verified: true,
  };
}

/** Render recalled lessons for a prompt, bounded by a character budget. */
export function lessonPrompt(matches = [], { maxChars = 4_000 } = {}) {
  if (!Array.isArray(matches) || !matches.length) return '';
  const lines = matches.slice(0, 4).map((match) => {
    const files = match.files?.length ? `\n  Files: ${match.files.join(', ')}` : '';
    return `- ${match.rootCause}\n  Verified fix: ${match.fixPattern}${files}\n  Matches this failure: ${Math.round((match.score || 0) * 100)}%`;
  });
  return `Verified fixes from earlier runs (use only when the failure matches):\n${lines.join('\n')}`.slice(
    0,
    maxChars,
  );
}
