import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * A run record.
 *
 * Every phase is recorded with a timestamp and a bounded payload, so the final
 * report can be derived from evidence instead of from a model's memory of what
 * it did. Secrets and prompts are not stored: the trace keeps phase facts,
 * model identity, budgets, file paths and diagnostic signatures.
 *
 * In-memory by default. `persist` appends one JSON line per event under
 * `.kiln/brain/runs/`, which is local runtime state and is never shipped.
 */

const MAX_STRING = 400;
const MAX_ARRAY = 20;
const REDACTED_KEYS = /^(apiKey|api_key|authorization|key|secret|token|password|brief|prompt|content|patch|body)$/i;

function sanitize(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.slice(0, MAX_STRING);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= 3) return '[depth]';
  if (Array.isArray(value)) return value.slice(0, MAX_ARRAY).map((item) => sanitize(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if (REDACTED_KEYS.test(key)) {
        out[key] = typeof entry === 'string' ? `[redacted ${entry.length} chars]` : '[redacted]';
        continue;
      }
      out[key] = sanitize(entry, depth + 1);
    }
    return out;
  }
  return String(value).slice(0, MAX_STRING);
}

export function createTrace({ persist = null, runId } = {}) {
  const id = runId || crypto.randomBytes(6).toString('hex');
  const events = [];
  const started = Date.now();

  const file = persist
    ? path.resolve(typeof persist === 'string' ? persist : path.join('.kiln', 'brain', 'runs', `${id}.jsonl`))
    : null;

  return {
    id,
    file,
    record(type, data = {}) {
      const event = {
        at: new Date().toISOString(),
        elapsedMs: Date.now() - started,
        type: String(type).slice(0, 40),
        data: sanitize(data),
      };
      events.push(event);
      if (file) {
        try {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.appendFileSync(file, `${JSON.stringify(event)}\n`);
        } catch {
          // A trace write must never fail a build; the in-memory record remains.
        }
      }
      return event;
    },
    get events() {
      return [...events];
    },
    summary() {
      const counts = {};
      for (const event of events) counts[event.type] = (counts[event.type] || 0) + 1;
      return { id, elapsedMs: Date.now() - started, events: events.length, counts };
    },
  };
}
