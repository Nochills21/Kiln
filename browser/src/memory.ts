import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  FailureRecord,
  MemoryMatch,
  QADiagnostic,
  QueueRecord,
  VerifiedFix,
} from './types.js';

/**
 * kiln_memory: a local SQLite store of verified fixes.
 *
 * Only fixes that passed a sandbox validator are written here. Recall first
 * tries the exact error hash (cheap and precise), then a deterministic local
 * vector over error text as a fallback. The embedder is intentionally
 * dependency-free; it can be replaced with a stronger model without changing
 * the table or the recall API.
 */

const EMBED_DIM = 256;
const MAX_CANDIDATES = 500;

export function hashText(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/\b0x[0-9a-f]+\b/g, '0x')
    .replace(/\d+/g, '0')
    .replace(/[^a-z0-9_@./-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function failureSignature(diagnostics: QADiagnostic[], stack = ''): string {
  const first = diagnostics[0];
  const firstStackLine = String(stack).split('\n').find((line) => line.trim()) || '';
  return normalize(
    [first?.stage, first?.code, first?.message, firstStackLine].filter(Boolean).join(':'),
  ).slice(0, 500);
}

export function errorHash(signature: string, libraryVersions: Record<string, string>): string {
  const versions = Object.keys(libraryVersions)
    .sort()
    .map((key) => `${key}@${libraryVersions[key]}`)
    .join('|');
  return hashText(`${normalize(signature)}::${versions}`);
}

export function embedText(text: string, dim = EMBED_DIM): number[] {
  const vector = new Array<number>(dim).fill(0);
  const words = normalize(text).match(/[a-z0-9_@./-]{2,}/g) || [];
  const tokens = new Set<string>();
  for (const word of words) {
    tokens.add(word);
    for (const part of word.split(/[._/@-]+/)) if (part.length > 1) tokens.add(part);
  }
  for (const token of tokens) {
    const digest = crypto.createHash('sha256').update(token).digest();
    const index = digest.readUInt32BE(0) % dim;
    const sign = digest.readUInt8(4) % 2 === 0 ? 1 : -1;
    vector[index] += sign;
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return norm ? vector.map((value) => value / norm) : vector;
}

export function cosine(left: number[], right: number[]): number {
  const length = Math.min(left.length, right.length);
  let dot = 0;
  let a = 0;
  let b = 0;
  for (let index = 0; index < length; index += 1) {
    dot += left[index] * right[index];
    a += left[index] * left[index];
    b += right[index] * right[index];
  }
  return a && b ? dot / Math.sqrt(a * b) : 0;
}

function versionOverlap(left: Record<string, string>, right: Record<string, string>): number {
  const shared = Object.keys(left).filter((key) => key in right);
  if (!shared.length) return 0;
  const same = shared.filter((key) => left[key] === right[key]).length;
  return same / shared.length;
}

export class KilnMemory {
  private readonly db: DatabaseSync;

  constructor(private readonly file = process.env.KILN_MEMORY_DB || path.join('.kiln', 'kiln_memory.sqlite')) {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS fixes (
        id TEXT PRIMARY KEY,
        error_hash TEXT NOT NULL,
        signature TEXT NOT NULL,
        library_versions TEXT NOT NULL,
        root_cause TEXT NOT NULL,
        fix_pattern TEXT NOT NULL,
        evidence TEXT NOT NULL,
        libraries TEXT NOT NULL,
        embedding TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS fixes_error_hash ON fixes(error_hash);
    `);
  }

  remember(input: Omit<VerifiedFix, 'id' | 'createdAt'> & Partial<Pick<VerifiedFix, 'id' | 'createdAt'>>): VerifiedFix {
    const record: VerifiedFix = {
      ...input,
      id: input.id || crypto.randomUUID(),
      createdAt: input.createdAt || new Date().toISOString(),
    };
    const embedding = embedText(
      `${record.signature}\n${record.rootCause}\n${record.fixPattern}\n${record.evidence}`,
    );
    this.db
      .prepare(
        `INSERT OR REPLACE INTO fixes
         (id, error_hash, signature, library_versions, root_cause, fix_pattern, evidence, libraries, embedding, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.errorHash,
        record.signature,
        JSON.stringify(record.libraryVersions),
        record.rootCause,
        record.fixPattern,
        record.evidence,
        JSON.stringify(record.libraries),
        JSON.stringify(embedding),
        record.createdAt,
      );
    return record;
  }

  recall({
    signature,
    libraryVersions = {},
    text = '',
    limit = 3,
  }: {
    signature: string;
    libraryVersions?: Record<string, string>;
    text?: string;
    limit?: number;
  }): MemoryMatch[] {
    const exactHash = errorHash(signature, libraryVersions);
    const exact = this.db
      .prepare('SELECT * FROM fixes WHERE error_hash = ?')
      .all(exactHash) as Record<string, string>[];
    const seen = new Set<string>();
    const matches: MemoryMatch[] = [];

    const parse = (row: Record<string, string>, score: number): MemoryMatch => ({
      id: row.id,
      errorHash: row.error_hash,
      signature: row.signature,
      libraryVersions: JSON.parse(row.library_versions || '{}'),
      rootCause: row.root_cause,
      fixPattern: row.fix_pattern,
      evidence: row.evidence,
      libraries: JSON.parse(row.libraries || '{}'),
      createdAt: row.created_at,
      score,
    });

    for (const row of exact) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      matches.push(parse(row, 1));
    }

    const probe = embedText(
      `${signature}\n${text}\n${Object.entries(libraryVersions)
        .map(([key, value]) => `${key} ${value}`)
        .join('\n')}`,
    );
    const rows = this.db
      .prepare('SELECT * FROM fixes ORDER BY created_at DESC LIMIT ?')
      .all(MAX_CANDIDATES) as Record<string, string>[];
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      const vector = JSON.parse(row.embedding || '[]') as number[];
      const similarity = cosine(probe, vector);
      const overlap = versionOverlap(libraryVersions, JSON.parse(row.library_versions || '{}'));
      const score = similarity + overlap * 0.12;
      if (score >= 0.18) matches.push(parse(row, score));
    }

    return matches.sort((left, right) => right.score - left.score).slice(0, Math.max(1, limit));
  }

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM fixes').get() as { count: number };
    return Number(row?.count || 0);
  }

  close(): void {
    this.db.close();
  }
}

export function queueFile(dir = process.env.KILN_QUEUE_DIR || path.join('.kiln')): string {
  return path.join(dir, 'teacher-queue.jsonl');
}

export function enqueueFailure(record: FailureRecord, dir = process.env.KILN_QUEUE_DIR || path.join('.kiln')): QueueRecord {
  fs.mkdirSync(dir, { recursive: true });
  const signature = failureSignature(record.diagnostics, record.stack);
  const hash = errorHash(signature, record.libraryVersions);
  const queued: QueueRecord = {
    id: hashText(`${signature}:${Date.now()}:${Math.random()}`).slice(0, 16),
    at: new Date().toISOString(),
    signature,
    errorHash: hash,
    libraryVersions: record.libraryVersions,
    brief: record.brief,
    route: record.route,
    error: record.error || {
      type: 'RUNTIME_EXCEPTION',
      message: record.diagnostics[0]?.message || 'build failure',
      route: record.route,
      url: record.route,
      at: new Date().toISOString(),
    },
    diagnostics: record.diagnostics,
  };
  fs.appendFileSync(queueFile(dir), `${JSON.stringify(queued)}\n`);
  return queued;
}

export function drainQueue(dir = process.env.KILN_QUEUE_DIR || path.join('.kiln')): {
  records: QueueRecord[];
  processingFile: string | null;
} {
  const source = queueFile(dir);
  if (!fs.existsSync(source)) return { records: [], processingFile: null };
  const processingFile = path.join(dir, `teacher-queue.processing-${Date.now()}.jsonl`);
  fs.renameSync(source, processingFile);
  const records = fs
    .readFileSync(processingFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as QueueRecord];
      } catch {
        return [];
      }
    });
  return { records, processingFile };
}

