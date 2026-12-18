/**
 * Small, deterministic planner for the front answer path.
 *
 * This does not invent a hidden chain-of-thought or call a teacher. It makes
 * the routing visible: page briefs, exact examples, behavior replies, grounded
 * composition from one or more memories, or a cited web fallback after a local
 * miss. The model still answers from Kiln's local weights first.
 */

const MAX_PARTS = 3;
const MIN_PART_WORDS = 3;
const MAX_FOLLOW_UP_WORDS = 12;
const SHORT_FRAGMENT_WORDS = 8;
// Openers that point back at something already in the thread. These continue
// the conversation whatever follows them, so "what about the flexbox version?"
// still inherits a topic.
const BACK_REFERENCE =
  /^(?:what about|how about|what if|does (?:it|that|this|they)|do (?:they|these)|can (?:it|they)|could (?:it|they)|is (?:it|that|this)|are (?:they|these)|will (?:it|they)|would (?:it|they)|should (?:it|they)|explain (?:that|this)|tell me more|more (?:detail|details)|why does (?:that|it|this)|how does (?:that|it|this))\b/i;
const CONJUNCTION_OPENER = /^(?:and|also|but|plus|then|so)\b/i;
const PRONOUN_REFERENCE = /\b(?:it|that|this|they|them|those|these)\b/i;
// "The other one", "the second one", "the former" point at a prior choice even
// though they contain no pronoun.
const REFERENCE_OBJECT =
  /\b(?:the|that|this)\s+(?:other|second|third|first|former|latter)\s+(?:one|option|method|way|approach|version)\b/i;
// A conjunction only continues the thread when the rest is a fragment. "So how
// do I write a cover letter?" is a new question wearing a conjunction.
const STANDALONE_OPENER =
  /^(?:how|what|why|when|where|who|which|can|could|should|would|will|is|are|do|does|did|write|make|build|draft|give|show|explain|tell|help|create|design|summarize|rewrite)\b/i;
const QUESTION_OR_COMMAND =
  /^(?:how|what|why|when|where|who|which|can|could|should|would|will|is|are|do|does|did|write|make|build|explain|tell|show|add|remove|fix|change|update|convert|install|configure|enable|disable|optimize|improve|replace|create|design)\b/i;

