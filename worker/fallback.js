/**
 * Local CPU fallback policy.
 *
 * The fallback is deliberately conservative: a local miss only reaches it when
 * the nearest retrieved memory has both room-level overlap and a two-word
 * phrase match (or strong semantic confidence). That keeps an out-of-domain
 * question such as "How do I check my tire pressure?" away from a model answer
 * even when a generic memory happens to share a few words.
 */

export const FALLBACK_TIMEOUT_MS = 6_000;
export const FALLBACK_DAILY_LIMIT = 20;
export const FALLBACK_MAX_EVIDENCE = 3;

const MIN_COVERAGE = 0.2;
const MIN_PHRASING_COVERAGE = 0.3;
const MIN_SEMANTIC_SIMILARITY = 0.55;
// Two strong memories that disagree are not a retrieval failure the model can
// safely repair. Keep the fallback out unless one memory is clearly ahead.
const CONFLICT_SCORE_MARGIN = 0.12;
const CONFLICT_ANSWER_OVERLAP = 0.45;
const ANSWER_STOPWORDS = new Set([
  'about', 'after', 'also', 'and', 'are', 'because', 'been', 'before', 'being',
  'between', 'both', 'but', 'can', 'could', 'does', 'for', 'from', 'has', 'have',
  'into', 'its', 'just', 'more', 'most', 'not', 'only', 'other', 'over', 'same',
  'should', 'some', 'such', 'than', 'that', 'the', 'their', 'them', 'then', 'there',
  'these', 'they', 'this', 'those', 'through', 'under', 'until', 'very', 'was',
  'were', 'what', 'when', 'where', 'which', 'while', 'will', 'with', 'would', 'you',
  'your',
]);
const AMBIGUOUS_REFERENCE =
  /^(?:(?:what|how|why|when|where|who|which)\s+(?:(?:is|are|was|were|does|do|did|can|could|should|would|will|has|have|had)\s+)?(?:about\s+)?(?:it|that|this|they|them|those|these)(?:\s+(?:work|works|happen|happens|help|helps|affect|affects|apply|applies|matter|matters|mean|means|relate|relates|differ|differs|look|looks|feel|feels|get|gets|make|makes|do|does|be|is|are|have|has|use|uses|change|changes|impact|impacts))?\s*[?.!]*$|(?:explain|describe|tell\s+me\s+about|can\s+you\s+(?:explain|describe))\s+(?:it|that|this|they|them|those|these)\s*[?.!]*$|(?:it|that|this|they|them|those|these)\s*[?.!]*$)/i;

