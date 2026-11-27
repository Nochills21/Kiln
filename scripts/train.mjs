/**
 * Trains Kiln-1, our own model, from model/corpus.json.
 *
 * Training happens here, on a laptop, never in the Worker and never at request
 * time. It folds the corpus into token vectors — including which teacher taught
 * each pair. Rarity weights are derived from those vectors when the model
 * loads, so the weights file stays small.
 */

import fs from 'node:fs';
import path from 'node:path';
import { tokenize, stem } from '../worker/tokens.js';
import { snapshotProvenance, DEFAULT_EMBEDDING_MODEL } from './snapshot-provenance.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CORPUS = path.join(ROOT, 'model', 'corpus.json');
const PHRASINGS = path.join(ROOT, 'model', 'phrasings.json');
const ALIASES = path.join(ROOT, 'model', 'aliases.json');
const CARDS = path.join(ROOT, 'model', 'memory-cards.json');
const OUT = path.join(ROOT, 'model', 'weights.js');

const corpus = JSON.parse(fs.readFileSync(CORPUS, 'utf8'));
const eligiblePairs = corpus.filter((pair) => pair?.prompt?.trim() && pair?.answer?.trim());

// A release snapshot can be trained from a prefix of the append-only corpus
// without copying or truncating it: `--pairs 9086` reproduces the released
// 9,086-pair model, including its rewrites, aliases and memory cards.
const limitIndex = process.argv.indexOf('--pairs');
const pairLimit = limitIndex === -1 ? null : Number(process.argv[limitIndex + 1]);
if (
  pairLimit !== null &&
  (!Number.isInteger(pairLimit) || pairLimit < 1 || pairLimit > eligiblePairs.length)
) {
  throw new Error(`--pairs must be an integer from 1 to ${eligiblePairs.length}`);
}
const pairs = pairLimit === null ? eligiblePairs : eligiblePairs.slice(0, pairLimit);

const documents = pairs.map((pair) => ({
  p: pair.prompt,
  a: pair.answer,
  t: pair.teacher?.trim() || 'seed',
  m: pair.model?.trim() || '',
  tokens: [
    ...new Set(
      tokenize(pair.prompt)
        .filter((token) => /^[a-z0-9']+$/.test(token))
        .map(stem),
    ),
  ],
}));

// The teacher also wrote alternate ways of asking every trained question. They
// stay a separate index: a query is matched against the whole phrasing, not
// merged into the memory's own words, so one shared word is not enough and the
// memory statistics are untouched.
let phrasings = { rewrites: [] };
try {
  phrasings = JSON.parse(fs.readFileSync(PHRASINGS, 'utf8'));
} catch {
  /* no rewrites yet: the corpus alone is the training set */
}

const positionOf = new Map(documents.map((doc, index) => [doc.p, index]));
const rewrites = [];
for (const entry of phrasings.rewrites || []) {
  const index = positionOf.get(entry?.of);
  if (index === undefined || !entry?.prompt) continue;
  const tokens = [
    ...new Set(
      tokenize(entry.prompt)
        .filter((token) => /^[a-z0-9']+$/.test(token))
        .map(stem),
    ),
  ];
  rewrites.push({ i: index, t: tokens });
}

// Domain aliases are short, unique phrases. They stay separate from both the
// memory text and the full teacher phrasings: the engine can use them as exact
// keys without pretending they are memories and without changing document
// frequencies.
let aliasPayload = { aliases: [] };
try {
  aliasPayload = JSON.parse(fs.readFileSync(ALIASES, 'utf8'));
} catch {
  /* no aliases yet: retrieval remains lexical + phrasing based */
}

const aliases = [];
for (const entry of aliasPayload.aliases || []) {
  const index = positionOf.get(entry?.of);
  if (index === undefined) continue;
  const phrases = [
    ...new Set(
      (Array.isArray(entry.aliases) ? entry.aliases : [])
        .map((phrase) => String(phrase).trim().toLowerCase())
        .filter((phrase) => phrase.split(/\s+/).filter(Boolean).length >= 2),
    ),
  ];
  if (phrases.length) aliases.push({ i: index, a: phrases });
}

// Hard-negative memory cards keep a neighborhood's identifying slots and
// rejected neighbors next to the memory itself. They are retrieval metadata,
// not extra training text, so they do not change document frequencies.
let cardPayload = { cards: [] };
try {
  cardPayload = JSON.parse(fs.readFileSync(CARDS, 'utf8'));
} catch {
  /* no cards yet: retrieval remains lexical + alias based */
}

const cards = [];
for (const entry of cardPayload.cards || []) {
  const index = positionOf.get(entry?.of);
  if (index === undefined) continue;
  const clean = (value) =>
    [...new Set((Array.isArray(value) ? value : []).map((item) => String(item).trim()).filter(Boolean))];
  const rareSlots = clean(entry.rareSlots);
  const hardNegatives = clean(entry.hardNegatives);
  if (rareSlots.length || hardNegatives.length) {
    cards.push({ i: index, rareSlots, hardNegatives });
  }
}

const vocabulary = new Set(documents.flatMap((doc) => doc.tokens));

const weights = {
  name: 'Kiln-1',
  version: '1',
  pairs: documents.length,
  vocab: vocabulary.size,
  snapshot: {
    trainedPairs: documents.length,
    ...snapshotProvenance({
      corpus,
      pairs: documents.length,
      embeddingModel: process.env.KILN_EMBED_MODEL || DEFAULT_EMBEDDING_MODEL,
    }),
  },
  docs: documents.map(({ p, a, t, m, tokens }) => ({ p, a, t, m, tokens })),
  ...(rewrites.length ? { rewrites } : {}),
  ...(aliases.length ? { aliases } : {}),
  ...(cards.length ? { cards } : {}),
};

const body = `// Generated by scripts/train.mjs from model/corpus.json. Do not edit by hand.\nexport default ${JSON.stringify(weights)};\n`;
fs.writeFileSync(OUT, body);

const byTeacher = {};
for (const doc of documents) byTeacher[doc.t] = (byTeacher[doc.t] || 0) + 1;
const size = (Buffer.byteLength(body) / 1024).toFixed(0);
console.log(
  `Kiln-1 v${weights.version}: ${weights.pairs} pairs, ${rewrites.length} taught phrasings, ${aliases.length} alias memories, ${cards.length} memory cards, ${weights.vocab} vocab, ${size} KB`,
);
console.log(
  `taught by: ${Object.entries(byTeacher)
    .map(([teacher, count]) => `${teacher} ${count}`)
    .join(' · ')}`,
);
