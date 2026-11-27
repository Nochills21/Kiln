import { isSelfContained, redactSecrets } from '../public/learning.js';

/** A shared prompt is a question, not a pasted document. */
export const MAX_SHARED_PROMPT = 2_000;
export const MAX_SHARED_ANSWER = 6_000;
/** Retrieval stays bounded even if the queue grows for years. */
export const APPROVED_LIMIT = 500;
export const PENDING_LIMIT = 100;

export function sharedLearningAvailable(env) {
  return Boolean(env?.DB);
}

/** D1 answers a query against a missing schema with this SQLite error. */
export function isMissingLearningSchema(error) {
  const message = String(error?.message || error || '');
  return /no such table/i.test(message) && /learning_opt_in|learned_pairs/i.test(message);
}

const hex = (buffer) =>
  [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** Stable dedupe key: the same question is reviewed once, whatever its case. */
async function promptHash(prompt) {
  const bytes = new TextEncoder().encode(String(prompt).trim().toLowerCase());
  return hex(await crypto.subtle.digest('SHA-256', bytes));
}

/**
 * Redaction happens on the server, not only in the browser: a client can be
 * old, edited, or simply wrong about what a secret looks like.
 */
export function prepareSharedPair({ prompt, answer } = {}) {
  const rawPrompt = String(prompt ?? '').trim();
  const rawAnswer = String(answer ?? '').trim();
  if (!rawPrompt || !rawAnswer) return { error: 'pair_required' };
  if (rawPrompt.length > MAX_SHARED_PROMPT || rawAnswer.length > MAX_SHARED_ANSWER) {
    return { error: 'pair_too_long' };
  }
  // A follow-up such as "make it shorter" teaches nothing on its own.
  if (!isSelfContained(rawPrompt)) return { error: 'not_self_contained' };
  return {
    pair: {
      prompt: redactSecrets(rawPrompt),
      answer: redactSecrets(rawAnswer),
    },
  };
}

export async function isOptedIn(db, sub) {
  if (!db || !sub) return false;
  const row = await db
    .prepare('SELECT enabled FROM learning_opt_in WHERE user_sub = ?')
    .bind(sub)
    .first();
  return Boolean(row?.enabled);
}

export async function setOptIn(db, { sub, email }, enabled) {
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT INTO learning_opt_in (user_sub, email, enabled, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_sub) DO UPDATE SET
         email = excluded.email,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
    )
    .bind(sub, String(email || ''), enabled ? 1 : 0, now)
    .run();
  return Boolean(enabled);
}

/**
 * Writes a signed-in account's pair as pending. The unique prompt hash makes
 * repeats a no-op, so the moderation queue cannot be flooded with one question.
 */
export async function sharePair(db, { sub, email, prompt, answer }) {
  const prepared = prepareSharedPair({ prompt, answer });
  if (prepared.error) return prepared;

  const hash = await promptHash(prepared.pair.prompt);
  const result = await db
    .prepare(
      `INSERT INTO learned_pairs (user_sub, user_email, prompt, answer, prompt_hash, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)
       ON CONFLICT(prompt_hash) DO NOTHING`,
    )
    .bind(
      String(sub),
      String(email || ''),
      prepared.pair.prompt,
      prepared.pair.answer,
      hash,
      Math.floor(Date.now() / 1000),
    )
    .run();

  const inserted = Number(result?.meta?.changes || 0) > 0;
  if (inserted) {
    return { status: 'pending', id: Number(result?.meta?.last_row_id) || null };
  }
  // A repeat is a no-op, but the author still gets their pair's id so the
  // response can be used with DELETE. Another account's id stays private.
  const existing = await db
    .prepare('SELECT id, user_sub FROM learned_pairs WHERE prompt_hash = ?')
    .bind(hash)
    .first();
  return {
    status: 'exists',
    id: existing?.user_sub === sub ? Number(existing.id) : null,
  };
}

export async function approvedPairs(db, limit = APPROVED_LIMIT) {
  if (!db) return [];
  const { results } = await db
    .prepare(
      `SELECT prompt, answer FROM learned_pairs
       WHERE status = 'approved' ORDER BY id DESC LIMIT ?`,
    )
    .bind(limit)
    .all();
  return (results || [])
    .map((row) => ({ prompt: String(row.prompt || ''), answer: String(row.answer || '') }))
    .filter((pair) => pair.prompt && pair.answer);
}

/** A member's own shared pairs, newest first. Never another account's. */
export async function pairsByAuthor(db, sub, limit = 200) {
  if (!db || !sub) return [];
  const { results } = await db
    .prepare(
      `SELECT id, prompt, answer, status, created_at FROM learned_pairs
       WHERE user_sub = ? ORDER BY id DESC LIMIT ?`,
    )
    .bind(String(sub), limit)
    .all();
  return results || [];
}

export async function pendingPairs(db, limit = PENDING_LIMIT) {
  const { results } = await db
    .prepare(
      `SELECT id, prompt, answer, user_email, created_at FROM learned_pairs
       WHERE status = 'pending' ORDER BY id ASC LIMIT ?`,
    )
    .bind(limit)
    .all();
  return results || [];
}

export async function pairCounts(db) {
  const { results } = await db
    .prepare('SELECT status, COUNT(*) AS total FROM learned_pairs GROUP BY status')
    .all();
  const counts = { pending: 0, approved: 0, rejected: 0 };
  for (const row of results || []) {
    if (row?.status in counts) counts[row.status] = Number(row.total) || 0;
  }
  return counts;
}

/**
 * Removes a pair. The author may withdraw their own; the owner may remove any,
 * including an approved pair. A non-owner deleting someone else's row changes
 * nothing, and the caller learns only that it was not found.
 */
export async function deletePair(db, { id, sub, owner = false }) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return { error: 'bad_id' };

  const statement = owner
    ? db.prepare('DELETE FROM learned_pairs WHERE id = ?').bind(numericId)
    : db.prepare('DELETE FROM learned_pairs WHERE id = ? AND user_sub = ?').bind(
        numericId,
        String(sub || ''),
      );
  const result = await statement.run();
  if (Number(result?.meta?.changes || 0) === 0) return { error: 'not_found' };
  return { ok: true };
}

/** Approval is the only path from the queue into chat retrieval. */
export async function moderatePair(db, { id, decision, reviewer }) {
  if (decision !== 'approve' && decision !== 'reject') return { error: 'bad_decision' };
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return { error: 'bad_id' };

  const status = decision === 'approve' ? 'approved' : 'rejected';
  const result = await db
    .prepare(
      `UPDATE learned_pairs
       SET status = ?, reviewed_at = ?, reviewed_by = ?
       WHERE id = ? AND status = 'pending'`,
    )
    .bind(status, Math.floor(Date.now() / 1000), String(reviewer || ''), numericId)
    .run();

  if (Number(result?.meta?.changes || 0) === 0) return { error: 'not_pending' };
  return { status };
}