function answerWords(value) {
  const tokens = String(value || '')
    .toLowerCase()
    .match(/[a-z0-9][a-z0-9'-]{2,}/g) || [];
  return new Set(tokens.filter((token) => !ANSWER_STOPWORDS.has(token)));
}

function answerOverlap(left, right) {
  const a = answerWords(left);
  const b = answerWords(right);
  if (!a.size || !b.size) return 1;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

function candidateScore(candidate) {
  if (!candidate) return 0;
  return Math.max(
    number(candidate.probability),
    number(candidate.memoryCoverage),
    number(candidate.lexical?.coverage),
    number(candidate.coverage),
  );
}

function strongCandidate(candidate) {
  if (!candidate) return false;
  const coverage = candidateScore(candidate);
  if (coverage < MIN_COVERAGE) return false;
  return (
    number(candidate.phrasing?.coverage) >= MIN_PHRASING_COVERAGE ||
    number(candidate.semantic?.similarity) >= MIN_SEMANTIC_SIMILARITY
  );
}

export function ambiguousQuery(query) {
  return AMBIGUOUS_REFERENCE.test(String(query || '').trim());
}

/**
 * Deterministic guard that runs before the local model. Retrieval must fail,
 * the query must be self-contained, and the top two strong memories must not
 * disagree at nearly the same score. Prompt instructions alone cannot make an
 * ungrounded model safe when the evidence itself is in conflict.
 */
export function fallbackGuard(reply, query = '') {
  if (!reply || reply.mode !== 'unknown') return { allowed: false, reason: 'not_a_miss' };
  if (ambiguousQuery(query)) return { allowed: false, reason: 'ambiguous_reference' };

  const candidates = (Array.isArray(reply.candidates) ? reply.candidates : [])
    .filter((candidate) => candidate && candidate.answer);
  if (!candidates.length) {
    for (const candidate of [reply.why?.closest, reply.why?.runnerUp]) {
      if (candidate?.answer) candidates.push(candidate);
    }
  }
  const top = candidates[0];
  if (!top) return { allowed: true, reason: null };

  for (const runner of candidates.slice(1, 3)) {
    const sameSource =
      String(runner.source || runner.prompt || '') === String(top.source || top.prompt || '');
    if (sameSource || !strongCandidate(runner)) continue;
    if (Math.abs(candidateScore(top) - candidateScore(runner)) > CONFLICT_SCORE_MARGIN) continue;
    if (answerOverlap(top.answer, runner.answer) >= CONFLICT_ANSWER_OVERLAP) continue;
    return { allowed: false, reason: 'conflicting_evidence' };
  }

  return { allowed: true, reason: null };
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function fallbackEnabled(env) {
  const value = env?.FALLBACK_ENABLED;
  return value === true || /^(?:1|true|yes|on)$/i.test(String(value || ''));
}

function candidateEvidence(candidate) {
  if (!candidate) return null;
  const prompt = String(candidate.prompt || candidate.source || '').trim();
  const answer = String(candidate.answer || '').trim();
  if (!prompt || !answer) return null;
  return {
    prompt: prompt.slice(0, 1_500),
    answer: answer.slice(0, 2_500),
  };
}

/** The closest evidence passed to the sidecar, de-duplicated and bounded. */
export function fallbackEvidence(reply) {
  const evidence = [];
  const seen = new Set();
  const add = (candidate) => {
    const entry = candidateEvidence(candidate);
    if (!entry || evidence.length >= FALLBACK_MAX_EVIDENCE) return;
    const key = `${entry.prompt}\u0000${entry.answer}`;
    if (seen.has(key)) return;
    seen.add(key);
    evidence.push(entry);
  };

  add(reply?.why?.closest);
  for (const candidate of Array.isArray(reply?.candidates) ? reply.candidates : []) {
    add(candidate);
  }
  return evidence;
}

/**
 * A miss is eligible only when the best candidate has enough lexical coverage
 * plus evidence that the query is actually about the same subject, not just in
 * the same broad topic.
 */
export function eligibleFallback(reply) {
  if (!reply || reply.mode !== 'unknown') return false;

  const closest = reply.why?.closest || null;
  const top = Array.isArray(reply.candidates) ? reply.candidates[0] : null;
  const coverage = Math.max(number(closest?.coverage), number(top?.memoryCoverage), number(top?.lexical?.coverage));
  if (coverage < MIN_COVERAGE) return false;

  const phrasing = number(top?.phrasing?.coverage);
  const semantic = number(top?.semantic?.similarity);
  return phrasing >= MIN_PHRASING_COVERAGE || semantic >= MIN_SEMANTIC_SIMILARITY;
}

/** Shape a private-sidecar answer exactly like the other answer modes. */
export function fallbackReply(fallback, previous) {
  const text = String(fallback?.answer || '').trim();
  if (!text) return null;
  return {
    mode: 'fallback',
    score: 1,
    teacher: null,
    model: fallback.model || 'Qwen3-0.6B local',
    source: null,
    via: 'fallback',
    fallbackLatencyMs: number(fallback.latencyMs),
    tokens: text.split(/\s+/).filter(Boolean),
    chunks: [text],
    why: previous?.why,
  };
}
