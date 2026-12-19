/**
 * Deterministic reasoning tools and answer-evidence checks.
 *
 * This module does not generate prose with a model. It handles only questions
 * whose values or premises can be read explicitly, returns null otherwise, and
 * keeps the original question untouched. Arithmetic is computed, logic is
 * derived from the stated premises only, and evidence claims are checked
 * against the memories they came from.
 */

import { UNITS } from './tools.js';
import { contradiction } from './retrieval.js';

const NUMBER = '\\d+(?:\\.\\d+)?';
const UNIT_ALIAS = Object.keys(UNITS).join('|');

function formatNumber(value) {
  if (!Number.isFinite(value)) return null;
  const rounded = Math.round(value * 1e6) / 1e6;
  return String(rounded);
}

function normalise(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// Deterministic solvers must account for every numeric operand in the prompt.
// Otherwise a recognisable sub-expression can silently ignore an extra
// quantity or condition and return a confidently wrong result.
function numbersMatch(text, expected) {
  const actual = [...String(text).matchAll(new RegExp(NUMBER, 'g'))].map((match) => Number(match[0]));
  return actual.length === expected.length && actual.every((value, index) => value === expected[index]);
}

function rank(text, start, end, value) {
  return { start, end, value, text: text.slice(start, end) };
}

function collect(text, specs) {
  const found = [];
  for (const spec of specs) {
    const regex = new RegExp(spec.source, spec.flags || 'gi');
    let match;
    while ((match = regex.exec(text))) {
      const raw = match[spec.group || 1];
      const relative = match[0].indexOf(raw);
      if (!raw || relative < 0) continue;
      const start = match.index + relative;
      found.push({
        start,
        end: start + raw.length,
        value: Number(raw),
        kind: spec.kind,
        sign: typeof spec.sign === 'function' ? spec.sign(match[0]) : spec.sign,
        priority: spec.priority || 0,
      });
    }
  }
  return found.sort((left, right) => right.priority - left.priority || left.start - right.start);
}

function overlap(left, right) {
  return left.start < right.end && right.start < left.end;
}

function chooseNonOverlapping(ops) {
  const chosen = [];
  for (const op of ops) {
    if (chosen.some((other) => overlap(op, other))) continue;
    chosen.push(op);
  }
  return chosen.sort((left, right) => left.start - right.start);
}

function allNumbersCovered(text, spans) {
  for (const match of text.matchAll(new RegExp(NUMBER, 'g'))) {
    const start = match.index;
    const end = start + match[0].length;
    if (!spans.some((span) => start >= span.start && end <= span.end)) return false;
  }
  return true;
}

/**
 * A chain only runs when it has a stated starting amount and at least two
 * ordered operations. Every number in the prompt must belong to the chain;
 * otherwise a condition was ignored and the tool returns null.
 */
export function chainAnswer(prompt) {
  const text = normalise(prompt);
  if (!text || text.length > 500) return null;
  const initial = [
    /(?:start(?:s|ing)? with|begin with|you have|costs?|cost|price(?: is)?|priced at|bill is)\s+\$?(\d+(?:\.\d+)?)/i,
  ]
    .map((regex) => regex.exec(text))
    .filter(Boolean)
    .sort((left, right) => left.index - right.index)[0];
  if (!initial) return null;
  const initialValue = Number(initial[1]);
  const initialStart = initial.index + initial[0].indexOf(initial[1]);
  const initialSpan = { start: initialStart, end: initialStart + initial[1].length };

  const ops = chooseNonOverlapping(
    collect(text, [
      {
        source: `(${NUMBER})\\s*%\\s*(?:off|discount(?:ed)?)`,
        kind: 'percent',
        sign: -1,
        priority: 10,
      },
      {
        source: `(${NUMBER})\\s*%\\s*(?:tax|tip|increase|markup)`,
        kind: 'percent',
        sign: 1,
        priority: 10,
      },
      {
        source: `(${NUMBER})\\s*%\\s*(?:decrease|reduction|lower)`,
        kind: 'percent',
        sign: -1,
        priority: 10,
      },
      {
        source: `(?:increase|decrease|raise|lower|reduce)\\s+(?:it\\s+)?by\\s+(${NUMBER})\\s*%`,
        kind: 'percent',
        sign: (value) => (/increase|raise/i.test(value) ? 1 : -1),
        priority: 10,
      },
      {
        source: `(?:add|plus)\\s+(?:a\\s+)?\\$?(${NUMBER})\\b`,
        kind: 'amount',
        sign: 1,
        priority: 5,
      },
      {
        source: `(?:subtract|remove|minus|decrease by|reduce by)\\s+\\$?(${NUMBER})\\b`,
        kind: 'amount',
        sign: -1,
        priority: 5,
      },
      {
        source: `(?:multiply by|times)\\s+\\$?(${NUMBER})`,
        kind: 'multiply',
        sign: 1,
        priority: 5,
      },
      {
        source: `(?:divide by|split(?:\\s+it)?)\\s+(${NUMBER})(?:\\s+ways)?`,
        kind: 'divide',
        sign: 1,
        priority: 5,
      },
    ]),
  ).filter((op) => op.start > initialStart && op.value > 0);

  if (ops.length < 2) return null;
  if (!allNumbersCovered(text, [initialSpan, ...ops])) return null;

  let value = initialValue;
  for (const op of ops) {
    if (op.kind === 'percent') value *= 1 + (op.sign * op.value) / 100;
    else if (op.kind === 'amount') value += op.sign * op.value;
    else if (op.kind === 'multiply') value *= op.value;
    else if (op.kind === 'divide') value /= op.value;
    if (!Number.isFinite(value)) return null;
  }
  if (value < 0) return null;
  const money = /\$/.test(prompt) || /\b(?:cost|price|bill|tax|tip)\b/i.test(text);
  const rounded = formatNumber(value);
  if (rounded === null) return null;
  return {
    tool: 'quantity-chain',
    answer: `The result is ${money ? '$' : ''}${rounded}.`,
    result: Number(rounded),
    steps: ops.length,
  };
}

/** A total from equal groups, followed by an explicit removal. */
export function quantityAnswer(prompt) {
  const text = normalise(prompt);
  const groups = text.match(/(\d+)\s+([a-z]+)\s+with\s+(\d+)\s+([a-z]+)\s+each/i);
  if (!groups) return null;
  const remove = text.match(/(?:remove|subtract|use|sell)\s+(\d+)/i);
  if (!remove) return null;
  if (!numbersMatch(text, [Number(groups[1]), Number(groups[3]), Number(remove[1])])) return null;
  const total = Number(groups[1]) * Number(groups[3]) - Number(remove[1]);
  if (!Number.isFinite(total) || total < 0) return null;
  return {
    tool: 'quantity',
    answer: `${formatNumber(total)} ${groups[4]} remain.`,
    result: total,
  };
}

/** Rate × duration, with both units explicit. */
export function rateAnswer(prompt) {
  const text = normalise(prompt);
  const rate = text.match(new RegExp(`(${NUMBER})\\s+([a-z]+)\\s+per\\s+(second|minute|hour|day)\\b`, 'i'));
  const duration = text.match(new RegExp(`in\\s+(${NUMBER})\\s+(seconds?|minutes?|hours?|days?)\\b`, 'i'));
  if (!rate || !duration) return null;
  if (!numbersMatch(text, [Number(rate[1]), Number(duration[1])])) return null;
  const per = { second: 1, minute: 60, hour: 3600, day: 86400 };
  const unit = (value) => String(value).toLowerCase().replace(/s$/, '');
  const perSeconds = per[unit(rate[3])];
  const durationSeconds = Number(duration[1]) * per[unit(duration[2])];
  if (!perSeconds || !durationSeconds) return null;
  const total = (Number(rate[1]) * durationSeconds) / perSeconds;
  return {
    tool: 'rate',
    answer: `${formatNumber(total)} ${rate[2]}.`,
    result: total,
  };
}

/** Price for one stated unit. */
export function pricePerUnitAnswer(prompt) {
  const text = normalise(prompt);
  const price = text.match(
    new RegExp(`(${NUMBER})\\s*(${UNIT_ALIAS})\\b.*?(?:costs?|cost|for)\\s+\\$?(${NUMBER})`, 'i'),
  );
  const target = text.match(new RegExp(`per\\s+(${UNIT_ALIAS})\\b`, 'i'));
  if (!price || !target) return null;
  if (!numbersMatch(text, [Number(price[1]), Number(price[3])])) return null;
  const from = UNITS[price[2].toLowerCase()];
  const to = UNITS[target[1].toLowerCase()];
  if (!from || !to || from.dimension !== to.dimension) return null;
  const amount = Number(price[1]);
  const total = Number(price[3]);
  if (!amount) return null;
  const inTarget = (amount * from.factor) / to.factor;
  const result = total / inTarget;
  return {
    tool: 'unit-price',
    answer: `$${formatNumber(result)} per ${target[1].toLowerCase()}.`,
    result,
  };
}

/** Distance ÷ time, with the speed unit stated. */
export function speedAnswer(prompt) {
  const text = normalise(prompt);
  const match = text.match(
    new RegExp(
      `(${NUMBER})\\s*(km|kilometres?|kilometers?|miles?|m|metres?|meters?)\\s+in\\s+(${NUMBER})\\s*(hours?|minutes?|seconds?)`,
      'i',
    ),
  );
  if (!match || !/\b(?:speed|fast|pace)\b/i.test(text)) return null;
  if (!numbersMatch(text, [Number(match[1]), Number(match[3])])) return null;
  const distance = Number(match[1]);
  const time = Number(match[3]);
  if (!time) return null;
  const hours = /hour/i.test(match[4]) ? time : /minute/i.test(match[4]) ? time / 60 : time / 3600;
  const miles = /mile/i.test(match[2]);
  const metres = /^(?:m|metres?|meters?)$/i.test(match[2]);
  const distanceKm = metres ? distance / 1000 : miles ? distance * 1.609344 : distance;
  const result = miles ? (distanceKm / 1.609344) / hours : distanceKm / hours;
  return {
    tool: 'speed',
    answer: `${formatNumber(result)} ${miles ? 'mph' : 'km/h'}.`,
    result,
  };
}

/** Addition/subtraction between compatible units, converted to a target. */
export function unitArithmeticAnswer(prompt) {
  const text = normalise(prompt);
  const match = text.match(
    new RegExp(
      `(${NUMBER})\\s*([a-z]+)\\s*([+\\-])\\s*(${NUMBER})\\s*([a-z]+)\\s*(?:to|in)\\s*([a-z]+)`,
      'i',
    ),
  );
  if (!match) return null;
  if (!numbersMatch(text, [Number(match[1]), Number(match[4])])) return null;
  const fromA = UNITS[match[2]];
  const fromB = UNITS[match[5]];
  const target = UNITS[match[6]];
  if (!fromA || !fromB || !target) return null;
  if (fromA.dimension !== fromB.dimension || fromA.dimension !== target.dimension) return null;
  const base =
    Number(match[1]) * fromA.factor +
    (match[3] === '+' ? 1 : -1) * Number(match[4]) * fromB.factor;
  const result = base / target.factor;
  return {
    tool: 'unit-arithmetic',
    answer: `${match[1]} ${fromA.label} ${match[3]} ${match[4]} ${fromB.label} is ${formatNumber(result)} ${target.label}.`,
    result,
  };
}

/** A percentage of a base plus/minus an amount. */
export function percentOfAnswer(prompt) {
  const match = normalise(prompt).match(
    new RegExp(
      `^(?:what is|calculate|compute)\\s+(${NUMBER})\\s*%\\s+of\\s+(${NUMBER})\\s+(plus|minus|add|subtract)\\s+(${NUMBER})`,
      'i',
    ),
  );
  if (!match) return null;
  if (!numbersMatch(normalise(prompt), [Number(match[1]), Number(match[2]), Number(match[4])])) return null;
  const base = (Number(match[1]) / 100) * Number(match[2]);
  const add = /minus|subtract/i.test(match[3]) ? -1 : 1;
  const result = base + add * Number(match[4]);
  return {
    tool: 'percentage-chain',
    answer: `${match[1]}% of ${match[2]} ${match[3]} ${match[4]} is ${formatNumber(result)}.`,
    result,
  };
}

// ---------------------------------------------------------------------------
// Logic over explicitly stated premises
// ---------------------------------------------------------------------------

function singular(word) {
  if (word.length <= 3) return word;
  if (/(?:ss|us|is)$/.test(word)) return word;
  return word.endsWith('s') ? word.slice(0, -1) : word;
}

function proposition(value) {
  const raw = String(value || '').trim();
  // A/B/C are proposition symbols, not English articles.
  if (/^[A-Za-z]$/.test(raw)) return raw.toLowerCase();
  return normalise(value)
    .replace(/\b(?:the|a|an)\b/g, ' ')
    .replace(/\b(?:is|are|was|were|be|being|been|do|does|did)\b/g, ' ')
    .replace(/\b(?:not|never)\b/g, ' ')
    .replace(/[^a-z0-9'\- ]+/g, ' ')
    .replace(/\b(?:true|false)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map(singular)
    .join(' ');
}

function negated(value) {
  return /\b(?:not|never)\b/i.test(String(value || ''));
}

function atom(value) {
  return { base: proposition(value), neg: negated(value) };
}

function copula(value) {
  const match = String(value).match(/^(.+?)\s+(?:is|are|was|were)\s+(not\s+)?(.+)$/i);
  if (!match) return null;
  return {
    subject: proposition(match[1]),
    predicate: proposition(match[3]),
    neg: Boolean(match[2]) || negated(match[1]),
  };
}

function parsePremise(raw) {
  const text = String(raw || '').trim();
  if (!text || text.includes('?')) return null;
  const conditional = text.match(/^if\s+(.+?)\s+then\s+(.+)$/i);
  if (conditional) {
    const antecedent = atom(conditional[1]);
    const consequent = atom(conditional[2]);
    if (!antecedent.base || !consequent.base) return null;
    return {
      type: 'implication',
      p: antecedent.base,
      pNeg: antecedent.neg,
      q: consequent.base,
      qNeg: consequent.neg,
    };
  }
  const universal = text.match(/^(all|every|no)\s+(.+?)\s+(?:are|is)\s+(.+)$/i);
  if (universal) {
    const x = proposition(universal[2]);
    const y = proposition(universal[3]);
    if (!x || !y) return null;
    return { type: 'universal', x, y, neg: /^no$/i.test(universal[1]) };
  }
  const cop = copula(text);
  if (cop) {
    if (!cop.subject || !cop.predicate) return null;
    return {
      type: 'fact',
      atom: { base: `${cop.subject} ${cop.predicate}`, neg: cop.neg },
      subject: cop.subject,
      predicate: cop.predicate,
    };
  }
  if (/^(?:what|why|how|when|where|who|which|if|then)\b/i.test(text)) return null;
  const simple = atom(text);
  if (!simple.base) return null;
  return { type: 'fact', atom: simple, subject: null, predicate: null };
}

function addAtom(map, base, neg) {
  if (!base) return { changed: false, inconsistent: false };
  const entry = map.get(base) || { pos: false, neg: false };
  const changed = neg ? !entry.neg : !entry.pos;
  if (neg) entry.neg = true;
  else entry.pos = true;
  map.set(base, entry);
  return { changed, inconsistent: entry.pos && entry.neg };
}

function parseQuestion(raw) {
  const text = String(raw || '').trim().replace(/^question\s*:/i, '').replace(/[?]+$/, '').trim();
  if (!/^(?:is|are|does|do|did)\b/i.test(text)) return null;
  const body = text.replace(/^(?:is|are|does|do|did)\b/i, '').trim();
  const target = atom(body);
  if (!target.base) return null;
  return target;
}

/**
 * Only explicit premise puzzles are handled: the prompt must contain
 * `Premises:`/`Given:` and `Question:`. This prevents an ordinary conditional
 * question in chat from being hijacked by a proof tool.
 */
export function logicAnswer(prompt) {
  const text = String(prompt || '').trim();
  if (text.length > 800) return null;
  if (!/^\s*(?:premises?|given|assume|suppose)\s*:/i.test(text)) return null;
  const questionAt = text.search(/\bquestion\s*:/i);
  if (questionAt < 0) return null;
  const premiseText = text.slice(0, questionAt).replace(/^\s*(?:premises?|given|assume|suppose)\s*:/i, '');
  const questionText = text.slice(questionAt);
  const premises = premiseText
    .split(/[.;\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (!premises.length || premises.length > 6) return null;
  const parsed = premises.map(parsePremise);
  if (parsed.some((entry) => !entry)) return null;
  // The explicit `Premises:`/`Question:` form is the gate. Plain facts and
  // contradictions are valid premise sets; a conditional is not required.
  const question = parseQuestion(questionText);
  if (!question) return null;

  const atoms = new Map();
  const facts = [];
  const implications = parsed.filter((entry) => entry.type === 'implication');
  // A cycle is visible in the premise graph. It is reported as metadata; a
  // conclusion that also has an independent premise is still valid.
  const edges = new Map(implications.map((entry) => [entry.p, entry.q]));
  let circular = false;
  for (const start of edges.keys()) {
    const seen = new Set();
    let cursor = edges.get(start);
    while (cursor && !seen.has(cursor)) {
      if (cursor === start) {
        circular = true;
        break;
      }
      seen.add(cursor);
      cursor = edges.get(cursor);
    }
    if (circular) break;
  }
  const universals = parsed.filter((entry) => entry.type === 'universal');
  let inconsistent = false;
  for (const entry of parsed) {
    if (entry.type !== 'fact') continue;
    const added = addAtom(atoms, entry.atom.base, entry.atom.neg);
    if (added.inconsistent) inconsistent = true;
    facts.push(entry);
  }

  for (let pass = 0; pass < 8 && !inconsistent; pass += 1) {
    let changed = false;
    for (const implication of implications) {
      const antecedent = atoms.get(implication.p);
      const consequent = atoms.get(implication.q);
      const antecedentHolds = implication.pNeg
        ? antecedent?.neg
        : antecedent?.pos;
      const consequentIsFalse = implication.qNeg
        ? consequent?.pos
        : consequent?.neg;

      // Modus ponens over signed literals: P -> Q, including P -> not Q.
      if (antecedentHolds) {
        const added = addAtom(atoms, implication.q, implication.qNeg);
        if (added.inconsistent) inconsistent = true;
        if (added.changed) changed = true;
      }
      // Contraposition: if Q is false, the antecedent literal must be false.
      if (consequentIsFalse) {
        const added = addAtom(atoms, implication.p, !implication.pNeg);
        if (added.inconsistent) inconsistent = true;
        if (added.changed) changed = true;
      }
    }
    const knownFacts = [...facts];
    for (const universal of universals) {
      for (const fact of knownFacts) {
        if (!fact.subject || !fact.predicate || fact.atom.neg) continue;
        if (fact.predicate !== universal.x) continue;
        const base = `${fact.subject} ${universal.y}`;
        const added = addAtom(atoms, base, universal.neg);
        if (added.inconsistent) inconsistent = true;
        if (added.changed) changed = true;
        if (!facts.some((entry) => entry.atom.base === base)) {
          facts.push({
            type: 'fact',
            atom: { base, neg: universal.neg },
            subject: fact.subject,
            predicate: universal.y,
          });
        }
      }
    }
    if (!changed || inconsistent) break;
  }

  if (inconsistent) {
    return {
      tool: 'logic',
      answer: 'The stated premises contradict each other, so no consistent conclusion follows.',
      result: 'inconsistent',
      premises: parsed.length,
      circular,
    };
  }
  const known = atoms.get(question.base);
  if (!known) {
    return {
      tool: 'logic',
      answer: 'The stated premises do not determine that conclusion.',
      result: 'undetermined',
      premises: parsed.length,
      circular,
    };
  }
  const follows = question.neg ? known.neg : known.pos;
  const opposite = question.neg ? known.pos : known.neg;
  if (follows && !opposite) {
    return {
      tool: 'logic',
      answer: 'From the stated premises, yes.',
      result: 'yes',
      premises: parsed.length,
      circular,
    };
  }
  if (opposite && !follows) {
    return {
      tool: 'logic',
      answer: 'From the stated premises, no.',
      result: 'no',
      premises: parsed.length,
      circular,
    };
  }
  return {
    tool: 'logic',
    answer: 'The stated premises do not determine that conclusion.',
    result: 'undetermined',
    premises: parsed.length,
    circular,
  };
}

/** Sequence is not causation; this only answers a direct causal claim. */
export function causalAnswer(prompt) {
  const text = normalise(prompt);
  if (!/\b(?:did|does|do)\b[^?]*\bcause\b/.test(text)) return null;
  if (!/\b(?:then|after|before|followed)\b/.test(text)) return null;
  return {
    tool: 'causal-caution',
    answer:
      'That is a sequence of events, not evidence of causation. It does not establish that one caused the other; other causes are not ruled out.',
    result: 'undetermined',
  };
}

/**
 * Recognise a question that is arithmetic even when the deterministic solver
 * cannot answer it. The route uses this to keep page/app matching from turning
 * a word problem into a generated document.
 */
export function looksLikeMathQuestion(prompt) {
  const text = normalise(prompt);
  if (!text || text.length > 800) return false;
  if (!/\d/.test(text)) return false;
  if (!/\?|\b(?:what is|how many|how much)\b/i.test(text)) return false;
  if (!/\b(?:total|remain|left|percent|off|tax|tip|per|speed|average|split|plus|minus|cost|costs|price|travels?|handles?)\b/i.test(text)) {
    return false;
  }
  if (/\b(?:page|site|website|landing|app|dashboard|template|build|create|make|design|generate)\b/i.test(text)) {
    return false;
  }
  return true;
}

/**
 * Recognise an arithmetic question with a stated missing quantity. This is
 * metadata for an honest miss, not a computed answer: the normal engine still
 * decides whether it can answer, and the route only attaches this when the
 * result is unknown.
 */
export function insufficientReasoning(prompt) {
  const text = normalise(prompt);
  if (!text || text.length > 800) return null;
  if (!/\d/.test(text)) return null;
  if (!/\b(?:some|unknown|unspecified|missing|not given|not specified)\b/i.test(text)) return null;
  if (!/\b(?:how many|remain|left|total|result|cost)\b/i.test(text)) return null;
  return { tool: 'insufficient-evidence', reason: 'missing quantity' };
}

/** Try every deterministic reasoning tool; return null when none applies. */
export function reasoningReply(prompt) {
  const text = String(prompt || '').trim();
  if (!text || text.length > 800) return null;
  return (
    logicAnswer(text) ||
    causalAnswer(text) ||
    quantityAnswer(text) ||
    rateAnswer(text) ||
    pricePerUnitAnswer(text) ||
    speedAnswer(text) ||
    unitArithmeticAnswer(text) ||
    percentOfAnswer(text) ||
    chainAnswer(text)
  );
}

/**
 * Validate the answer's claims against the memories they name. A claim is
 * direct only when its exact text appears in its source answer. The summary is
 * metadata; full claim text is deliberately not exposed as a reasoning trace.
 */
export function assessEvidence({ primary = null, related = [], claims = [], conflicts = [] } = {}) {
  const sources = [primary, ...(Array.isArray(related) ? related : [])].filter(
    (entry) => entry && entry.answer,
  );
  const normalizedAnswers = sources.map((entry) =>
    normalise(entry.answer).replace(/\s+/g, ' '),
  );
  const rows = [];
  for (const claim of Array.isArray(claims) ? claims : []) {
    const text = normalise(claim?.text).replace(/\s+/g, ' ');
    if (!text) continue;
    // Prefer the source the claim names; another memory containing the same
    // sentence does not make this claim direct in its own source.
    let sourceIndex = sources.findIndex(
      (entry, index) =>
        (!claim.source || entry.source === claim.source) && normalizedAnswers[index].includes(text),
    );
    if (sourceIndex < 0) {
      sourceIndex = normalizedAnswers.findIndex((answer) => answer.includes(text));
    }
    rows.push({
      text: claim.text,
      source: claim.source || null,
      status: sourceIndex >= 0 ? 'direct' : 'unsupported',
    });
  }
  const unsupported = rows.filter((row) => row.status === 'unsupported');
  const conflictRows = Array.isArray(conflicts) ? conflicts.filter(Boolean) : [];
  const direct = rows.filter((row) => row.status === 'direct').length;
  return {
    claimCount: rows.length,
    direct,
    inferred: 0,
    unsupported: unsupported.map((row) => row.text),
    contradicted: conflictRows.length,
    uncertainty: conflictRows.length ? 'sources disagree' : 'none',
    conflicts: conflictRows.map((row) => ({ source: row.source, reason: row.reason })),
    provenance: rows.map((row) => ({ source: row.source, status: row.status })),
  };
}
