/**
 * Private memory rules for Kiln.
 *
 * Private conversations and memories never enter shared or training data by
 * default. Any training export needs explicit opt-in on the record and on the
 * export call.
 */

export const MEMORY_KINDS = Object.freeze(['fact', 'preference', 'research']);

const SECRET_PATTERNS = [
  /(?:sk|pk|api|key|token|secret)[-_][A-Za-z0-9_-]{12,}/gi,
  /\bBearer\s+[A-Za-z0-9._-]{12,}\b/g,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  /\b(?:\d[ -]*?){13,19}\b/g,
];

export function redactSecrets(text) {
  let out = String(text || '');
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '[redacted]');
  return out;
}

export function validateMemoryRecord(record) {
  if (!record || typeof record !== 'object') return { ok: false, reason: 'invalid_record' };
  const text = typeof record.text === 'string' ? record.text.trim() : '';
  if (!text) return { ok: false, reason: 'text_required' };
  if (text.length > 2000) return { ok: false, reason: 'text_too_long' };
  const kind = MEMORY_KINDS.includes(record.kind) ? record.kind : 'fact';
  return {
    ok: true,
    value: {
      kind,
      text,
      prompt: typeof record.prompt === 'string' ? record.prompt.trim().slice(0, 400) : '',
      consent: record.consent === true,
      sharedOptIn: record.sharedOptIn === true,
      createdAt: typeof record.createdAt === 'string' ? record.createdAt : new Date().toISOString(),
    },
  };
}

/** A memory may enter training data only with explicit per-record consent. */
export function memoryTrainingEligible(record) {
  return Boolean(record) && record.consent === true && record.sharedOptIn === true;
}

/**
 * Export approved memory records as training examples. Throws unless both the
 * caller and every record opt in explicitly.
 */
export function exportTrainingExamples(records = [], { optIn = false } = {}) {
  if (optIn !== true) throw new Error('training export requires explicit opt-in');
  return records
    .filter(memoryTrainingEligible)
    .map((record) => ({
      prompt: redactSecrets(record.prompt || record.text),
      answer: redactSecrets(record.text),
      provenance: 'user_opt_in_memory',
      consent: true,
    }));
}
