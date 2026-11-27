/**
 * Grounded composition for Kiln.
 *
 * Retrieval finds memories; this module decides how they fit together. It does
 * not call a teacher or invent facts. It splits trained answers into sentences
 * and code blocks, checks that a related memory covers the question rather than
 * merely sharing a word, picks the lead by what the question asks for, and
 * labels an added memory as an alternative or a caveat.
 *
 * The output is still grounded in the corpus: every sentence comes from a
 * memory, and the reply metadata names the memories that contributed.
 */

import { STOPWORDS, foldSpelling, stem, tokenize } from './tokens.js';
import { recallOpener, recallTransition } from './personality.js';

const MAX_SOURCES = 3;
const MAX_UNITS = 7;
const MAX_CHARS = 1_400;
const MIN_SOURCE_COVERAGE = 0.6;
const MIN_RELATED_SCORE = 0.35;
const LEAD_MARGIN = 0.25;
// Crude stems of ordinary action words. They should not make two memories look
// like they cover the same constraint ("giving" vs "checking a page").
const GENERIC_STEMS = new Set(['giv', 'us', 'mak', 'tak', 'get', 'kee', 'nee', 'wan', 'tel', 'sho']);

const METHOD_START =
  /^(?:use|set|add|install|run|create|put|try|start|begin|open|write|make|keep|choose|enable|disable|apply|configure|import|replace|remove|update|validate|escape|monitor|wrap|call|check|define|pass|store|render|deploy)\b/i;
const CAVEAT_START =
  /^(?:output|yes|no|it depends|that depends|not necessarily|sometimes|generally|usually|only|however|but)\b/i;

