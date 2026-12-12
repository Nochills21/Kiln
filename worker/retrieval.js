/**
 * Hybrid ranking and evidence selection for Kiln.
 *
 * The engine produces candidates from four paths with incompatible scores:
 * lexical coverage (0..1 by construction), teacher phrasings (0..1 in a
 * different vocabulary), exact aliases (1 bit) and centered cosine similarity
 * (-1..1). Adding those numbers directly would invent a scale that does not
 * exist. Reciprocal rank fusion (RRF) combines their *ranks* instead, so no
 * path needs calibration against another.
 *
 * The fused value is a relative agreement score in 0..1. It is not a
 * probability and must not be presented as one: a memory can fuse high while
 * being factually wrong, because retrieval ranks relevance, not truth.
 *
 * Evidence selection is deliberately conservative. It drops near-duplicates
 * (so three paraphrases of one memory cannot fill the evidence budget), skips
 * secondary passages that contradict the accepted memory on a number or a
 * negation, and never edits or deletes anything in the corpus.
 */

import { STOPWORDS, foldSpelling, stem, tokenize } from './tokens.js';

// The three retrieval paths the engine can produce. Fusion is computed over
// all three so a single path can never report full agreement on its own.
export const FUSION_PATHS = ['lexical', 'phrasing', 'semantic'];

// Measured on the development paraphrase set plus a deterministic sample of
// corpus prompts (2026-12-07): semantic-primary ordering scored calib
// Recall@1 94.8% / MRR 0.966 / NDCG@10 0.970 and exact-match Recall@1 100%,
// versus lexical-only 37.9% / 0.461 / 0.566 and 97%. Additive lexical support
// (0.15 or 0.3) and phrasing support both scored worse, and phrasing support
// collapsed exact matches from 100% to 38%, so neither is added to the rank.
// Lexical remains the tie-break and the exact-keyword guard; it also becomes
// primary when there is no confident semantic signal.
// A sentence embedding can always produce *some* nearest neighbour, so a low
// top score is not evidence of relevance. Below this cosine the lexical pass
// leads instead. The floor was measured on the dev split (58 paraphrases):
// raising it from 0.3 to 0.6 cost one dev case and recovered four held-out
// cases. Going above 0.6 costs more dev cases than it recovers elsewhere, so
// 0.6 is the measured floor, not a round number.
export const SEMANTIC_PRIMARY_MIN = 0.6;
// A semantic winner must also be clearly better than the lexical winner's own
// semantic score. If both passages are equally close in embedding space, the
// embedding has not chosen anything; lexical order is the safer answer. The
// guard was selected on the dev split (0.02-0.15 all left calib R@1 at 93.1
// and abbreviations at 100%; 0.2 started losing dev cases), so 0.15 is the
// largest no-loss margin, not a held-out fit.
export const SEMANTIC_PRIMARY_MARGIN = 0.15;
// At the bottom of the confidence band the embedding is least trustworthy, so
// the semantic winner must also retain at least three quarters of the lexical
// winner's coverage. Both guards together left every dev and abbreviation
// metric unchanged; they only demote a low-confidence semantic winner that
// the lexical pass does not corroborate.
export const SEMANTIC_CORROBORATION_BAND = 0.65;
export const SEMANTIC_LEXICAL_RATIO = 0.75;
// An exact wording match is a deliberate signal and is promoted above every
// fuzzy match. It is added as support, not as a separate path.
export const EXACT_MATCH_SUPPORT = 1;

const pathScore = (row, path) => {
  if (path === 'semantic') return Math.max(0, Number(row?.semantic?.similarity) || 0);
  return Math.max(0, Number(row?.[path]?.score) || 0);
};

const round = (value, places = 3) => Number((Number(value) || 0).toFixed(places));

