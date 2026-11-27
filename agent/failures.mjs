import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Failure log for the teacher/student loop.
 *
 * One JSONL record per failed (or healed) turn:
 *   { id, at, brief, blueprintHash, attempt, outcome, diagnostics,
 *     student: { output }, teacher: { plan } | null, repair: string | null }
 *
 * `outcome: "healed"` records are the high-signal distillation pairs: the
 * student's failing action stream alongside the correction that passed
 * verification. `toFewShot` renders them for a prompt; `writeDataset` writes
 * them for fine-tuning.
 */

const TRIM = 4000;

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function buildRecord({
  brief,
  blueprint = null,
  attempt = 0,
  diagnostics = [],
  builderOutput = '',
  repairOutput = '',
  teacherPlan = '',
  outcome = 'failed',
}) {
  return {
    id: hash(`${brief}\n${JSON.stringify(diagnostics)}`).slice(0, 16),
    at: new Date().toISOString(),
    brief,
    blueprintHash: blueprint ? hash(JSON.stringify(blueprint)).slice(0, 16) : null,
    attempt,
    outcome,
    diagnostics,
    student: { output: String(builderOutput).slice(0, TRIM) },
    teacher: teacherPlan ? { plan: String(teacherPlan).slice(0, TRIM) } : null,
    repair: repairOutput ? String(repairOutput).slice(0, TRIM) : null,
  };
}

export function recordFailure(dir, record) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'failures.jsonl');
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
  return file;
}

export function readFailures(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

export function summarize(records) {
  const byCode = {};
  for (const record of records) {
    for (const diagnostic of record.diagnostics || []) {
      const code = diagnostic.code || 'unknown';
      byCode[code] = (byCode[code] || 0) + 1;
    }
  }
  return {
    total: records.length,
    healed: records.filter((record) => record.outcome === 'healed').length,
    briefs: new Set(records.map((record) => record.brief)).size,
    byCode,
  };
}

/** Render solved failures as few-shot pairs, newest last. */
export function toFewShot(records, { limit = 4 } = {}) {
  return records
    .filter((record) => record.outcome === 'healed' && record.repair)
    .slice(-limit)
    .map((record) => ({
      input: { brief: record.brief, diagnostics: record.diagnostics },
      output: record.repair,
    }));
}

export function writeDataset(dir, records) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'distill.jsonl');
  fs.writeFileSync(file, '');
  for (const pair of toFewShot(records)) fs.appendFileSync(file, `${JSON.stringify(pair)}\n`);
  return file;
}
