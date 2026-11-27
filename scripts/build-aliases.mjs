/**
 * Builds a compact domain-alias index for the local retrieval engine.
 *
 *   node scripts/build-aliases.mjs
 *
 * An alias is a short domain phrase that belongs to exactly one memory, such
 * as "prompt injection" or "training test data". It is derived from the
 * memory's own prompt and the teacher-written phrasings already in
 * model/phrasings.json. It is not a new memory and does not change document
 * frequencies: the engine checks this index before lexical ranking.
 *
 * Only phrases unique to one memory are kept. That is the precision gate: a
 * phrase shared by two memories would make exact alias precedence ambiguous.
 * The blind holdout is deliberately not an input; validation happens on the
 * existing dev sets after training.
 */

import fs from 'node:fs';
import path from 'node:path';
import { tokenize, stem, foldSpelling, STOPWORDS } from '../worker/tokens.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const CORPUS = path.join(ROOT, 'model', 'corpus.json');
const PHRASINGS = path.join(ROOT, 'model', 'phrasings.json');
const OUT = path.join(ROOT, 'model', 'aliases.json');

const MIN_WORDS = 2;
const MAX_WORDS = 3;
const PER_MEMORY = 6;
const WORD = /^[a-z0-9']+$/;

const key = (token) => stem(foldSpelling(token));

function contentWords(text) {
  return tokenize(text)
    .filter((token) => WORD.test(token))
    .map(key)
    .filter((token) => !STOPWORDS.has(token));
}

function contentPhrases(text) {
  const words = contentWords(text);
  const phrases = [];
  for (let start = 0; start < words.length; start += 1) {
    for (let length = MIN_WORDS; length <= MAX_WORDS; length += 1) {
      const phrase = words.slice(start, start + length);
      if (phrase.length === length) {
        phrases.push({
          text: phrase.join(' '),
          key: phrase.join(' '),
          length,
          position: start,
        });
      }
    }
  }
  return phrases;
}

const corpus = JSON.parse(fs.readFileSync(CORPUS, 'utf8'));
const phrasings = fs.existsSync(PHRASINGS)
  ? JSON.parse(fs.readFileSync(PHRASINGS, 'utf8'))
  : { rewrites: [] };

const rewriteBySource = new Map();
for (const entry of phrasings.rewrites || []) {
  if (!entry?.of || !entry?.prompt) continue;
  const list = rewriteBySource.get(entry.of) || [];
  list.push(entry.prompt);
  rewriteBySource.set(entry.of, list);
}

const perMemory = [];
const owners = new Map();
const surfaces = new Map();
for (const [index, pair] of corpus.entries()) {
  if (!pair?.prompt?.trim()) continue;
  const texts = [pair.prompt, ...(rewriteBySource.get(pair.prompt) || [])];
  const phrases = new Map();
  const promptPhrases = contentPhrases(pair.prompt);
  for (const phrase of promptPhrases) {
    phrases.set(phrase.key, { ...phrase, source: 'prompt', count: 1 });
    surfaces.set(phrase.key, phrase.text);
  }
  for (const text of texts.slice(1)) {
    for (const phrase of contentPhrases(text)) {
      const found = phrases.get(phrase.key);
      if (found) found.count += 1;
      else phrases.set(phrase.key, { ...phrase, source: 'phrasing', count: 1 });
      if (!surfaces.has(phrase.key)) surfaces.set(phrase.key, phrase.text);
    }
  }
  perMemory.push({ index, pair, phrases: [...phrases.values()], promptPhrases });
  for (const phrase of phrases.keys()) {
    const ownersForPhrase = owners.get(phrase) || new Set();
    ownersForPhrase.add(index);
    owners.set(phrase, ownersForPhrase);
  }
}

const aliases = [];
let candidateCount = 0;
for (const { pair, phrases, promptPhrases } of perMemory) {
  const unique = phrases.filter((phrase) => owners.get(phrase.key)?.size === 1);
  candidateCount += unique.length;

  // Start with the memory's own wording: it is the canonical domain phrase,
  // not a fragment the teacher happened to use in one rewrite.
  const promptKeys = new Set(promptPhrases.map((phrase) => phrase.key));
  const promptCandidates = unique
    .filter((phrase) => promptKeys.has(phrase.key))
    .sort((left, right) => right.length - left.length || left.position - right.position);
  const phrasingCandidates = unique
    .filter((phrase) => !promptKeys.has(phrase.key))
    .sort(
      (left, right) =>
        right.count - left.count ||
        right.length - left.length ||
        left.position - right.position,
    );

  const kept = [];
  const seen = new Set();
  for (const phrase of [...promptCandidates, ...phrasingCandidates]) {
    if (seen.has(phrase.key)) continue;
    seen.add(phrase.key);
    kept.push(phrase.key);
    if (kept.length === PER_MEMORY) break;
  }
  if (kept.length) {
    aliases.push({ of: pair.prompt, aliases: kept });
  }
}

const payload = {
  note:
    'Per-memory domain aliases derived from each memory prompt and its teacher-written phrasings. A phrase is kept only when exactly one memory owns it. The engine gives these exact phrases precedence over lexical ranking. Do not add blind-holdout prompts here.',
  generatedBy: 'scripts/build-aliases.mjs',
  source: ['model/corpus.json', 'model/phrasings.json'],
  limits: { minWords: MIN_WORDS, maxWords: MAX_WORDS, perMemory: PER_MEMORY },
  noteDetail:
    'Aliases are normalized content-word phrases (stems), so punctuation and stop words do not affect the match.',
  candidates: candidateCount,
  aliases,
};

fs.writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`);
console.log(
  `aliases: ${aliases.length} memories, ${aliases.reduce((sum, entry) => sum + entry.aliases.length, 0)} phrases (${candidateCount} unique candidates)`,
);