export function restoreQueue(processingFile: string | null, records: QueueRecord[], dir = process.env.KILN_QUEUE_DIR || path.join('.kiln')): void {
  if (!processingFile) return;
  fs.mkdirSync(dir, { recursive: true });
  const existing = fs.existsSync(queueFile(dir)) ? fs.readFileSync(queueFile(dir), 'utf8') : '';
  const body = records.map((record) => JSON.stringify(record)).join('\n');
  fs.writeFileSync(queueFile(dir), `${existing}${body ? `${body}\n` : ''}`);
  fs.rmSync(processingFile, { force: true });
}

export function completeQueue(processingFile: string | null): void {
  if (processingFile) fs.rmSync(processingFile, { force: true });
}

export function libraryVersionsFromPackage(root = '.'): Record<string, string> {
  const file = path.join(root, 'package.json');
  if (!fs.existsSync(file)) return {};
  try {
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  } catch {
    return {};
  }
}

/** Format only verified patterns for a planner; never raw web prose. */
export function formatMemoryPatterns(matches: MemoryMatch[], maxChars = 4_000): string {
  if (!matches.length) return '';
  const lines = matches.slice(0, 4).map((match) => {
    const versions = Object.entries(match.libraryVersions)
      .slice(0, 6)
      .map(([key, value]) => `${key}@${value}`)
      .join(', ');
    return `- Error: ${match.signature}\n  Root cause: ${match.rootCause}\n  Verified fix: ${match.fixPattern}${
      versions ? `\n  Versions: ${versions}` : ''
    }`;
  });
  return `Verified fixes from kiln_memory (use only when they match the current failure):\n${lines.join('\n')}`.slice(
    0,
    maxChars,
  );
}