function cleanPart(value) {
  return String(value || '')
    .replace(/^(?:and|also|plus)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function wordCount(value) {
  return value.split(/\s+/).filter(Boolean).length;
}

function isFollowUpText(text) {
  const value = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!value || value.length > 240) return false;
  const words = wordCount(value);
  if (words > MAX_FOLLOW_UP_WORDS) return false;
  if (BACK_REFERENCE.test(value)) return true;
  if (CONJUNCTION_OPENER.test(value)) {
    if (words > SHORT_FRAGMENT_WORDS) return false;
    const rest = value.replace(CONJUNCTION_OPENER, '').trim();
    if (BACK_REFERENCE.test(rest)) return true;
    if (!STANDALONE_OPENER.test(rest)) return true;
    return PRONOUN_REFERENCE.test(value);
  }
  // Anything else has to be a short turn with a clear reference.
  return words <= SHORT_FRAGMENT_WORDS && (PRONOUN_REFERENCE.test(value) || REFERENCE_OBJECT.test(value));
}

/**
 * Resolve a short follow-up against the last substantive user question. A chain
 * of follow-ups keeps its original anchor, so "what about flexbox?" followed by
 * "does it need a height?" does not forget the div. Assistant text is never
 * used as evidence.
 */
export function resolveFollowUp(messages = []) {
  const userTurns = (Array.isArray(messages) ? messages : []).filter(
    (turn) => turn?.role === 'user' && typeof turn.content === 'string' && turn.content.trim(),
  );
  if (userTurns.length < 2) return null;
  const latest = userTurns.at(-1).content.trim();
  if (!isFollowUpText(latest)) return null;

  let anchorIndex = -1;
  for (let index = userTurns.length - 2; index >= 0; index -= 1) {
    const candidate = userTurns[index].content.trim();
    if (!isFollowUpText(candidate) && wordCount(candidate) >= 3) {
      anchorIndex = index;
      break;
    }
  }
  if (anchorIndex < 0) return null;

  const anchor = userTurns[anchorIndex].content.trim();
  const previous = userTurns.at(-2).content.trim();
  const bridge = userTurns
    .slice(anchorIndex + 1, -1)
    .map((turn) => turn.content.trim())
    .filter(Boolean)
    .slice(-2);
  return {
    query: [anchor, ...bridge, latest].join(' ').slice(0, 800).trim(),
    previous,
    anchor,
    latest,
  };
}

/**
 * Split independent questions in one turn. It only splits on a question mark,
 * a semicolon/newline, or a conjunction followed by a question/verb, so normal
 * prose such as "a small and friendly page" stays intact.
 */
export function splitPrompt(prompt) {
  const text = String(prompt || '').trim();
  if (!text) return [];

  const separated = text
    .replace(/\r/g, '')
    .replace(/\s*\?\s*/g, '?\n')
    .replace(
      /\s+(?:and(?:\s+also)?|also|plus)\s+(?=(?:how|what|why|when|where|who|which|can|could|should|would|will|is|are|do|does|did|write|make|build|explain|tell|show|add|remove|fix|change|update|convert|install|configure|enable|disable|optimize|improve|replace|create|design)\b)/gi,
      '\n',
    )
    .replace(/;\s*/g, '\n');

  const parts = [];
  const seen = new Set();
  for (const raw of separated.split(/\n+/)) {
    const part = cleanPart(raw);
    if (!part) continue;
    if (part.split(/\s+/).length < MIN_PART_WORDS) continue;
    if (!QUESTION_OR_COMMAND.test(part) && !part.endsWith('?')) continue;
    const key = part.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    parts.push(part);
    if (parts.length >= MAX_PARTS) break;
  }
  return parts.length >= 2 ? parts : [];
}

/**
 * Compose answers retrieved for independent parts; nothing is generated here.
 * With `allowPartial`, a grounded part is still useful when another part is a
 * local miss. The missing part is named instead of silently disappearing.
 */
export function combineReplies(replies, { allowPartial = false } = {}) {
  const usable = Array.isArray(replies) ? replies : [];
  if (usable.length < 2) return null;
  const grounded = (reply) =>
    reply && (reply.mode === 'recalled' || reply.mode === 'combined' || reply.mode === 'computed');
  const answered = usable.filter(grounded);
  if (!answered.length || (!allowPartial && answered.length !== usable.length)) return null;

  const missingParts = [];
  const text = usable
    .map((reply, index) => {
      if (grounded(reply)) {
        const body = (reply.chunks || []).join('').trim();
        return body ? `${index + 1}. ${body}` : '';
      }
      missingParts.push(index + 1);
      return `${index + 1}. I could not find a grounded local answer for this part.`;
    })
    .filter((line) => line.replace(/^\d+\.\s*/, '').trim())
    .join('\n\n');
  if (!text) return null;

  return {
    mode: 'combined',
    partial: missingParts.length > 0,
    missingParts,
    score: Number(
      Math.min(1, answered.reduce((total, reply) => total + (Number(reply.score) || 0), 0) / answered.length).toFixed(3),
    ),
    teacher: null,
    model: '',
    source: null,
    via: 'combined',
    tokens: text.split(/\s+/).filter(Boolean),
    chunks: text.split(/\n\n/),
  };
}

/** Build the human-readable route plan attached to a reply's metadata. */
export function createPlan({
  page = false,
  app = false,
  taught = false,
  behaviour = false,
  reply = null,
  parts = [],
  followUp = null,
  synthesis = null,
  researchAvailable = false,
  researchAttempted = false,
  fallbackAttempted = false,
} = {}) {
  const steps = ['Read the latest user turn and identify the requested outcome.'];
  if (followUp?.query) {
    steps.push('Resolved the short follow-up against the previous question.');
  }
  let intent = 'local';
  let route = 'local-memory';

  if (page || app) {
    intent = 'build';
    route = app && !page ? 'app-builder' : 'page-builder';
    steps.push(
      app && !page
        ? 'Recognized a small app brief and selected a working app shape.'
        : 'Recognized a page brief and selected the matching page shape.',
    );
    steps.push(
      app && !page
        ? 'Planned the controls and the empty state before composing the self-contained app.'
        : 'Planned the sections before composing the self-contained page.',
    );
  } else if (taught) {
    intent = 'taught';
    route = 'persona-example';
    steps.push('Found an exact example from the training panel.');
    steps.push('Used that example as the answer.');
  } else if (behaviour) {
    intent = 'behaviour';
    route = 'behaviour';
    steps.push('Recognized a conversational or product question.');
    steps.push('Answered with the deterministic local behavior reply.');
  } else if (reply?.mode === 'computed') {
    intent = 'computed';
    route = 'local-tool';
    steps.push('Recognized a task that a local tool can answer exactly.');
    steps.push('Computed the result without calling a model or the network.');
  } else if (reply?.mode === 'combined') {
    intent = 'combined';
    route = 'combined-memories';
    steps.push(`Split the turn into ${parts.length || 'multiple'} independent questions.`);
    steps.push(
      reply.partial
        ? 'Answered the parts with grounded evidence where it was available.'
        : 'Recalled a trained answer for each part.',
    );
    if (reply.partial) {
      steps.push(`Named part ${reply.missingParts.join(', ')} as a local miss instead of inventing it.`);
    }
    steps.push('Composed each answer from its grounded memories.');
  } else if (reply?.mode === 'fallback') {
    intent = 'fallback';
    route = 'private-cpu-fallback';
    steps.push('Checked the local weights first and found no memory above the confidence gate.');
    steps.push('Found a close local memory with enough overlap to use as evidence.');
    steps.push('Asked the private CPU fallback, outside the Worker, to answer only from that evidence.');
    steps.push('Kept the answer because it stayed grounded and did not request outside facts.');
  } else if (reply?.mode === 'researched') {
    intent = 'research';
    route = 'private-research';
    steps.push('Checked the local weights first and found no memory above the confidence gate.');
    steps.push('Searched the web through the research provider configured here.');
    steps.push('Fetched and sanitized the most relevant pages.');
    steps.push('Composed a cited answer from the server-selected evidence.');
  } else if (reply?.mode === 'local-model') {
    intent = 'local-model';
    route = 'local-model';
    steps.push('Routed the turn to Kiln’s own local model (kiln_model) because the local model path is enabled.');
    steps.push('Generated text locally from the trained checkpoint with bounded tokens and a timeout.');
    steps.push('No hosted or external model was called.');
  } else if (reply?.mode === 'recalled') {
    if (synthesis?.sourceCount > 1) {
      steps.push(`Matched ${synthesis.sourceCount} relevant memories in Kiln’s local weights.`);
      steps.push('Compared what each one says about the question.');
      steps.push('Chose the lead explanation and labelled alternatives or caveats.');
    } else {
      steps.push('Matched a trained memory in Kiln’s local weights.');
      steps.push(
        synthesis?.structured
          ? 'Grouped the relevant points by the kind of question asked.'
          : 'Composed the answer from the relevant parts of that memory.',
      );
    }
    steps.push('Kept every claim grounded in the trained evidence.');
  } else {
    intent = 'knowledge-miss';
    route = 'unknown';
    steps.push('Checked the trained memory and the confidence gate.');
    if (fallbackAttempted) {
      steps.push('Tried the private CPU fallback, but it returned no grounded answer.');
    }
    if (researchAttempted) {
      steps.push('Tried live research, but the provider returned no usable answer.');
    }
    steps.push('No grounded answer was available, so Kiln returned an honest miss.');
    if (researchAvailable && !researchAttempted) {
      steps.push('Live research was available but was not used for this turn.');
    }
  }

  return {
    intent,
    route,
    parts: Array.isArray(parts) ? parts.length : 0,
    steps,
  };
}
