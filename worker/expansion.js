/**
 * Controlled query expansion.
 *
 * A question and a stored memory often name the same thing with different
 * words: "ship a model update" vs "roll out a new model version". The lexical
 * engine already expands a small thesaurus through tokens.js. This module adds
 * two narrow, technical groups it was missing:
 *
 *   - ordinary English verbs and nouns that are interchangeable in a question
 *     ("fix/repair", "measure/metric"), and
 *   - abbreviations that a technical question uses in place of the full word
 *     ("auth/authentication", "docs/documentation").
 *
 * Every group is deliberately small and the expansion is damped: the original
 * query word always keeps full weight, and an expansion alternative only
 * counts at the strength recorded here. A group that could change meaning
 * ("train" the model vs a train ticket) is left out instead of guessed at.
 */

import { stem } from './tokens.js';

// Words in one group name the same thing in a retrieval question. `strength`
// is how interchangeable they are: 1 means a true synonym for this purpose,
// 0.7 means related enough to help a weak lexical match but not enough to
// outvote the original word.
const GROUPS = [
  { words: ['ship', 'release', 'deploy', 'rollout'], strength: 0.9 },
  { words: ['update', 'upgrade', 'version'], strength: 0.75 },
  { words: ['measure', 'metric', 'benchmark', 'evaluate', 'assess'], strength: 0.85 },
  { words: ['quality', 'standard', 'reliability'], strength: 0.7 },
  { words: ['explain', 'describe', 'clarify'], strength: 0.85 },
  { words: ['fix', 'repair', 'resolve'], strength: 0.9 },
  { words: ['error', 'bug', 'fault', 'failure'], strength: 0.85 },
  { words: ['fast', 'quick', 'speed', 'latency'], strength: 0.8 },
  { words: ['delete', 'remove', 'erase'], strength: 0.9 },
  { words: ['stop', 'prevent', 'avoid'], strength: 0.85 },
  { words: ['create', 'build'], strength: 0.7 },
  { words: ['show', 'display', 'render'], strength: 0.8 },
  { words: ['need', 'require'], strength: 0.9 },
  { words: ['choose', 'select', 'pick'], strength: 0.9 },
  { words: ['help', 'assist'], strength: 0.8 },
  { words: ['store', 'save', 'persist'], strength: 0.85 },
  { words: ['check', 'verify', 'validate'], strength: 0.85 },
  { words: ['write', 'draft', 'compose'], strength: 0.8 },
  { words: ['improve', 'enhance', 'optimize'], strength: 0.8 },
  { words: ['document', 'documentation', 'guide'], strength: 0.75 },
  { words: ['privacy', 'private', 'confidential'], strength: 0.85 },
  { words: ['reader', 'visitor', 'audience'], strength: 0.7 },
  { words: ['warm', 'heat'], strength: 0.85 },
  { words: ['condense', 'summarize'], strength: 0.85 },
  { words: ['vacation', 'trip'], strength: 0.9 },
  { words: ['expense', 'budget'], strength: 0.8 },
  { words: ['payment', 'checkout'], strength: 0.85 },
  { words: ['announcement', 'launch'], strength: 0.8 },
  { words: ['webpage', 'page'], strength: 0.85 },
  { words: ['frequently', 'often'], strength: 0.9 },
  { words: ['absent', 'missing'], strength: 0.85 },
  { words: ['command', 'instruction'], strength: 0.8 },
  { words: ['restrict', 'limit'], strength: 0.85 },
  { words: ['size', 'length'], strength: 0.8 },
  { words: ['mitigate', 'reduce'], strength: 0.8 },
  { words: ['validation', 'test'], strength: 0.8 },
  { words: ['prepared', 'curated'], strength: 0.8 },
  { words: ['thaw', 'defrost'], strength: 0.9 },
  { words: ['title', 'headline'], strength: 0.85 },
  { words: ['distinction', 'difference'], strength: 0.9 },
  { words: ['coding', 'programming'], strength: 0.9 },
];

// Abbreviation -> the words a memory is likely to spell out. Kept one-way:
// "api" expands to "endpoint", but "endpoint" does not expand to "api" at a
// strength that could outvote it.
const ABBREVIATIONS = [
  ['api', ['endpoint', 'interface'], 0.8],
  ['cli', ['command', 'terminal'], 0.8],
  ['db', ['database'], 0.9],
  ['docs', ['documentation'], 0.9],
  ['env', ['environment'], 0.9],
  ['repo', ['repository'], 0.9],
  ['auth', ['authentication', 'login'], 0.85],
  ['config', ['configuration', 'settings'], 0.9],
  ['perf', ['performance', 'latency'], 0.85],
  ['infra', ['infrastructure'], 0.9],
  ['ui', ['interface'], 0.7],
  ['ux', ['usability', 'experience'], 0.7],
  ['jwt', ['token'], 0.8],
  ['cors', ['origin'], 0.8],
  ['cdn', ['edge', 'cache'], 0.75],
  ['ssr', ['server', 'render'], 0.75],
  ['pwa', ['progressive', 'web', 'app'], 0.7],
  ['rag', ['retrieval', 'generation'], 0.7],
  ['llm', ['language', 'model'], 0.75],
  ['ci', ['pipeline', 'build'], 0.7],
];

const EXPANSIONS = new Map();

function add(word, alternative, strength) {
  const from = stem(String(word).toLowerCase());
  const to = stem(String(alternative).toLowerCase());
  if (!from || !to || from === to) return;
  const list = EXPANSIONS.get(from) || [];
  const known = list.find((entry) => entry.stem === to);
  if (known) known.strength = Math.max(known.strength, strength);
  else list.push({ stem: to, strength });
  EXPANSIONS.set(from, list);
}

for (const group of GROUPS) {
  for (const word of group.words) {
    for (const other of group.words) add(word, other, group.strength);
  }
}
for (const [word, alternatives, strength] of ABBREVIATIONS) {
  for (const alternative of alternatives) add(word, alternative, strength);
}

/** Alternatives for one already-stemmed query token, strongest first. */
export function expansionsFor(token) {
  return (EXPANSIONS.get(token) || []).slice().sort((left, right) => right.strength - left.strength);
}

/** The expansion vocabulary, for inspection and tests. */
export function expansionInfo() {
  return {
    words: EXPANSIONS.size,
    pairs: [...EXPANSIONS.values()].reduce((total, list) => total + list.length, 0),
  };
}

/**
 * Builds the per-query expansion map. The original token is never replaced;
 * this only adds alternatives with their strength. Unknown tokens get no
 * entry, so an ordinary word the thesaurus does not cover behaves exactly as
 * before.
 */
export function expansionMapFor(tokens) {
  const map = new Map();
  for (const token of new Set(tokens)) {
    const list = expansionsFor(token);
    if (list.length) map.set(token, list);
  }
  return map;
}