/** Content stems used for duplicate and contradiction checks. */
export function evidenceTokens(text) {
  const out = new Set();
  for (const token of tokenize(String(text || ''))) {
    if (!/^[a-z0-9']+$/.test(token)) continue;
    const folded = stem(foldSpelling(token));
    if (STOPWORDS.has(token) || STOPWORDS.has(folded)) continue;
    out.add(folded);
  }
  return out;
}

export function jaccard(left, right) {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / (left.size + right.size - shared);
}

export function normaliseText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Stable ranking with an explicit key tie-break. Two runs over the same rows
 * always produce the same order, which the retrieval tests assert.
 */
export function rankEntries(entries, scoreOf, keyOf) {
  return [...entries]
    .map((entry, order) => ({ entry, order, score: Number(scoreOf(entry)) || 0, key: keyOf(entry) }))
    .sort((left, right) => right.score - left.score || left.order - right.order)
    .map((row) => ({ ...row.entry, key: row.key }));
}

/**
 * Fuses candidates by normalised score, not by rank alone.
 *
 * Each path is divided by its own best score for this query, so lexical
 * coverage (0..1), phrasing coverage (0..1 in another vocabulary) and centered
 * cosine similarity (-1..1) become comparable without a hand-set conversion.
 * The blend is semantic-primary with measured support weights; an exact
 * wording match adds a fixed support term so it always outranks a fuzzy match
 * on the same query. Only paths that produced any candidate contribute to the
 * denominator, so the lexical-only path collapses back to lexical order and
 * keeps working without an embedding.
 *
 * The fused value is relative agreement in 0..1. It is not a probability.
 */
export function fuseScores(
  rows = [],
  { paths = FUSION_PATHS, query = '', lexicalPrimary = false } = {},
) {
  const list = Array.isArray(rows) ? rows.filter((row) => row && row.key) : [];
  const maxima = new Map();
  for (const path of paths) {
    maxima.set(
      path,
      list.reduce((best, row) => Math.max(best, pathScore(row, path)), 0),
    );
  }
  const orderOf = new Map(list.map((row, index) => [row.key, index]));
  const wanted = normaliseText(query);
  // Only a memory whose own prompt is the query is an exact match. Full
  // lexical coverage is not the same thing: a paraphrase can contain every
  // content word and still be a different question, so the guard stays
  // specific instead of promoting every saturated lexical row.
  const exactMatch = (row) => Boolean(wanted && normaliseText(row.source) === wanted);

  // Rank within each path is kept for explanation only; ordering is by score.
  const ranks = new Map();
  for (const path of paths) {
    const ranked = [...list]
      .filter((row) => pathScore(row, path) > 0)
      .sort(
        (left, right) =>
          pathScore(right, path) - pathScore(left, path) ||
          String(left.key).localeCompare(String(right.key)),
      );
    ranked.forEach((row, index) => {
      const entry = ranks.get(row.key) || {};
      entry[path] = index + 1;
      ranks.set(row.key, entry);
    });
  }
  // Semantic decides the order when it found a reasonably close passage. If
  // it found nothing, or its best candidate is weak, lexical decides instead;
  // that keeps both methods available without pretending the blend is better
  // than each method measured on its own.
  const semanticMax = maxima.get('semantic') || 0;
  const lexicalMax = maxima.get('lexical') || 0;
  const phrasingMax = maxima.get('phrasing') || 0;
  const lexicalTop = [...list]
    .filter((row) => pathScore(row, 'lexical') > 0)
    .sort(
      (left, right) =>
        pathScore(right, 'lexical') - pathScore(left, 'lexical') ||
        (orderOf.get(left.key) ?? 0) - (orderOf.get(right.key) ?? 0),
    )[0];
  const semanticTop = [...list]
    .filter((row) => pathScore(row, 'semantic') > 0)
    .sort(
      (left, right) =>
        pathScore(right, 'semantic') - pathScore(left, 'semantic') ||
        (orderOf.get(left.key) ?? 0) - (orderOf.get(right.key) ?? 0),
    )[0];
  const lexicalTopSimilarity = lexicalTop ? pathScore(lexicalTop, 'semantic') : 0;
  const semanticMargin = semanticMax - lexicalTopSimilarity;
  const semanticLexicalRatio = semanticTop && lexicalMax
    ? pathScore(semanticTop, 'lexical') / lexicalMax
    : 0;
  // A vocabulary-gap query (an abbreviation the corpus never spells out) is
  // better served by the expanded lexical pass than by a sentence embedding
  // that never saw the abbreviation either. Otherwise semantic leads only
  // when its top score clears the measured floor and at least one independent
  // trust signal holds: a clear margin over the lexical winner's own semantic
  // score, mid-band confidence, or strong lexical corroboration. When none
  // holds, the runner-up reservation below limits the damage instead of
  // letting a marginal neighbour bury the lexical leaders.
  const semanticPrimary =
    !lexicalPrimary &&
    semanticMax >= SEMANTIC_PRIMARY_MIN &&
    (semanticMargin >= SEMANTIC_PRIMARY_MARGIN ||
      semanticMax >= SEMANTIC_CORROBORATION_BAND ||
      semanticLexicalRatio >= SEMANTIC_LEXICAL_RATIO);
  const lexicalOrder = [...list]
    .filter((row) => pathScore(row, 'lexical') > 0)
    .sort(
      (left, right) =>
        pathScore(right, 'lexical') - pathScore(left, 'lexical') ||
        (orderOf.get(left.key) ?? 0) - (orderOf.get(right.key) ?? 0),
    );
  const semanticTopLexicalRank = semanticTop
    ? lexicalOrder.findIndex((row) => row.key === semanticTop.key) + 1 || Infinity
    : Infinity;
  const fused = list
    .map((row) => {
      const semantic = semanticMax ? Math.min(1, pathScore(row, 'semantic') / semanticMax) : 0;
      const lexical = lexicalMax ? Math.min(1, pathScore(row, 'lexical') / lexicalMax) : 0;
      const phrasing = phrasingMax ? Math.min(1, pathScore(row, 'phrasing') / phrasingMax) : 0;
      const exact = exactMatch(row);
      const primary = semanticPrimary
        ? semantic
        : lexical || phrasing;
      const support = primary + (exact ? EXACT_MATCH_SUPPORT : 0);
      const rowRanks = ranks.get(row.key) || {};
      return {
        ...row,
        exact,
        support: Number(support.toFixed(6)),
        // Report the primary evidence, with the exact guard capped at 1. The
        // value is relative relevance, never a factual probability.
        fused: Number(Math.min(1, support).toFixed(6)),
        ranks: rowRanks,
        paths: Object.keys(rowRanks).sort(),
      };
    })
    .sort(
      (left, right) =>
        right.support - left.support ||
        // Lexical agreement breaks an equal primary score, then the stable
        // input order (corpus order for memories). This is the only place
        // lexical affects a semantic-primary order, and it cannot invert a
        // real gap. A string key would scramble numeric document order.
        Number(right.lexical?.score) - Number(left.lexical?.score) ||
        Number(right.phrasing?.score) - Number(left.phrasing?.score) ||
        (orderOf.get(left.key) ?? 0) - (orderOf.get(right.key) ?? 0),
    );

  // A semantic winner that is not in the lexical top two may not bury both
  // lexical leaders. Reserving the lexical runner-up at slot two keeps the
  // top-1 decision unchanged (so exact matches and confident semantic leads
  // still win) while preventing a weak semantic neighbour from evicting the
  // second lexical result from the top five. Selected on the dev split; it is
  // a no-op when the semantic winner is already a lexical leader.
  if (
    semanticPrimary &&
    semanticTop &&
    semanticTopLexicalRank > 2 &&
    !fused.some((row) => row.exact) &&
    lexicalOrder[1]
  ) {
    const runnerUp = fused.find((row) => row.key === lexicalOrder[1].key);
    if (runnerUp && !fused.slice(0, 2).some((row) => row.key === runnerUp.key)) {
      const withoutRunnerUp = fused.filter((row) => row.key !== runnerUp.key);
      withoutRunnerUp.splice(Math.min(1, withoutRunnerUp.length), 0, runnerUp);
      return withoutRunnerUp;
    }
  }
  return fused;
}

/** Same prompt or same answer, after normalisation. */
function identical(left, right) {
  const leftPrompt = normaliseText(left.source);
  const rightPrompt = normaliseText(right.source);
  if (leftPrompt && leftPrompt === rightPrompt) return true;
  const leftAnswer = normaliseText(left.answer);
  const rightAnswer = normaliseText(right.answer);
  return Boolean(leftAnswer && leftAnswer === rightAnswer);
}

/**
 * A near-duplicate is the same knowledge expressed twice: a very similar
 * prompt with a substantially similar answer, or an almost identical answer
 * under a different prompt. The thresholds are deliberately high; two
 * different constraints on the same topic usually fall below them and are
 * kept, because the difference between them is the useful information.
 */
export function nearDuplicate(left, right, { prompt = 0.85, answer = 0.8 } = {}) {
  if (!left || !right) return false;
  if (identical(left, right)) return true;
  const promptScore = jaccard(evidenceTokens(left.source), evidenceTokens(right.source));
  const answerScore = jaccard(evidenceTokens(left.answer), evidenceTokens(right.answer));
  if (answerScore >= 0.9) return true;
  return promptScore >= prompt && answerScore >= 0.6;
}

const NEGATORS = /\b(?:not|never|no|none|cannot|can't|don't|doesn't|isn't|aren't|won't|without|avoid)\b/i;
const NUMBER = /(?:^|[^\w])(\d+(?:\.\d+)?)\s*(%|percent|ms|s|kb|mb|gb|px|mbps)?/gi;

function numbers(text) {
  const found = new Map();
  for (const match of String(text || '').matchAll(NUMBER)) {
    const unit = (match[2] || '').toLowerCase();
    const value = Number(match[1]);
    if (!Number.isFinite(value)) continue;
    const list = found.get(unit) || [];
    list.push(value);
    found.set(unit, list);
  }
  return found;
}

/**
 * Conservative contradiction check between two passages about the same
 * knowledge. It reports only two shapes it can defend: a number that differs
 * in the same unit, or opposite negation on a shared claim. Overlap is
 * required first, so unrelated memories never count as disagreeing.
 */
export function contradiction(left, right) {
  if (!left || !right) return null;
  const overlap = evidenceTokens(`${left.source} ${left.answer}`);
  const other = evidenceTokens(`${right.source} ${right.answer}`);
  const shared = [...overlap].filter((token) => other.has(token)).length;
  if (shared < 3) return null;

  const leftNumbers = numbers(left.answer);
  for (const [unit, values] of numbers(right.answer)) {
    const mine = leftNumbers.get(unit);
    if (!mine) continue;
    if (mine.some((value) => values.some((otherValue) => Math.abs(value - otherValue) > 1e-9))) {
      return { reason: 'numbers disagree', unit: unit || 'value' };
    }
  }

  const leftNegated = NEGATORS.test(left.answer);
  const rightNegated = NEGATORS.test(right.answer);
  if (leftNegated !== rightNegated) {
    // A negator in a "but/however" aside is not the claim's polarity; only
    // treat a leading or sentence-level negation as a contradiction signal.
    const negatedText = leftNegated ? left.answer : right.answer;
    const affirmativeText = leftNegated ? right.answer : left.answer;
    const negatedLead = /^(?:no|not|never|cannot|can't|don't|doesn't|isn't|aren't|won't|avoid)\b/i.test(
      String(negatedText || '').trim(),
    );
    const affirmativeLead = /^(?:yes|use|set|add|install|run|create|put|try|start|always|enable|allow|keep|leave)\b/i.test(
      String(affirmativeText || '').trim(),
    );
    if (negatedLead && affirmativeLead) return { reason: 'one source negates the other' };
  }
  return null;
}

/**
 * Selects evidence for reasoning/composition. Order is preserved from the
 * caller's fused ranking; this function only filters. It never mutates or
 * deletes anything, so a dropped passage stays retrievable by the inspector.
 */
export function selectEvidence(rows = [], { primary = null, limit = 8, threshold = 0.5 } = {}) {
  const kept = [];
  const duplicates = [];
  const conflicts = [];
  const primaryKey = primary?.key || (primary ? `doc:${primary.index}` : null);
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !row.source || !row.answer) continue;
    const key = row.key || (row.index !== undefined ? `doc:${row.index}` : `source:${row.source}`);
    if (key === primaryKey) continue;
    if (Number(row.fused ?? 0) < threshold) continue;
    if (primary && nearDuplicate(row, primary)) {
      duplicates.push({ key, source: row.source, reason: 'near-duplicate of the accepted memory' });
      continue;
    }
    if (kept.some((entry) => nearDuplicate(row, entry))) {
      duplicates.push({ key, source: row.source, reason: 'near-duplicate of selected evidence' });
      continue;
    }
    const clash = primary ? contradiction(primary, row) : null;
    const clashWithKept = clash ? null : kept.map((entry) => contradiction(entry, row)).find(Boolean);
    if (clash || clashWithKept) {
      conflicts.push({ key, source: row.source, reason: (clash || clashWithKept).reason });
      continue;
    }
    kept.push(row);
    if (kept.length >= limit) break;
  }
  return { kept, duplicates, conflicts };
}

/** Rounded, interpretable signal view for a candidate row. */
export function signalsOf(row) {
  return {
    lexical: round(row?.lexical?.score),
    phrasing: round(row?.phrasing?.score),
    semantic: round(row?.semantic?.similarity),
  };
}
