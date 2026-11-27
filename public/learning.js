/**
 * Chats train the model that answered them.
 *
 * Kept pure and DOM-free so the rule can be tested without a browser. The app
 * folds the returned model back into its device-local model list; the same
 * examples are sent with the next request as the model's trained persona.
 */

/** Newest pairs win once a model reaches this many examples. */
export const MAX_LEARNED_PAIRS = 200;

/** Replies that taught nothing must never become training data. */
export const UNTRAINABLE_MODES = new Set(['unknown', 'behavior']);

export const REDACTED = '[redacted]';

/**
 * People paste credentials into chats. Nothing that looks like a key, token or
 * private key may be stored as training data and replayed on later requests.
 */
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(sk|pk|rk)[-_](?:live|test|proj)?[-_]?[A-Za-z0-9_-]{12,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bya29\.[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bxapp-[A-Za-z0-9-]{20,}\b/g,
  /\bwhsec_[A-Za-z0-9]{20,}\b/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g,
  /\bshpat_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
];

// `postgres://user:password@host` keeps the scheme and user, loses the password.
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)[^/\s@]+@/gi;

export function redactSecrets(value) {
  let text = String(value ?? '');
  text = text.replace(URL_CREDENTIALS, '$1[redacted]@');
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, REDACTED);
  return text;
}

const BACK_REFERENCE_START =
  /^(it|that|this|these|those|they|them|he|she|again|same|more|also|and|but|so|then|now|just)\b/i;
const POINTER_WORDS = /\b(it|that|this|these|those|them|again|same)\b/i;

/**
 * "make it blue" only means something with the turn before it. Learning those
 * as standalone pairs teaches the model to answer fragments, and with a capped
 * store they evict the pairs that were actually useful.
 */
export function isSelfContained(prompt) {
  const text = String(prompt || '').trim();
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 3) return false;
  if (BACK_REFERENCE_START.test(text)) return false;
  if (words.length < 8 && POINTER_WORDS.test(text)) return false;
  return true;
}

/** A miss, a greeting, a fragment or an empty reply is not a lesson. */
export function isTrainableExchange(user, assistant, mode) {
  if (!String(user || '').trim() || !String(assistant || '').trim()) return false;
  if (!mode) return false;
  if (UNTRAINABLE_MODES.has(String(mode))) return false;
  return isSelfContained(user);
}

/**
 * Appends one redacted exchange as a trained example. A repeated question
 * replaces its older answer instead of piling up duplicates, and the oldest
 * pair is dropped past the cap.
 */
export function learnFromExchange(model, { user, assistant, mode } = {}) {
  if (!model || !isTrainableExchange(user, assistant, mode)) return model;

  const prompt = redactSecrets(String(user).trim());
  const answer = redactSecrets(String(assistant).trim());
  const key = prompt.toLowerCase();
  const kept = (Array.isArray(model.examples) ? model.examples : []).filter(
    (example) => String(example?.user || '').trim().toLowerCase() !== key,
  );

  return {
    ...model,
    examples: [...kept, { user: prompt, assistant: answer, learned: true }].slice(
      -MAX_LEARNED_PAIRS,
    ),
  };
}

/** Removes one learned pair by position; hand-written examples are untouched. */
export function forgetLearned(model, index) {
  const examples = Array.isArray(model?.examples) ? model.examples : [];
  const position = Number(index);
  if (!Number.isInteger(position) || position < 0 || position >= examples.length) return model;
  if (!examples[position]?.learned) return model;
  return { ...model, examples: examples.filter((_, at) => at !== position) };
}

/**
 * Re-redacts stored learned pairs, so data saved before a pattern existed is
 * cleaned up on the next load instead of being replayed forever.
 */
