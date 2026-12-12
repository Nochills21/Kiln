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
const GENERIC_STEMS = new Set(['giv', 'us', 'tak', 'get', 'kee', 'keep', 'nee', 'wan', 'tel', 'sho', 'use', 'try']);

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

export function analyzeAnswerRequest(prompt) {
  const text = String(prompt || '').replace(/\s+/g, ' ').trim();
  const maxWordsMatch = /\b(?:under|at most|no more than|max(?:imum)?(?:\s+of)?)\s+(\d+)\s+words?\b/i.exec(
    text,
  );
  const oneSentence = /\b(?:in|as|using)\s+(?:a\s+)?(?:single|one)\s+sentence\b|\b(?:single|one)[- ]sentence\b/i.test(
    text,
  );
  const twoSentences = /\b(?:in|as|using)\s+(?:a\s+)?two\s+sentences\b|\btwo[- ]sentences\b/i.test(
    text,
  );
  const threeSentences = /\b(?:in|as|using)\s+(?:a\s+)?three\s+sentences\b|\bthree[- ]sentences\b/i.test(
    text,
  );
  const brief = /\b(?:briefly|concisely|short answer|keep (?:it|the answer) short|in brief)\b/i.test(text);
  const bullets =
    /\b(?:as|in)\s+a\s+(?:bullet(?:ed)?\s+)?list\b|\bgive me a list\b|\blist (?:the|these|them)\b|\bbullet(?:ed| points?)\b|\blist format\b/i.test(
      text,
    );
  const steps = /\bstep[- ]by[- ]step\b|\bnumbered steps?\b/i.test(text);
  const table =
    /\b(?:as|in)\s+a\s+table\b|\bgive me a table\b|\bshow (?:me )?(?:a |the )?table\b|\bcomparison table\b|\bside[- ]by[- ]side\b|\btable format\b|\btabulate\b/i.test(
      text,
    );
  const example =
    /\b(?:worked example|show (?:me )?an? example|give (?:me )?an? (?:worked )?example|provide (?:me )?an? example|for example|for instance|e\.g\.)\b/i.test(
      text,
    );
  const maxSentences = oneSentence ? 1 : twoSentences ? 2 : threeSentences ? 3 : null;
  const maxWords = maxWordsMatch ? Number(maxWordsMatch[1]) : brief && !maxSentences ? 90 : null;
  return {
    format: table ? 'table' : steps ? 'steps' : bullets ? 'bullets' : example ? 'example' : 'prose',
    example,
    maxSentences,
    maxWords,
    constrained: Boolean(maxWords || maxSentences),
  };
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

function cleanEntity(value) {
  return String(value || '')
    .replace(/[`*_]/g, '')
    .replace(/[?.!,;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48);
}

export function comparisonEntities(prompt) {
  let text = String(prompt || '').replace(/\s+/g, ' ').trim();
  // Formatting asks are not part of the compared subjects.
  text = text
    .replace(
      /[?.,;:]?\s*(?:please\s+)?(?:give|show|make|put|present|format)\b[^?]*\btable\b.*$/i,
      '',
    )
    .replace(/\s+(?:as|in|using)\s+(?:a\s+)?(?:markdown\s+)?table\b.*$/i, '')
    .trim();
  const patterns = [
    /(?:what(?:'s| is)?\s+)?(?:the\s+)?difference\s+between\s+(.+?)\s+and\s+(.+)$/i,
    /(?:compare|comparison of)\s+(.+?)\s+(?:and|with|to|vs\.?|versus)\s+(.+)$/i,
    /^(.+?)\s+(?:vs\.?|versus)\s+(.+)$/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const left = cleanEntity(match[1]);
    const right = cleanEntity(match[2]);
    if (left && right && left.toLowerCase() !== right.toLowerCase()) return [left, right];
  }
  return [];
}

function factForEntity(sentence, entity, other) {
  const text = String(sentence || '').trim();
  const lower = text.toLowerCase();
  const needle = entity.toLowerCase();
  const index = lower.indexOf(needle);
  if (index < 0) return null;
  const before = text.slice(0, index).trim();
  if (before && !/^(?:a|an|the|and|while|whereas|but|so)\b/i.test(before)) return null;
  let fact = text.slice(index + entity.length).trim();
  if (other && fact.toLowerCase().includes(other.toLowerCase())) return null;
  fact = fact.replace(/^[,;:]\s*/, '').replace(/[.,;:]+$/g, '').trim();
  return fact.length >= 3 ? fact : null;
}

export function buildComparisonTable(prompt, units) {
  const entities = comparisonEntities(prompt);
  if (entities.length !== 2) return null;
  const [left, right] = entities;
  const evidence = units.map((unit) => unit.text).join(' ');
  const escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const present = (entity) => new RegExp(escaped(entity), 'i').test(evidence);
  if (!present(left) || !present(right)) return null;

  const facts = new Map([
    [left, []],
    [right, []],
  ]);
  const entitySplit = new RegExp(
    String.raw`,\s*(?=(?:${escaped(left)}|${escaped(right)}))`,
    'i',
  );
  for (const unit of units) {
    for (const sentence of splitSentences(unit.text)) {
      const clauses = sentence
        .split(/\s+(?:while|whereas)\s+/i)
        .flatMap((clause) => clause.split(/;\s*/))
        .flatMap((clause) => clause.split(entitySplit));
      for (const clause of clauses) {
        const leftFact = factForEntity(clause, left, right);
        const rightFact = factForEntity(clause, right, left);
        if (leftFact && !facts.get(left).includes(leftFact)) facts.get(left).push(leftFact);
        if (rightFact && !facts.get(right).includes(rightFact)) facts.get(right).push(rightFact);
      }
    }
  }
  const rows = Math.min(facts.get(left).length, facts.get(right).length);
  if (!rows) return null;
  const cell = (value) => String(value).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
  const lines = [`| ${cell(left)} | ${cell(right)} |`, '| --- | --- |'];
  for (let index = 0; index < Math.min(rows, 4); index += 1) {
    lines.push(`| ${cell(facts.get(left)[index])} | ${cell(facts.get(right)[index])} |`);
  }
  return { text: lines.join('\n'), entities };
}

function buildWorkedExample(prompt, units) {
  const code = units.find((unit) => unit.type === 'code');
  if (code && /\b(?:example|code|show|give)\b/i.test(prompt)) {
    return { text: `Example from the evidence:\n\n${code.text}` };
  }
  const texts = units.map((unit) => unit.text);
  const instance = texts.find(
    (text) =>
      /\bfor\s+(?:a|an|the)\s+[^,]{2,80},/i.test(text) &&
      /\b(?:first|then|next|finally|start|begin)\b/i.test(text),
  );
  if (instance) {
    const prefix = /^(For (?:a|an|the) [^,]{2,80}),\s*/i.exec(instance)?.[1] || '';
    const body = prefix ? instance.slice(prefix.length).replace(/^,\s*/, '') : instance;
    const steps = body
      .split(/,\s*(?:then|next|finally|and then)\s+|;\s+/i)
      .map((step) =>
        step
          .replace(/^(?:first|start with|begin by|then|next|finally)\s+/i, '')
          .replace(/[.;:]+$/g, '')
          .trim(),
      )
      .filter(Boolean);
    if (steps.length >= 2) {
      return { text: `${prefix ? `${prefix}\n\n` : ''}${steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}` };
    }
  }
  const explicit = texts.find((text) => /\b(?:for example|for instance|such as|e\.g\.)\b/i.test(text));
  if (explicit) return { text: `Example from the evidence:\n\n${explicit}` };
  return null;
}

function structuredLimitation(request, entities) {
  if (request.format === 'table') {
    if (entities.length === 2) {
      return `I could not build a grounded table for ${entities[0]} and ${entities[1]}: the retrieved evidence does not contain aligned facts for both.`;
    }
    return 'I could not build a table because the retrieved evidence does not identify two things to compare.';
  }
  return 'I could not build a worked example: the retrieved evidence contains no concrete instance I can reproduce without inventing details.';
}

function relevantUnits(units, anchor, keepLead) {
  // A lead memory's first sentence is its direct answer even when its wording
  // has no lexical overlap ("dedupe" for "repeats"). A related memory gets no
  // such trust: if none of its sentences touch the question, its prompt merely
  // looked similar and the whole memory is discarded.
  if (units.length <= 3 && keepLead) return units;
  const anchored = units.filter(
    (unit, index) =>
      (keepLead && index === 0) || unit.type === 'code' || overlap(unit.tokens, anchor) > 0,
  );
  if (!anchored.length) return keepLead ? units : [];
  return units.filter(
    (unit, index) =>
      (keepLead && index === 0) ||
      unit.type === 'code' ||
      anchored.some((other) => other === unit || overlap(unit.tokens, other.tokens) > 0),
  );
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

function constrainAnswer(text, request) {
  if (!request?.constrained) return text;
  let answer = text;
  if (request.maxSentences === 1) {
    const prose = answer
      .replace(/```[\s\S]*?```/g, ' ')
      .split(/\n+/)
      .map((line) => line.replace(/^(?:[-*]|\d+\.)\s+/, '').trim())
      .filter(Boolean)
      .join('; ')
      .replace(/[.;:]+\s*/g, '; ')
      .replace(/;\s*$/, '.')
      .trim();
    if (prose) answer = prose.endsWith('.') ? prose : `${prose}.`;
  } else if (request.maxSentences) {
    const sentences = splitSentences(answer);
    if (sentences.length > request.maxSentences) {
      answer = sentences.slice(0, request.maxSentences).join(' ');
    }
  }
  if (request.maxWords) {
    const words = answer.split(/\s+/).filter(Boolean);
    if (words.length > request.maxWords) {
      answer = words
        .slice(0, request.maxWords)
        .join(' ')
        .replace(/[,;:]$/, '')
        .replace(/[.!?]$/, '');
      answer = `${answer}.`;
    }
  }
  return answer;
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
      claims: [],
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
    // A stored answer can contain sentences taught for a different prompt. A
    // sentence is only part of this answer when it shares a content stem with
    // the question or with the prompt whose answer supplied it. This keeps a
    // relevant memory from dragging in sleep advice or unrelated tasks.
    const anchor = new Set([...queryTokens, ...contentSet(source.source)]);
    const units = dedupe(
      relevantUnits(
        splitAnswer(source.answer, source.source, row.index, Number(source.score) || 0).filter(
          (unit) => unit.type === 'code' || unit.text.split(/\s+/).length >= 3,
        ),
        anchor,
        row === leadRow,
      )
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

  const request = analyzeAnswerRequest(prompt);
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
  if (request.format === 'steps' && !/^\d+\./m.test(answer)) {
    answer = answer
      .split('\n')
      .filter(Boolean)
      .map((line, index) => `${index + 1}. ${line.replace(/^[-*]\s+/, '').replace(/^\d+\.\s+/, '')}`)
      .join('\n');
    structured = true;
  }
  if (request.format === 'bullets' && !structured && !/^[-*]\s+/m.test(answer)) {
    const bullets = selected.flatMap((entry) => entry.units).map((unit) => `- ${unit.text}`);
    if (bullets.length >= 2) {
      answer = bullets.join('\n');
      structured = true;
    }
  }
  const evidenceUnits = selected.flatMap((entry) => entry.units);
  if (request.format === 'table' && !request.constrained) {
    const table = buildComparisonTable(prompt, evidenceUnits);
    if (table) {
      answer = table.text;
      structured = true;
    } else {
      answer = `${answer}\n\n${structuredLimitation(request, comparisonEntities(prompt))}`;
    }
  } else if (request.format === 'example' && !request.constrained) {
    const example = buildWorkedExample(prompt, evidenceUnits);
    if (example) {
      answer = example.text;
      structured = true;
    } else {
      answer = `${answer}\n\n${structuredLimitation(request, [])}`;
    }
  }
  answer = trimToLimit(answer).trim();
  const sources = selected.map((entry) => entry.source);
  const composed = sources.length > 1 || structured;
  if (composed && !request.constrained && !['table', 'example'].includes(request.format)) {
    answer = `${recallOpener(intent)}\n\n${answer}`;
  }
  answer = constrainAnswer(answer, request).trim();
  return {
    answer,
    composed,
    structured,
    intent,
    sources,
    lead: leadRow?.source?.source || primary.source,
    leadCoverage: Number((leadRow?.coverage || 0).toFixed(3)),
    sourceCount: sources.length,
    request,
    claims: selected.flatMap((entry) =>
      entry.units.map((unit) => ({ text: unit.text, source: entry.source, type: unit.type })),
    ),
  };
}