function contentSet(text) {
  const out = new Set();
  for (const token of tokenize(text)) {
    if (!/^[a-z0-9']+$/.test(token)) continue;
    const folded = stem(foldSpelling(token));
    if (STOPWORDS.has(token) || STOPWORDS.has(folded) || GENERIC_STEMS.has(folded)) continue;
    out.add(folded);
  }
  return out;
}

function overlap(left, right) {
  let count = 0;
  for (const token of left) if (right.has(token)) count += 1;
  return count;
}

function detectIntent(prompt) {
  const text = String(prompt || '').toLowerCase().trim();
  if (/\b(?:vs\.?|versus|difference|compare|compared|better)\b/.test(text)) return 'compare';
  if (/^(?:why|what causes|how come)\b/.test(text)) return 'why';
  if (
    /^(?:how|what(?:'s| is) the (?:best|easiest|fastest|right|safest) way|show me how|teach me how)\b/.test(
      text,
    ) ||
    /\bstep[- ]by[- ]step\b/.test(text)
  ) {
    return 'how';
  }
  if (/^(?:can|could|should|does|do|is|are|will|would|did|has|have)\b/.test(text)) return 'yesno';
  if (/^(?:list|give me|name|examples?|ideas?|ways?|tips?)\b/.test(text)) return 'list';
  return 'what';
}

function splitSentences(text) {
  const guarded = String(text)
    .replace(/\b(e\.g|i\.e|etc|vs|mr|mrs|ms|dr)\./gi, '$1<dot>')
    .replace(/(\d)\.(\d)/g, '$1<dot>$2');
  const parts = guarded.match(/[^.!?]+(?:[.!?]+["')\]]*|$)/g) || [guarded];
  return parts.map((part) => part.replace(/<dot>/g, '.').trim()).filter(Boolean);
}

function makeUnit(text, type, source, sourceIndex, sourceScore) {
  const clean = String(text || '').trim();
  if (!clean) return null;
  return {
    text: clean,
    type,
    source,
    sourceIndex,
    sourceScore,
    tokens: contentSet(clean.replace(/```[\s\S]*?```/g, ' ')),
  };
}

function splitAnswer(answer, source, sourceIndex, sourceScore) {
  const text = String(answer || '').trim();
  const units = [];
  const fences = [...text.matchAll(/```[\s\S]*?```/g)];
  let cursor = 0;

  const pushProse = (raw) => {
    const lines = raw
      .replace(/\r/g, '')
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);

    for (const line of lines) {
      const marker = /^([-*]|\d+\.)\s+/.exec(line);
      const body = marker ? line.slice(marker[0].length) : line;
      const sentences = splitSentences(body);
      let pending = '';
      for (const sentence of sentences) {
        pending = pending ? `${pending} ${sentence}` : sentence;
        if (pending.split(/\s+/).length < 3) continue;
        const unit = makeUnit(pending, marker ? 'bullet' : 'prose', source, sourceIndex, sourceScore);
        if (unit) units.push(unit);
        pending = '';
      }
      if (pending) {
        if (units.length && units.at(-1).source === source && units.at(-1).type !== 'code') {
          units.at(-1).text = `${units.at(-1).text} ${pending}`.trim();
          units.at(-1).tokens = contentSet(units.at(-1).text);
        } else {
          const unit = makeUnit(pending, marker ? 'bullet' : 'prose', source, sourceIndex, sourceScore);
          if (unit) units.push(unit);
        }
      }
    }
  };

  for (const match of fences) {
    pushProse(text.slice(cursor, match.index));
    const unit = makeUnit(match[0], 'code', source, sourceIndex, sourceScore);
    if (unit) units.push(unit);
    cursor = match.index + match[0].length;
  }
  pushProse(text.slice(cursor));
  return units;
}

function unitScore(unit, queryTokens) {
  const hits = overlap(queryTokens, unit.tokens);
  const coverage = queryTokens.size ? hits / queryTokens.size : 0;
  const positionBonus = Math.max(0, 0.3 - unit.sourceIndex * 0.05);
  const typeBonus = unit.type === 'code' ? 0.5 : unit.type === 'bullet' ? 0.1 : 0;
  return unit.sourceScore * 1.4 + hits * 0.7 + coverage * 1.2 + positionBonus + typeBonus;
}

function mechanismLike(source) {
  const text = String(source.answer || '').toLowerCase();
  return (
    /\b(?:moves|works by|because|instead of|means|process|pulls|pushes|converts|uses|causes|leads to|so that|which is why)\b/.test(
      text,
    ) || /\b(?:is|are)\s+(?:a|an|the)\b/.test(text)
  );
}

function firstUnit(source) {
  return splitAnswer(source.answer, source.source, 0, source.score)[0];
}

function answerFit(source, queryTokens, intent) {
  const answerTokens = contentSet(source.answer);
  const hits = overlap(queryTokens, answerTokens);
  const first = firstUnit(source)?.text || '';
  const mechanism = mechanismLike(source);
  const caveat = CAVEAT_START.test(first) || /\b(?:but|however|only if|unless|caveat)\b/.test(first);
  const direct = /^(?:yes|no|it depends|that depends)\b/i.test(first);
  let fit = source.score * 1.5 + hits * 0.35;
  if (intent === 'how' || intent === 'why' || intent === 'what') fit += mechanism ? 0.55 : 0;
  if (intent === 'yesno') fit += direct ? 0.55 : 0;
  if (intent !== 'yesno' && caveat) fit -= 0.45;
  return fit;
}

function sourceCoversQuery(source, queryTokens) {
  const promptTokens = contentSet(source.source);
  const hits = overlap(queryTokens, promptTokens);
  const needed = Math.min(2, queryTokens.size);
  if (hits < needed) return false;
  const coverage = queryTokens.size ? hits / queryTokens.size : 0;
  // One missing word can be a harmless paraphrase ("heats" vs "work"); two
  // usually mean the memory is about a different constraint or product.
  if (queryTokens.size - hits > 1) return false;
  if (coverage < MIN_SOURCE_COVERAGE && !(queryTokens.size <= 1 && hits === queryTokens.size)) {
    return false;
  }
  return true;
}

function dedupe(units) {
  const kept = [];
  for (const unit of units) {
    const duplicate = kept.some((other) => {
      if (other.type === 'code' || unit.type === 'code') return other.text === unit.text;
      if (!unit.tokens.size || !other.tokens.size) return false;
      const shared = overlap(unit.tokens, other.tokens);
      return shared / Math.min(unit.tokens.size, other.tokens.size) >= 0.8;
    });
    if (!duplicate) kept.push(unit);
  }
  return kept;
}

function renderUnits(units) {
  const blocks = [];
  let prose = [];

  const flush = () => {
    if (!prose.length) return;
    blocks.push(prose.join(' '));
    prose = [];
  };

  for (const unit of units) {
    if (unit.type === 'code') {
      flush();
      blocks.push(unit.text);
    } else if (unit.type === 'bullet') {
      flush();
      blocks.push(`- ${unit.text}`);
    } else {
      prose.push(unit.text);
    }
  }
  flush();
  return blocks.join('\n\n').trim();
}

function transitionFor(source, intent) {
  const first = splitAnswer(source.answer, source.source, 0, source.score)[0];
  const firstText = first?.text || '';
  const caveat = CAVEAT_START.test(firstText) || /\b(?:but|however|unless|only if)\b/i.test(firstText);
  if (caveat) return recallTransition('caveat');
  if (intent === 'how' && (first?.type === 'code' || METHOD_START.test(firstText))) {
    return recallTransition('alternative');
  }
  if (intent === 'compare') return recallTransition('comparison');
  return recallTransition('related');
}

function withPrefix(prefix, body) {
  if (!body) return '';
  if (body.startsWith('```')) return `${prefix.trim()}\n\n${body}`;
  return `${prefix}${body}`;
}

function trimToLimit(text) {
  if (text.length <= MAX_CHARS) return text;
  const cut = text.slice(0, MAX_CHARS);
  const end = Math.max(cut.lastIndexOf('\n\n'), cut.lastIndexOf('. '), cut.lastIndexOf(';\n'));
  return `${cut.slice(0, end > 200 ? end : MAX_CHARS).trim()}…`;
}

/**
 * Compose a reply from the accepted memory plus related memories.
 * Returns the original answer when no second source truly fits.
 */
export function composeGroundedReply({ prompt, primary, related = [] }) {
  const queryTokens = contentSet(prompt);
  const intent = detectIntent(prompt);
  if (!primary?.answer || !primary.source) {
    return {
      answer: primary?.answer || '',
      composed: false,
      intent,
      sources: primary ? [primary.source] : [],
      lead: primary?.source || null,
    };
  }

  const candidates = [primary];
  const seenSources = new Set([primary.source]);
  for (const source of Array.isArray(related) ? related : []) {
    if (!source?.answer || !source.source || seenSources.has(source.source)) continue;
    if ((Number(source.score) || 0) < MIN_RELATED_SCORE) continue;
    if (!sourceCoversQuery(source, queryTokens)) continue;
    seenSources.add(source.source);
    candidates.push(source);
    if (candidates.length >= MAX_SOURCES) break;
  }

  const coverageOf = (source) => {
    if (!queryTokens.size) return 0;
    return overlap(queryTokens, contentSet(source.source)) / queryTokens.size;
  };
  const ranked = candidates
    .map((source, index) => ({
      source,
      index,
      fit: answerFit(source, queryTokens, intent),
      coverage: coverageOf(source),
    }))
    .sort((left, right) => right.fit - left.fit || right.coverage - left.coverage);
  const primaryRow = ranked.find((row) => row.source === primary);
  const top = ranked[0];
  const primaryFirst = firstUnit(primary)?.text || '';
  const primaryIsCaveat =
    CAVEAT_START.test(primaryFirst) || /\b(?:but|however|only if|unless)\b/i.test(primaryFirst);
  // If the user named a constraint the accepted memory does not cover ("with
  // flexbox"), a memory that does cover it leads. If the accepted memory is a
  // narrow caveat, a general mechanism memory can lead instead.
  const moreSpecific = ranked.find(
    (row) => row !== primaryRow && row.coverage - (primaryRow?.coverage || 0) >= 0.24,
  );
  const shouldSwitch =
    !moreSpecific &&
    top &&
    primaryRow &&
    top.source !== primary &&
    intent !== 'yesno' &&
    primaryIsCaveat &&
    mechanismLike(top.source) &&
    top.fit - primaryRow.fit >= LEAD_MARGIN;
  const leadRow = moreSpecific || (shouldSwitch ? top : primaryRow || top);

  const selected = [];
  const addSource = (row, transition) => {
    const source = row.source;
    const units = dedupe(
      splitAnswer(source.answer, source.source, row.index, Number(source.score) || 0)
        .filter((unit) => unit.type === 'code' || unit.text.split(/\s+/).length >= 3)
        .sort((left, right) => {
          if (unitScore(right, queryTokens) !== unitScore(left, queryTokens)) {
            return unitScore(right, queryTokens) - unitScore(left, queryTokens);
          }
          return 0;
        })
        .slice(0, 4),
    )
      // Restore the author's order after choosing the useful sentences.
      .sort((left, right) => source.answer.indexOf(left.text) - source.answer.indexOf(right.text));
    if (!units.length) return false;
    const body = renderUnits(units);
    if (!body) return false;
    selected.push({ source: source.source, text: withPrefix(transition, body), units });
    return true;
  };

  addSource(leadRow, '');
  const remaining = ranked.filter((row) => row !== leadRow);
  for (const row of remaining) {
    if (selected.length >= MAX_SOURCES) break;
    addSource(row, transitionFor(row.source, intent));
  }

  let answer = selected.map((entry) => entry.text).join('\n\n').trim();
  let structured = false;
  const only = selected.length === 1 ? selected[0] : null;
  if (
    only &&
    ['how', 'list', 'compare'].includes(intent) &&
    only.units.length >= 2 &&
    !only.units.some((unit) => unit.type === 'code')
  ) {
    // One memory can still be analyzed into its separate points. The sentences
    // are unchanged; the shape is chosen for the question instead of echoing a
    // stored paragraph.
    answer = only.units.map((unit) => `- ${unit.text}`).join('\n');
    structured = true;
  }
  answer = trimToLimit(answer).trim();
  const sources = selected.map((entry) => entry.source);
  const composed = sources.length > 1 || structured;
  if (composed) answer = `${recallOpener(intent)}\n\n${answer}`;
  return {
    answer,
    composed,
    structured,
    intent,
    sources,
    lead: leadRow?.source?.source || primary.source,
    leadCoverage: Number((leadRow?.coverage || 0).toFixed(3)),
    sourceCount: sources.length,
  };
}