export function redactLearned(model) {
  const examples = Array.isArray(model?.examples) ? model.examples : [];
  let changed = false;
  const next = examples.map((example) => {
    if (!example?.learned) return example;
    const user = redactSecrets(example.user);
    const assistant = redactSecrets(example.assistant);
    if (user === example.user && assistant === example.assistant) return example;
    changed = true;
    return { ...example, user, assistant };
  });
  return changed ? { ...model, examples: next } : model;
}

/**
 * A web answer carries [1]-style markers that point at the citations shown
 * beside it. Stored alone the marker is noise, and replaying it reads like a
 * broken footnote, so a learned research answer keeps the prose and drops them.
 */
export function stripCitationMarkers(text) {
  return String(text || '')
    .replace(/\s\[\d+\](?!\()/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** A clickable suggestion is a phrase, not the scraped paragraph it came from. */
export const MAX_SUGGESTION_WORDS = 8;

/**
 * Scraped list items arrive as whole sentences: "4 Combine Ideas — Generate
 * multiple ideas and merge the best elements…". The button keeps that text,
 * but the message it sends should be the item's first clause, stripped of
 * numbering, citations, arrows and emphasis. The result is capped so a long
 * opening clause cannot become the same wall of text again.
 */
export function suggestionPhrase(text) {
  let value = stripCitationMarkers(String(text || ''))
    .replace(/^\[\d+\]\s*/, '')
    .replace(/[→➜➝►]/g, ' ')
    // Emoji are decoration in a scraped heading, not part of the ask.
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // A list marker is part of the page, not the question.
  value = value
    .replace(/^(?:[#•-]\s*|\d{1,2}[.)]\s+|\d{1,2}\s+(?=[A-Z]))/, '')
    .trim();
  if (!value) return '';

  // Strong clause boundaries first. A colon only counts when the part before
  // it is a phrase: "place-items: center" and "Step 1: install" must survive.
  value = value.split(/\s*[—–|]\s*|\s+-\s+|;\s+/)[0].trim();
  const colon = value.indexOf(':');
  if (colon > 0 && value.slice(0, colon).trim().split(/\s+/).length >= 3) {
    value = value.slice(0, colon).trim();
  }
  // Then the first sentence, when the item has no dash.
  value = value.split(/(?<=[.!?])\s+/)[0].trim();

  // "Need project ideas…" is a request frame, not the topic.
  value = value.replace(/^(?:i\s+)?(?:need|want|looking for)\s+/i, '').trim();
  value = value.replace(/^["“”']+|["“”']+$/g, '').replace(/[\s.,;:!?…]+$/g, '').trim();
  if (!value) return '';

  const words = value.split(/\s+/);
  if (words.length > MAX_SUGGESTION_WORDS) {
    const comma = value.search(/[,;]/);
    if (comma > 0 && value.slice(0, comma).split(/\s+/).length >= 4) {
      value = value.slice(0, comma);
    } else {
      value = words.slice(0, MAX_SUGGESTION_WORDS).join(' ');
      // Do not end on a joining word that trailed into the cut.
      value = value.replace(/\s+(?:and|or|but|to|of|in|on|for|with|that|which|is|are|the|a|an)$/i, '');
    }
  }
  return value.replace(/[\s.,;:!?…]+$/g, '').trim();
}

// A prompt that asks for suggestions: the reply's list is a menu, not prose.
const IDEA_REQUEST =
  /\b(idea|ideas|suggest|suggests|suggestion|suggestions|recommend|recommends|recommendation|recommendations|options?|possibilities|inspiration|inspire|what should i (?:build|make|do|work on|learn|try))\b/i;

/** True when the user asked for ideas, so the answer can offer choices. */
export function looksLikeIdeaRequest(prompt) {
  return IDEA_REQUEST.test(String(prompt || ''));
}

/** Removes only the pairs the chats taught; hand-written examples stay. */
export function clearLearned(model) {
  const examples = Array.isArray(model?.examples) ? model.examples : [];
  const kept = examples.filter((example) => !example?.learned);
  if (!model || kept.length === examples.length) return model;
  return { ...model, examples: kept };
}
