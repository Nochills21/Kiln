/**
 * Conversation shaping for the Kiln chat path: sanitise client turns, trim
 * history to the model context budget and prepend the server system prompt.
 */

export const MAX_TURN_CHARS = 20_000;
export const DEFAULT_CONTEXT_CHARS = 16_000;

export function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

export function sanitizeTurn(turn) {
  if (!turn || typeof turn !== 'object') return null;
  const role = turn.role === 'assistant' ? 'assistant' : turn.role === 'user' ? 'user' : null;
  if (!role) return null;
  if (typeof turn.content !== 'string') return null;
  const content = turn.content.trim();
  if (!content) return null;
  return { role, content: content.slice(0, MAX_TURN_CHARS) };
}

export function sanitizeTurns(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.map(sanitizeTurn).filter(Boolean);
}

export function latestUserMessage(messages) {
  return [...sanitizeTurns(messages)].reverse().find((turn) => turn.role === 'user') || null;
}

/**
 * Trim oldest turns until the conversation fits maxChars. The latest user
 * turn is always kept. Trimming never starts with an orphan assistant turn.
 */
export function trimTurns(turns, maxChars = DEFAULT_CONTEXT_CHARS) {
  const kept = [];
  let used = 0;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i];
    const size = turn.content.length;
    if (kept.length > 0 && used + size > maxChars) break;
    kept.unshift(turn);
    used += size;
    if (size > maxChars) break;
  }
  while (kept.length && kept[0].role === 'assistant') kept.shift();
  return kept;
}

export function buildConversation(messages, { systemPrompt = '', maxChars = DEFAULT_CONTEXT_CHARS } = {}) {
  const turns = trimTurns(sanitizeTurns(messages), maxChars);
  const out = [];
  if (systemPrompt) out.push({ role: 'system', content: systemPrompt });
  return out.concat(turns);
}

export function contextCharsForBudget(contextTokens) {
  const tokens = Number(contextTokens);
  if (!Number.isFinite(tokens) || tokens <= 0) return DEFAULT_CONTEXT_CHARS;
  // Reserve a quarter for the system prompt and generated answer.
  return Math.max(2000, Math.floor(tokens * 0.75 * 4));
}
