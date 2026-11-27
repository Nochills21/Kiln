/**
 * Validates the alias layer before it is used for a score.
 *
 *   node scripts/validate-aliases.mjs
 *
 * Checks:
 *   - every alias belongs to one current memory,
 *   - no phrase is shared by two memories,
 *   - the trained weights contain the alias index,
 *   - every alias whose memory card allows it is an exact route to that
 *     memory, and every alias its card vetoes does not route there,
 *   - every out-of-domain case in both dev sets is still refused.
 *
 * This is a developmental gate only. The blind holdout is not read here.
 */

import fs from 'node:fs';
import path from 'node:path';
import weights from '../model/weights.js';
import { createEngine } from '../worker/engine.js';
import { tokenize, stem, foldSpelling, STOPWORDS } from '../worker/tokens.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));
const corpus = readJson('model/corpus.json');
const payload = readJson('model/aliases.json');
const aliases = Array.isArray(payload.aliases) ? payload.aliases : [];
const engine = createEngine(weights);
const key = (token) => stem(foldSpelling(token));

function aliasWords(text) {
  return tokenize(text)
    .filter((token) => /^[a-z0-9']+$/.test(token))
    .map(key)
    .filter((token) => !STOPWORDS.has(token));
}

const errors = [];
const positionOf = new Map(corpus.map((pair, index) => [pair.prompt, index]));
const phraseOwner = new Map();
let phraseCount = 0;

// Memory cards are a later decision than the alias layer: a carded memory
// rejects any phrase that lacks one of its rare slots, or that matches a hard
// negative. The alias check has to encode that, or it demands routes the
// engine is required to refuse.
const cards = new Map((weights.cards || []).map((card) => [card.i, card]));
function cardVetoes(index, words) {
  const card = cards.get(index);
  if (!card) return false;
  const phrase = new Set(words);
  const contains = (entry) => {
    const slot = aliasWords(entry);
    return slot.length > 0 && slot.every((token) => phrase.has(token));
  };
  const rareSlots = Array.isArray(card.rareSlots) ? card.rareSlots : [];
  const hardNegatives = Array.isArray(card.hardNegatives) ? card.hardNegatives : [];
  return (rareSlots.length > 0 && !rareSlots.some(contains)) || hardNegatives.some(contains);
}

for (const entry of aliases) {
  const index = positionOf.get(entry?.of);
  if (index === undefined) {
    errors.push(`alias source is not in the corpus: ${entry?.of}`);
    continue;
  }
  const phrases = Array.isArray(entry.aliases) ? entry.aliases : [];
  if (!phrases.length) errors.push(`alias source has no phrases: ${entry.of}`);
  for (const phrase of phrases) {
    const words = aliasWords(phrase);
    if (words.length < 2) {
      errors.push(`alias is not a domain phrase: "${phrase}" (${entry.of})`);
      continue;
    }
    const normalized = words.join(' ');
    const owner = phraseOwner.get(normalized);
    if (owner !== undefined && owner !== index) {
      errors.push(`alias is shared by two memories: "${phrase}" (${corpus[owner].prompt} / ${entry.of})`);
      continue;
    }
    phraseOwner.set(normalized, index);
    phraseCount += 1;
  }
}

const trainedCount = (weights.aliases || []).reduce(
  (sum, entry) => sum + (Array.isArray(entry.a) ? entry.a.length : 0),
  0,
);
if (trainedCount !== phraseCount) {
  errors.push(`weights contain ${trainedCount} aliases; model/aliases.json has ${phraseCount}; run npm run train`);
}

let vetoedCount = 0;
for (const [phrase, index] of phraseOwner) {
  const reply = engine.createReply({ messages: [{ role: 'user', content: phrase }] });
  if (cardVetoes(index, aliasWords(phrase))) {
    vetoedCount += 1;
    if (reply.source === corpus[index].prompt) {
      errors.push(
        `card-vetoed alias still routed to its memory: "${phrase}" -> ${reply.mode} / ${JSON.stringify(reply.source)}; must not answer ${corpus[index].prompt}`,
      );
    }
    continue;
  }
  if (reply.mode !== 'recalled' || reply.source !== corpus[index].prompt) {
    errors.push(
      `alias did not resolve exactly: "${phrase}" -> ${reply.mode} / ${JSON.stringify(reply.source)}; expected ${corpus[index].prompt}`,
    );
  }
}

for (const relative of ['eval/set.json', 'eval/fresh.json']) {
  const set = readJson(relative);
  for (const entry of set.cases || []) {
    if (entry.domain !== 'out') continue;
    const reply = engine.createReply({ messages: [{ role: 'user', content: entry.prompt }] });
    if (reply.mode !== 'unknown') {
      errors.push(
        `${entry.id} (${relative}) is no longer refused: recalled ${JSON.stringify(reply.source)} via ${reply.via}`,
      );
    }
  }
}

if (errors.length) {
  console.error(`alias validation failed (${errors.length}):`);
  for (const error of errors.slice(0, 20)) console.error(`  ${error}`);
  process.exit(1);
}

console.log(
  `alias validation passed: ${aliases.length} memories, ${phraseCount} unique phrases, ${phraseCount - vetoedCount} exact routes, ${vetoedCount} card-vetoed and unrouted, dev out-of-domain 100% refused`,
);
