/**
 * Tokenisation shared by the trainer and the engine.
 *
 * A light stemmer keeps the vocabulary small enough for a tiny model: "examples"
 * and "example", "shipping" and "ship", "biased" and "bias" all collapse to one
 * memory token. It changes how a word is indexed, not how strictly a prompt must
 * match — the thresholds live in engine.js.
 */

const WORD = /^[a-z0-9']+$/;

// Contractions name the same function word as their expansion. Fold them at
// the token key so "what's my name" and "what is my name" share a prompt key.
const CONTRACTIONS = new Map(
  Object.entries({
    "what's": 'what',
    whats: 'what',
    "who's": 'who',
    "where's": 'where',
    "how's": 'how',
    "that's": 'that',
    "it's": 'it',
    "i'm": 'i',
    "i've": 'i',
    "you're": 'you',
    "we're": 'we',
    "they're": 'they',
  }),
);

/** Fold a contraction to its function word before stemming. */
export function foldContraction(token) {
  return CONTRACTIONS.get(token) || token;
}

// Adverb forms that a suffix stemmer would otherwise leave unrecognised. These
// are function-like modifiers, not vocabulary, so folding them is safe.
const WORD_FORMS = new Map(
  Object.entries({
    slowly: 'slow',
    quickly: 'quick',
    easily: 'easy',
    properly: 'proper',
    safely: 'safe',
    carefully: 'careful',
    directly: 'direct',
    badly: 'bad',
    gently: 'gentle',
    regularly: 'regular',
    suddenly: 'sudden',
    seriously: 'serious',
    usually: 'usual',
    actually: 'actual',
    recently: 'recent',
  }),
);

// British and American spellings, plus the few variants people actually type.
const SPELLING = new Map(
  Object.entries({
    mould: 'mold',
    colour: 'color',
    centre: 'center',
    organise: 'organize',
    organised: 'organized',
    behaviour: 'behavior',
    analyse: 'analyze',
    favourite: 'favorite',
    licence: 'license',
    defence: 'defense',
    travelling: 'traveling',
    cancelled: 'canceled',
    grey: 'gray',
    programme: 'program',
  }),
);

// Small, general thesaurus: words that name the same thing in ordinary use.
// Groups are deliberately narrow - synonyms that only sometimes overlap (price
// and cost, job and work) are left alone, because a wrong merge creates wrong
// matches faster than it creates right ones.
const SYNONYMS = [
  ['report', 'metric', 'track', 'monitor'],
  ['customer', 'client', 'user'],
  ['answer', 'response', 'reply'],
  // The vocabulary of certainty: a question about confidence and a memory
  // about uncertainty are about the same behaviour.
  ['confident', 'confidence', 'certain', 'certainty', 'sure', 'uncertain', 'unsure'],
  // Inflections of one adjective. The stemmer does not fold -er/-est, so
  // "cheapest way to run it" used to miss a memory that said "cheaper".
  // Price and cost stay separate; this group is only the adjective itself.
  ['cheap', 'cheaper', 'cheapest'],
];

const GROUP_OF = new Map();
for (const group of SYNONYMS) {
  const stems = group.map(stem);
  for (const word of stems) GROUP_OF.set(word, stems);
}

// Adverbs and quantifiers that carry no topic; they are ignored for content,
// scoring and phrase adjacency, but kept in the raw text for display.
export const GENERIC = new Set(
  'always often usually sometimes really still even actually quite pretty simply just also'.split(' '),
);

/** British/American spelling fold, applied before stemming. */
export function foldSpelling(token) {
  return WORD_FORMS.get(token) || SPELLING.get(token) || token;
}

/** Other stems that name the same thing, used only to expand the question. */
export function synonymsFor(stemmed) {
  const group = GROUP_OF.get(stemmed);
  return group ? group.filter((word) => word !== stemmed) : [];
}

export const STOPWORDS = new Set(
  (
    'a an the and or but if then than that this these those of to in on at by for with from ' +
    'is are was were be been being do does did doing have has had i you me my we our us it its ' +
    'he she they them their there here what why how when where who which whom whose can could ' +
    'would should will shall may might must not no yes so as just very more most some any all ' +
    'about into over under again also too only own same other such please need want like get got ' +
    'make made give let show tell use using write rewrite explain help ' +
    'much many best worst way ways good better thing things something anything nothing kind sort ' +
    'really actually basically simply quite pretty maybe perhaps ' +
    'before after during while since until between within without across through per every each ' +
    'onto upon off out up down than then there when where why how'
  ).split(' '),
);

/** Raw tokens, punctuation included; callers that need words filter on WORD. */

export function tokenize(text) {
  return String(text).toLowerCase().match(/[a-z0-9']+|[.,!?;:]|\n/g) || [];
}

/** Folds plurals and common verb endings. Idempotent for already-stemmed words. */
export function stem(token) {
  if (!WORD.test(token) || token.length <= 3) return token;

  let word = token;
  if (word.endsWith('ies') && word.length > 4) word = `${word.slice(0, -3)}y`;
  else if (/(ch|sh|x|z|s)es$/.test(word)) word = word.slice(0, -2);
  else if (word.endsWith('s') && !word.endsWith('ss')) word = word.slice(0, -1);

  if (word.endsWith('ing') && word.length > 5) word = word.slice(0, -3);
  else if (word.endsWith('ed') && word.length > 4) word = word.slice(0, -2);

  // "shipping" -> "shipp" -> "ship"
  if (/([bdfgklmnprt])\1$/.test(word)) word = word.slice(0, -1);
  return word;
}

/** Content words only: real words that are not function words, stemmed. */
export function contentTokens(text) {
  return tokenize(text)
    .filter((token) => WORD.test(token) && !STOPWORDS.has(token))
    .map(stem);
}
