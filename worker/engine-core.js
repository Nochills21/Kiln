/**
 * Kiln-1: our own model. Everything here runs locally — no network, no API,
 * no third-party model.
 *
 * It is a memory-based answer model trained by scripts/train.mjs:
 *   - training prompts become token vectors weighted by their rarity,
 *   - a prompt is scored by weighted coverage against every memory,
 *   - retrieval finds evidence; synthesis.js composes the reply from one or
 *     more memories, or the model says it was not trained,
 *   - anything the user adds in the training panel becomes a memory too.
 *
 * Each memory carries the teacher that produced it, so a reply can say who
 * taught the model that answer.
 */

import { tokenize, stem, foldSpelling, foldContraction, synonymsFor, STOPWORDS } from './tokens.js';
import { closestPerDoc, packMemoryVectors } from './embedding.js';
import { rerankUnion } from './rerank.js';
import { missLine } from './personality.js';
import { composeGroundedReply } from './synthesis.js';

const RECALL_THRESHOLD = 0.4;
const MIN_CONTENT_HITS = 2;
const COMMON_IDF = 2;
// A memory may only answer if at least this share of its own distinctive words
// appear in the prompt. Partly-overlapping memories were being recalled as if
// they were on-topic; this asks both sides to agree.
//
// Coverage alone punishes long memories: "roll out a model to one customer"
// covers only a fifth of a long rollout memory even though it repeats that
// memory's identifying phrase. A shared run of two adjacent content words is
// phrase-level evidence that the two prompts are about the same thing, so it
// passes the gate on its own. The words have to be adjacent in both prompts,
// which keeps unrelated single-topic overlaps out.
const MEMORY_COVERAGE = 0.3;
// A prompt can also be almost entirely explained by a long memory; in that
// case low memory coverage is a length artefact, not a bad match.
const MEMORY_SUFFICIENT = 0.6;

// Meaning-based fallback, only when the lexical engine finds nothing. A memory
// has to be semantically close to the question and clearly ahead of the
// runner-up; the vector comes from a local sentence model, never an API.
// Chosen by scripts/calibrate-semantic.mjs on teacher-written paraphrases and
// the original eval set only: the lowest cut that kept every out-of-domain
// question refused and added no wrong answers. The holdout was not used.
const SEMANTIC_MIN = 0.25;
const SEMANTIC_MARGIN = 0.14;
// A whole alternate phrasing has to line up with the question: both the share
// of the question it explains and the share of the phrasing it covers.
const REWRITE_SCORE = 0.6;
const REWRITE_COVERAGE = 0.4;
// Reranker override prototype. The existing reranker only rescues a refusal;
// this allows a clearly stronger candidate to replace an already-accepted
// memory, but only when the candidate still has real retrieval evidence.
const RERANK_OVERRIDE_MARGIN = 0.02;
const RERANK_RECALL_FLOOR = 0.89;
const RERANK_OVERRIDE_SEMANTIC = 0.7;
const RERANK_OVERRIDE_PHRASING = 0.45;

export { tokenize };

// Token keys are stable across engines and make index construction cheaper.
// Bound the cache so arbitrary user tokens cannot grow it without limit.
const KEY_CACHE_LIMIT = 20_000;
const keyCache = new Map();
const key = (token) => {
  let value = keyCache.get(token);
  if (value === undefined) {
    value = stem(foldSpelling(foldContraction(token)));
    if (keyCache.size >= KEY_CACHE_LIMIT) keyCache.clear();
    keyCache.set(token, value);
  }
  return value;
};

function exactPromptKey(text) {
  return [...new Set(tokenize(text).filter((token) => /^[a-z0-9']+$/.test(token)).map(key))]
    .sort()
    .join(' ');
}

// The Worker uses this before its built-in greeting/thanks replies so a
// user-authored example wins over product behavior when it is an exact match.
export function hasExactPersonaExample(persona, prompt) {
  const wanted = exactPromptKey(prompt);
  if (!wanted) return false;
  return (Array.isArray(persona?.examples) ? persona.examples : []).some(
    (example) => exactPromptKey(example?.user) === wanted,
  );
}

export function createEngine(
  weightSet,
  {
    memoryGate = true,
    memoryVectors = null,
    semanticMin = SEMANTIC_MIN,
    semanticMargin = SEMANTIC_MARGIN,
    rewriteScore = REWRITE_SCORE,
    rewriteCoverage = REWRITE_COVERAGE,
    rerank = null,
    rerankOverride = false,
    rerankOverrideMargin = RERANK_OVERRIDE_MARGIN,
    rerankRecallFloor = RERANK_RECALL_FLOOR,
  } = {},
) {
  const docs = (weightSet.docs || []).map((doc, index) => ({
    index,
    prompt: doc.p,
    answer: doc.a,
    teacher: doc.t || 'seed',
    model: doc.m || '',
    promptTokens: new Set(doc.tokens.map(key)),
    rawTokens: doc.tokens,
  }));

  // Domain aliases are exact phrase keys, not extra memories. A query that
  // contains an alias phrase gets that memory before ordinary lexical ranking;
  // a phrase shared by two memories or an unknown phrase is ignored. This is
  // deliberately independent of document frequency: a short domain phrase
  // such as "prompt injection" should match even when its words are rare.
  const aliasIndex = new Map();
  let maxAliasWords = 0;

  function aliasWords(text) {
    return tokenize(text)
      .filter((token) => /^[a-z0-9']+$/.test(token))
      .map(key)
      // Stemming can turn a content word into a stopword ("makes" -> "make"),
      // so the stopword filter has to run on the normalized token too.
      .filter((token) => !STOPWORDS.has(token));
  }

  for (const entry of weightSet.aliases || []) {
    if (!docs[entry?.i]) continue;
    for (const phrase of Array.isArray(entry.a) ? entry.a : []) {
      const words = aliasWords(phrase);
      if (words.length < 2) continue;
      const phraseKey = words.join(' ');
      const known = aliasIndex.get(phraseKey);
      if (known === undefined) aliasIndex.set(phraseKey, entry.i);
      else if (known !== entry.i) aliasIndex.set(phraseKey, null);
      maxAliasWords = Math.max(maxAliasWords, words.length);
    }
  }

  function aliasForQuery(tokens) {
    const sequence = aliasWords(tokens);
    if (!sequence.length || !maxAliasWords) return undefined;
    let bestLength = 0;
    const bestIndices = new Set();
    for (let start = 0; start < sequence.length; start += 1) {
      for (let length = 2; length <= maxAliasWords; length += 1) {
        // A slice shorter than `length` is not a phrase of that length: treating
        // it as one let a two-word alias tie with a real three-word alias and
        // cancel both, silently dropping a valid route.
        if (start + length > sequence.length) break;
        const phrase = sequence.slice(start, start + length).join(' ');
        const index = aliasIndex.get(phrase);
        if (index === undefined || index === null) continue;
        if (length > bestLength) {
          bestLength = length;
          bestIndices.clear();
          bestIndices.add(index);
        } else if (length === bestLength) {
          bestIndices.add(index);
        }
      }
    }
    return bestIndices.size === 1 ? [...bestIndices][0] : undefined;
  }

  // Hard-negative memory cards are per-memory retrieval metadata. A card's
  // rare slots name the vocabulary that makes the memory the right one; its
  // hard negatives are neighboring questions that must not be answered by it.
  const memoryCards = new Map();
  for (const entry of weightSet.cards || []) {
    if (!docs[entry?.i]) continue;
    const slots = (Array.isArray(entry.rareSlots) ? entry.rareSlots : [])
      .map((slot) => [...new Set(aliasWords(slot))])
      .filter((slot) => slot.length);
    const negatives = (Array.isArray(entry.hardNegatives) ? entry.hardNegatives : [])
      .map((negative) => [...new Set(aliasWords(negative))])
      .filter((negative) => negative.length >= 2);
    memoryCards.set(entry.i, { slots, negatives });
  }

  /**
   * Returns the card's rare-slot hit and whether the query is a hard negative.
   * The rare slot is a positive identity check, not a new similarity score: a
   * carded memory without its slot is rejected instead of being allowed to
   * win on generic overlap such as "website" or "support".
   */
  function cardState(doc, queryWords) {
    const card = memoryCards.get(doc.index);
    if (!card) return { rareMatch: null, hardNegative: false, veto: false };
    const rareMatch = card.slots.find((slot) => slot.every((token) => queryWords.has(token))) || null;
    const hardNegative = card.negatives.some((negative) =>
      negative.every((token) => queryWords.has(token)),
    );
    return {
      rareMatch: rareMatch ? rareMatch.join(' ') : null,
      hardNegative,
      veto: Boolean((card.slots.length && !rareMatch) || hardNegative),
    };
  }

  // The decoded payload arrives already packed, centered and quantised as int8
  // (see embedding.js). Float vectors handed in directly — tests, calibration
  // scripts — are packed the same way, so there is exactly one scan path and
  // the isolate never holds a Float32Array per memory.
  const semanticIndex = memoryVectors
    ? memoryVectors.data
      ? memoryVectors
      : Array.isArray(memoryVectors.vectors) &&
          memoryVectors.vectors.length === docs.length &&
          memoryVectors.dim
        ? packMemoryVectors(memoryVectors.vectors, memoryVectors.dim)
        : null
    : null;

  // Sentence embeddings share a common direction, so every memory looks
  // vaguely similar to every question and the useful range is compressed.
  // Subtracting the average memory direction makes a memory that actually
  // answers the question stand out from one that is merely on-topic. The mean
  // travels with the packed index so memory and query use the same one.
  let centerQuery = (vector) => vector;
  if (semanticIndex && semanticIndex.mean) {
    const mean = semanticIndex.mean;
    const dim = semanticIndex.dim;
    centerQuery = (vector) => {
      const out = new Float32Array(dim);
      let norm = 0;
      for (let index = 0; index < dim; index += 1) {
        out[index] = vector[index] - mean[index];
        norm += out[index] * out[index];
      }
      norm = Math.sqrt(norm);
      if (!norm) return vector;
      for (let index = 0; index < dim; index += 1) out[index] /= norm;
      return out;
    };
  }

  // Keep the best `limit` memories without building and sorting one object per
  // memory on every query. Ties keep document order, like the stable sort this
  // replaces, so ranking is unchanged.
  function semanticRank(vector, limit) {
    const similarities = closestPerDoc(vector, semanticIndex);
    const rows = [];
    for (let index = 0; index < similarities.length; index += 1) {
      const similarity = similarities[index];
      if (rows.length === limit && similarity <= rows[rows.length - 1].similarity) continue;
      let at = rows.length;
      while (at > 0 && rows[at - 1].similarity < similarity) at -= 1;
      rows.splice(at, 0, { index, similarity });
      if (rows.length > limit) rows.pop();
    }
    return rows;
  }

  const totalDocs = docs.length || 1;

  // Document frequency is recomputed from the memories, so weights trained
  // before stemming existed still score correctly.
  const df = new Map();
  for (const doc of docs) {
    for (const token of doc.promptTokens) df.set(token, (df.get(token) || 0) + 1);
  }

  const idfCache = new Map();
  const idf = (token) => {
    let value = idfCache.get(token);
    if (value === undefined) {
      value = Math.log((totalDocs + 1) / ((df.get(token) || 0) + 1)) + 1;
      idfCache.set(token, value);
    }
    return value;
  };

  const baseVocab = new Set(df.keys());

  // Weight of a memory's own distinctive words, used for the coverage gate.
  function contentWeight(tokens) {
    let total = 0;
    for (const token of tokens) {
      if (STOPWORDS.has(token) || idf(token) < COMMON_IDF) continue;
      total += idf(token);
    }
    return total;
  }

  const contentCache = new Map();
  const isContent = (token) => {
    let value = contentCache.get(token);
    if (value === undefined) {
      value = /^[a-z0-9']+$/.test(token) && !STOPWORDS.has(token) && idf(key(token)) >= COMMON_IDF;
      contentCache.set(token, value);
    }
    return value;
  };

  function bigramSet(tokens) {
    const sequence = tokens.map(key);
    const out = new Set();
    for (let index = 0; index < sequence.length - 1; index += 1) {
      const left = sequence[index];
      const right = sequence[index + 1];
      if (!isContent(left) || !isContent(right)) continue;
      out.add(`${left} ${right}`);
    }
    return out;
  }

  function contentSequence(tokens) {
    return tokens.map(key).filter((token) => isContent(token));
  }

  for (const doc of docs) {
    doc.contentWeight = contentWeight(doc.promptTokens);
    doc.bigrams = bigramSet(doc.rawTokens);
    doc.contentSeq = contentSequence(doc.rawTokens);
  }

  // Second index: every alternate phrasing the teacher wrote, scored in its own
  // vocabulary so the words it chose are weighted against each other rather
  // than against the corpus.
  const rewriteDocs = (weightSet.rewrites || [])
    .map((entry) => ({ index: entry.i, tokens: new Set(entry.t.map(key)) }))
    .filter((entry) => docs[entry.index]);

  const rewriteDf = new Map();
  // An exact phrasing the teacher wrote is stronger evidence than a partial
  // word overlap with a different memory. Keep the whole-token set so the
  // query can be recognised even when the words arrive in another order.
  const rewriteExact = new Map();
  for (const entry of rewriteDocs) {
    const phraseKey = [...entry.tokens].sort().join(' ');
    if (phraseKey && !rewriteExact.has(phraseKey)) rewriteExact.set(phraseKey, entry.index);
  }
  for (const entry of rewriteDocs) {
    for (const token of entry.tokens) rewriteDf.set(token, (rewriteDf.get(token) || 0) + 1);
  }
  const rewriteTotal = rewriteDocs.length || 1;
  const rewriteIdf = (token) => Math.log((rewriteTotal + 1) / ((rewriteDf.get(token) || 0) + 1)) + 1;
  const rewriteVocabulary = new Set([...baseVocab, ...rewriteDf.keys()]);
  for (const entry of rewriteDocs) {
    let total = 0;
    for (const token of entry.tokens) {
      if (STOPWORDS.has(token) || rewriteIdf(token) < COMMON_IDF) continue;
      total += rewriteIdf(token);
    }
    entry.contentWeight = total;
  }

  /**
   * A word counts only if it is specific enough to mean something: not a
   * function word, present in some memory, and rarer than a third of the corpus.
   */
  function contentSet(tokens, vocabulary) {
    const out = new Set();
    for (const token of tokens) {
      const folded = key(token);
      if (!/^[a-z0-9']+$/.test(token) || STOPWORDS.has(token) || STOPWORDS.has(folded)) continue;
      if (vocabulary.has(folded) && idf(folded) >= COMMON_IDF) out.add(folded);
      // A word the corpus never uses can still be answered through a synonym
      // it does use: "confidence" reaches the memory about being uncertain.
      for (const synonym of synonymsFor(folded)) {
        if (vocabulary.has(synonym) && idf(synonym) >= COMMON_IDF) out.add(synonym);
      }
    }
    return out;
  }

  /**
   * Everything `analyse` needs except the document: the query's content words,
   * their synonyms inside the vocabulary, and their weights. This used to be
   * rebuilt for every one of 20,120 memories on every question.
   */
  function prepareContent(queryTokens, allowed, idfOf) {
    const content = [...new Set(queryTokens.map(key).filter(isContent))];
    const prepared = [];
    for (const token of content) {
      const alternatives = [token, ...synonymsFor(token)].filter((alternative) =>
        allowed.has(alternative),
      );
      if (!alternatives.length) continue; // unknown to the corpus, and no synonym either
      const weight = allowed.has(token) ? idfOf(token) : Math.max(...alternatives.map(idfOf));
      prepared.push({ token, alternatives, weight });
    }
    return prepared;
  }

  function analysePrepared(prepared, docSet) {
    let total = 0;
    let matched = 0;
    let hits = 0;
    const matchedTokens = [];
    for (const entry of prepared) {
      total += entry.weight;
      if (entry.alternatives.some((alternative) => docSet.has(alternative))) {
        matched += entry.weight;
        hits += 1;
        matchedTokens.push(entry.token);
      }
    }
    return { score: total ? matched / total : 0, hits, matched, matchedTokens };
  }

  function personaDocs(persona) {
    const list = [];
    for (const example of Array.isArray(persona?.examples) ? persona.examples : []) {
      const prompt = typeof example?.user === 'string' ? example.user.trim() : '';
      const answer = typeof example?.assistant === 'string' ? example.assistant.trim() : '';
      if (!prompt || !answer) continue;
      const promptTokens = new Set(contentTokensFor(prompt));
      list.push({
        prompt,
        answer,
        promptTokens,
        bigrams: new Set(),
        contentSeq: contentTokensFor(prompt),
        contentWeight: contentWeight(promptTokens),
        own: true,
        teacher: 'your examples',
        model: '',
      });
    }
    return list;
  }

  /**
   * Approved shared pairs are ordinary memories: the same scoring retrieves
   * them, but they carry no persona boost, and their prompts are hidden from
   * the per-message `why` block that every client receives.
   */
  /**
   * Device memories arrive with the request, scoped to this account and this
   * device. They are scored like ordinary memories but keep their own label so
   * a reply can say the fact came from the device, not the trained corpus.
   */
  function deviceDocs(list) {
    const device = [];
    for (const entry of Array.isArray(list) ? list : []) {
      const prompt = typeof entry?.prompt === 'string' ? entry.prompt.trim() : '';
      const answer = typeof entry?.answer === 'string' ? entry.answer.trim() : '';
      if (!prompt || !answer) continue;
      const promptTokens = new Set(contentTokensFor(prompt));
      device.push({
        prompt,
        answer,
        promptTokens,
        bigrams: new Set(),
        contentSeq: contentTokensFor(prompt),
        contentWeight: contentWeight(promptTokens),
        own: true,
        device: true,
        kind:
          entry?.kind === 'research' ? 'research' : entry?.kind === 'fact' ? 'fact' : null,
        teacher: 'this device',
        model: '',
      });
    }
    return device;
  }

  function sharedDocs(list) {
    const shared = [];
    for (const example of Array.isArray(list) ? list : []) {
      const prompt = typeof example?.prompt === 'string' ? example.prompt.trim() : '';
      const answer = typeof example?.answer === 'string' ? example.answer.trim() : '';
      if (!prompt || !answer) continue;
      const promptTokens = new Set(contentTokensFor(prompt));
      shared.push({
        prompt,
        answer,
        promptTokens,
        bigrams: new Set(),
        contentSeq: contentTokensFor(prompt),
        contentWeight: contentWeight(promptTokens),
        own: false,
        shared: true,
        teacher: 'shared learning',
        model: '',
      });
    }
    return shared;
  }

  function contentTokensFor(text) {
    return tokenize(text)
      .filter((token) => /^[a-z0-9']+$/.test(token) && !STOPWORDS.has(token))
      .map(stem);
  }

  function chunkText(text) {
    return String(text).match(/\S+\s*/g) || [];
  }

  function knowledge(limit = 12) {
    const teachers = {};
    for (const doc of docs) teachers[doc.teacher] = (teachers[doc.teacher] || 0) + 1;
    return {
      teachers,
      recent: docs.slice(-limit).map((doc) => ({
        prompt: doc.prompt,
        teacher: doc.teacher,
        model: doc.model,
      })),
    };
  }

  function modelInfo() {
    const teachers = {};
    for (const doc of docs) teachers[doc.teacher] = (teachers[doc.teacher] || 0) + 1;
    return {
      name: weightSet.name,
      version: weightSet.version,
      pairs: weightSet.pairs,
      vocab: weightSet.vocab,
      snapshot: weightSet.snapshot || null,
      local: true,
      teachers,
    };
  }

  /**
   * A local, read-only view of the trained memories. This is the data behind
   * the inspector: a prompt/answer/teacher search, never a teacher call.
   */
  function searchMemories(query = '', limit = 60) {
    const text = String(query || '').trim();
    const lowered = text.toLowerCase();
    const queryTokens = [
      ...new Set(
        tokenize(text)
          .filter((token) => /^[a-z0-9']+$/.test(token))
          .map(key)
          .filter((token) => !STOPWORDS.has(token)),
      ),
    ];
    const cap = Math.max(1, Math.min(200, Number.isFinite(Number(limit)) ? Number(limit) : 60));
    const entries = docs.map((doc, index) => {
      const prompt = doc.prompt || '';
      const answer = doc.answer || '';
      const teacher = doc.teacher || 'seed';
      const model = doc.model || '';
      const haystack = `${prompt}\n${answer}\n${teacher}\n${model}`;
      const hayTokens = new Set(
        tokenize(haystack)
          .filter((token) => /^[a-z0-9']+$/.test(token))
          .map(key),
      );
      let score = 0;
      if (lowered) {
        if (prompt.toLowerCase().includes(lowered)) score += 8;
        else if (answer.toLowerCase().includes(lowered)) score += 4;
        else if (teacher.toLowerCase().includes(lowered)) score += 2;
      }
      for (const token of queryTokens) if (hayTokens.has(token)) score += 2;
      return { index, prompt, answer, teacher, model, score };
    });

    const matches = (lowered || queryTokens.length ? entries.filter((entry) => entry.score > 0) : entries)
      .sort((left, right) => right.score - left.score || right.index - left.index);

    return {
      query: text,
      total: matches.length,
      memories: matches.slice(0, cap),
    };
  }

  function createReply({
    messages = [],
    persona = {},
    device = [],
    shared = [],
    embedding = null,
    debugCandidates = false,
  } = {}) {
    const userTurns = messages.filter((turn) => turn?.role === 'user' && typeof turn.content === 'string');
    const latest = userTurns[userTurns.length - 1]?.content || '';
    // Only the current prompt decides the match: an old turn must not drag an
    // unrelated question back to an earlier memory.
    const queryTokens = tokenize(latest);
    const exactKey = exactPromptKey(latest);
    const aliasMatch = aliasForQuery(queryTokens);
    const exactIndex = exactKey ? rewriteExact.get(exactKey) : undefined;
    const queryWords = new Set(aliasWords(latest));

    const personaExtra = personaDocs(persona);
    const extra = [...personaExtra, ...deviceDocs(device), ...sharedDocs(shared)];
    // A word only an approved shared pair uses still has to be matchable, or
    // the pair could never answer the question it was written for. Shared
    // prompts therefore widen the vocabulary, but they do not affect the
    // corpus's document frequencies.
    const vocabulary = new Set([
      ...baseVocab,
      ...extra.flatMap((doc) => [...doc.promptTokens]),
    ]);
    const queryContent = [
      ...new Set(
        queryTokens
          .map(key)
          .filter(
            (token) =>
              /^[a-z0-9']+$/.test(token) &&
              !STOPWORDS.has(token) &&
              !STOPWORDS.has(key(token)),
          ),
      ),
    ];
    const allowed = contentSet(queryTokens, vocabulary);
    const bias = contentSet(tokenize(persona?.instructions || ''), vocabulary);
    const queryBigrams = bigramSet(queryTokens);

    // One prepared query per (vocabulary, idf) pair, reused by every memory
    // instead of rebuilding the query's weights 20,120 times.
    const preparedCache = new Map();
    const prepareQuery = (allowedSet, idfOf = idf) => {
      let byIdf = preparedCache.get(allowedSet);
      if (!byIdf) {
        byIdf = new Map();
        preparedCache.set(allowedSet, byIdf);
      }
      let prepared = byIdf.get(idfOf);
      if (!prepared) {
        prepared = prepareContent(queryTokens, allowedSet, idfOf);
        byIdf.set(idfOf, prepared);
      }
      return prepared;
    };
    const lexicalPrepared = prepareQuery(allowed);

    // Every semantic path in one reply asks the same question of the same
    // index, so scan it at most once.
    const canUseSemantic = Boolean(
      semanticIndex && embedding && embedding.length === semanticIndex.dim,
    );
    let semanticCache = null;
    const semanticRows = () => {
      if (!canUseSemantic) return [];
      if (!semanticCache) semanticCache = semanticRank(centerQuery(embedding), 12);
      return semanticCache;
    };

    function scoreDoc(doc) {
      const { score, hits, matched, matchedTokens } = analysePrepared(lexicalPrepared, doc.promptTokens);
      const shared = [...bias].filter((token) => doc.promptTokens.has(token)).length;
      const nudge = Math.min(0.06, shared * 0.02);
      const memoryCoverage = doc.contentWeight ? matched / doc.contentWeight : 1;
      let phrase = false;
      for (const bigram of queryBigrams) {
        if (doc.bigrams.has(bigram)) {
          phrase = true;
          break;
        }
      }
      const card = cardState(doc, queryWords);
      return {
        index: doc.index,
        answer: doc.answer,
        source: doc.prompt,
        promptTokens: doc.promptTokens,
        teacher: doc.teacher,
        model: doc.model,
        score: score * (doc.own ? 1.12 : 1) + nudge,
        hits,
        matchedTokens,
        memoryCoverage,
        phrase,
        rareMatch: card.rareMatch,
        hardNegative: card.hardNegative,
        cardVeto: card.veto,
        own: Boolean(doc.own),
        shared: Boolean(doc.shared),
        device: Boolean(doc.device),
        kind: doc.kind || null,
        contentSeq: doc.contentSeq,
        bigrams: doc.bigrams,
      };
    }

    /**
     * A marginal two-word overlap cannot answer a question whose remaining
     * subject words the memory never mentions. At 20,120 pairs, generic pairs
     * such as "side effects" or "support ticket" turned unrelated questions
     * into recalls once a neighbor happened to contain them. A decisive memory
     * (three hits or high coverage) and a carded rare slot are exempt; so are
     * user-authored and shared memories, whose prompts the user controls.
     */
    function underSpecified(doc) {
      if (doc.own || doc.shared || doc.rareMatch) return false;
      if (doc.hits > MIN_CONTENT_HITS || doc.memoryCoverage >= MEMORY_SUFFICIENT) return false;
      const unmatched = queryContent.filter(
        (token) =>
          !doc.promptTokens.has(token) &&
          !synonymsFor(token).some((synonym) => doc.promptTokens.has(synonym)),
      );
      const unknown = unmatched.filter(
        (token) =>
          !vocabulary.has(token) &&
          !synonymsFor(token).some((synonym) => vocabulary.has(synonym)),
      );
      // One unknown subject word is enough only when the memory also covers
      // little of its own text: "ibuprofen" must not ride on "side effects",
      // while a generic extra word in a well-covered memory is harmless.
      return unmatched.length >= 2 || (unknown.length >= 1 && doc.memoryCoverage < RECALL_THRESHOLD);
    }

    const analysed = [...docs, ...extra]
      .map(scoreDoc)
      .sort((left, right) => right.score - left.score);
    const ranked = analysed.filter(
      (doc) =>
        !doc.cardVeto &&
        !underSpecified(doc) &&
        (!memoryGate ||
          doc.memoryCoverage >= MEMORY_COVERAGE ||
          doc.phrase ||
          // A rare slot is a deliberate identity hit: "S3" may be the only
          // word shared with the hosting memory, but it is the right memory.
          Boolean(doc.rareMatch) ||
          // Every word the question uses is in this memory: no length penalty.
          doc.score >= 0.999),
    );

    // A two-word match that is a unit in the memory but split by an unrelated
    // word in the prompt is a different compound: "train tickets" is not
    // "train on support tickets". Only marginal two-hit matches are rejected.
    function compoundConflict(doc) {
      if (doc.hits !== MIN_CONTENT_HITS || doc.memoryCoverage >= MEMORY_SUFFICIENT) return false;
      if (!Array.isArray(doc.contentSeq)) return false;
      const docPositions = doc.matchedTokens.map((token) => doc.contentSeq.indexOf(token));
      if (docPositions.some((index) => index === -1)) return false;
      if (Math.abs(docPositions[0] - docPositions[1]) !== 1) return false;
      const querySeq = contentSequence(queryTokens);
      const queryPositions = doc.matchedTokens.map((token) => querySeq.indexOf(token));
      if (queryPositions.some((index) => index === -1)) return false;
      return Math.abs(queryPositions[0] - queryPositions[1]) !== 1;
    }

    // A candidate union keeps one row per memory and records every path that
    // found it. The reranker can then compare lexical, phrasing, alias and
    // semantic evidence instead of letting the first passing path win.
    function buildCandidateUnion({ includeSemantic = true } = {}) {
      const byKey = new Map();
      const lexicalByIndex = new Map();
      for (const row of analysed) {
        if (row.index !== undefined) lexicalByIndex.set(row.index, row);
      }
      const lexicalFeatures = (row) => ({
        score: row.score,
        hits: row.hits,
        coverage: row.memoryCoverage,
        phrase: row.phrase,
        rare: Boolean(row.rareMatch),
      });
      const add = (row) => {
        if (!row || row.cardVeto) return null;
        const key = row.index !== undefined ? `doc:${row.index}` : `source:${row.source}`;
        let candidate = byKey.get(key);
        if (!candidate) {
          candidate = {
            key,
            index: row.index,
            source: row.source,
            answer: row.answer,
            teacher: row.teacher,
            model: row.model,
            shared: Boolean(row.shared),
            device: Boolean(row.device),
            kind: row.kind || null,
            lexical: lexicalFeatures(row),
            phrasing: null,
            semantic: null,
            alias: false,
            exact: false,
            underSpecified: Boolean(underSpecified(row)),
            hits: row.hits,
            memoryCoverage: row.memoryCoverage,
          };
          byKey.set(key, candidate);
        } else if (!candidate.lexical) {
          candidate.lexical = lexicalFeatures(row);
        }
        return candidate;
      };

      for (const row of analysed.slice(0, 12)) add(row);

      if (aliasMatch !== undefined) {
        const candidate = add(lexicalByIndex.get(aliasMatch));
        if (candidate) candidate.alias = true;
      }
      if (exactIndex !== undefined) {
        const candidate = add(lexicalByIndex.get(exactIndex));
        if (candidate) candidate.exact = true;
      }

      if (rewriteDocs.length) {
        const phraseAllowed = contentSet(queryTokens, rewriteVocabulary);
        const phrasePrepared = prepareQuery(phraseAllowed, rewriteIdf);
        const phraseRows = rewriteDocs
          .map((entry) => {
            const { score, hits, matched } = analysePrepared(phrasePrepared, entry.tokens);
            return {
              entry,
              score,
              hits,
              coverage: entry.contentWeight ? matched / entry.contentWeight : 0,
            };
          })
          .sort((left, right) => right.score - left.score)
          .slice(0, 12);
        for (const match of phraseRows) {
          const candidate = add(lexicalByIndex.get(match.entry.index));
          if (!candidate) continue;
          if (!candidate.phrasing || match.score > candidate.phrasing.score) {
            candidate.phrasing = {
              score: match.score,
              hits: match.hits,
              coverage: match.coverage,
              exact: match.entry.index === exactIndex,
            };
          }
        }
      }

      if (includeSemantic && canUseSemantic) {
        semanticRows().forEach((match, index) => {
          const candidate = add(lexicalByIndex.get(match.index));
          if (!candidate) return;
          candidate.semantic = { similarity: match.similarity, top: index === 0 };
        });
      }

      return [...byKey.values()];
    }

    // A whole-prompt alias or phrasing, or a memory whose own words are all
    // present, is already decisive. Do not pay for a 1,152-vector scan just to
    // add semantic features the guarded reranker will not use. Debug mode keeps
    // the full union so the inspector and its tests still see every path.
    const lexicalBest = ranked.find((doc) => !compoundConflict(doc));
    const exactUsable =
      exactIndex !== undefined && docs[exactIndex] && !cardState(docs[exactIndex], queryWords).veto;
    const aliasUsable =
      aliasMatch !== undefined && docs[aliasMatch] && !cardState(docs[aliasMatch], queryWords).veto;
    const strongLexical = Boolean(
      exactUsable ||
        aliasUsable ||
        (lexicalBest && (lexicalBest.score >= 0.999 || lexicalBest.memoryCoverage >= 1)),
    );
    const candidateUnion =
      rerank || debugCandidates
        ? buildCandidateUnion({
            includeSemantic: debugCandidates || !strongLexical || rerankOverride,
          })
        : null;

    let best = lexicalBest;
    // An exact domain alias is stronger than a partial lexical overlap. It
    // sits just below a whole teacher phrasing, which is the most deliberate
    // signal and can still correct an incidental alias phrase. A carded memory
    // still has to satisfy its rare slot and hard negatives.
    if (aliasMatch !== undefined && docs[aliasMatch] && !cardState(docs[aliasMatch], queryWords).veto) {
      const aliasDoc = docs[aliasMatch];
      best = {
        answer: aliasDoc.answer,
        source: aliasDoc.prompt,
        teacher: aliasDoc.teacher,
        model: aliasDoc.model,
        shared: Boolean(aliasDoc.shared),
        own: Boolean(aliasDoc.own),
        device: Boolean(aliasDoc.device),
        kind: aliasDoc.kind || null,
        score: 1,
        hits: MIN_CONTENT_HITS,
        memoryCoverage: 1,
        via: 'alias',
      };
    }
    // A phrasing the teacher wrote for one memory should not lose to a
    // different memory that merely shares enough words to pass the recall
    // gate. Exact token-set matches are deliberate, so they win.
    if (exactIndex !== undefined && docs[exactIndex] && !cardState(docs[exactIndex], queryWords).veto) {
      const exactDoc = docs[exactIndex];
      best = {
        answer: exactDoc.answer,
        source: exactDoc.prompt,
        teacher: exactDoc.teacher,
        model: exactDoc.model,
        shared: Boolean(exactDoc.shared),
        own: Boolean(exactDoc.own),
        device: Boolean(exactDoc.device),
        kind: exactDoc.kind || null,
        score: 1,
        hits: MIN_CONTENT_HITS,
        memoryCoverage: 1,
        via: 'phrasing',
      };
    }
    const answers = (doc) =>
      Boolean(doc) &&
      (Boolean(doc.semantic) ||
        Boolean(doc.rareMatch) ||
        // A user-authored example in the training panel is an explicit exact
        // answer. Short examples such as "hello" have only one content word
        // and would otherwise be rejected by the two-hit corpus guard.
        Boolean(doc.own && doc.hits >= 1 && doc.score >= 1 && doc.memoryCoverage >= 1) ||
        (doc.hits >= MIN_CONTENT_HITS &&
          (doc.score >= RECALL_THRESHOLD || doc.memoryCoverage >= MEMORY_SUFFICIENT)));
    if (best?.rareMatch && !best.via) best.via = 'rare-slot';

    // If the memory's own words do not line up, try the phrasings the teacher
    // wrote for it. The question has to match a whole phrasing, so this is
    // still a word-level check — just against words chosen to mean the same
    // thing rather than the exact ones in the training prompt.
    if (!answers(best) && rewriteDocs.length) {
      const allowed = contentSet(queryTokens, rewriteVocabulary);
      const prepared = prepareQuery(allowed, rewriteIdf);
      let match = null;
      for (const entry of rewriteDocs) {
        const { score, hits, matched } = analysePrepared(prepared, entry.tokens);
        if (!match || score > match.score) match = { ...entry, score, hits, matched };
      }
      const source = match && docs[match.index];
      const coverage = match && match.contentWeight ? match.matched / match.contentWeight : 0;
      if (
        source &&
        match.hits >= MIN_CONTENT_HITS &&
        match.score >= rewriteScore &&
        coverage >= rewriteCoverage &&
        (!best || source.prompt !== best.source) &&
        !cardState(source, queryWords).veto
      ) {
        best = {
          answer: source.answer,
          source: source.prompt,
          teacher: source.teacher,
          model: source.model,
          shared: Boolean(source.shared),
          own: Boolean(source.own),
          device: Boolean(source.device),
          kind: source.kind || null,
          score: match.score,
          via: 'phrasing',
        };
      }
    }

    if (!answers(best) && canUseSemantic) {
      const scored = semanticRows();
      const winner = scored[0];
      const runnerUp = scored[1];
      const margin = winner ? winner.similarity - (runnerUp?.similarity || 0) : 0;
      const winnerDoc = winner ? docs[winner.index] : null;
      if (
        winnerDoc &&
        winner.similarity >= semanticMin &&
        margin >= semanticMargin &&
        // The lexical engine may have rejected this same memory as a compound
        // mismatch ("train tickets" for "train on support tickets"); do not
        // let the semantic path smuggle it back in either.
        (!best || winnerDoc.prompt !== best.source) &&
        !cardState(winnerDoc, queryWords).veto
      ) {
        best = {
          answer: winnerDoc.answer,
          source: winnerDoc.prompt,
          teacher: winnerDoc.teacher,
          model: winnerDoc.model,
          shared: Boolean(winnerDoc.shared),
          own: Boolean(winnerDoc.own),
          device: Boolean(winnerDoc.device),
          kind: winnerDoc.kind || null,
          score: winner.similarity,
          semantic: true,
          via: 'meaning',
        };
      }
    }

    // A curated device fact is deliberate evidence, not a web finding. If the
    // lexical, phrasing, alias or semantic path picked a same-query research
    // record, the accepted fact wins instead. The research record stays in the
    // candidate report for inspection but cannot displace the fact.
    const curatedFact = analysed.find(
      (doc) =>
        doc.device &&
        doc.kind === 'fact' &&
        !doc.cardVeto &&
        !compoundConflict(doc) &&
        answers(doc),
    );
    let curatedDisplaced = null;
    if (curatedFact && best?.device && best.kind === 'research') {
      curatedDisplaced = best;
      best = curatedFact;
    }

    // The old accepted winner is candidate evidence, not a hard override.
    // The calibrated model can defer to it when it is the safer choice.
    if (candidateUnion && best?.source && answers(best)) {
      let currentCandidate = candidateUnion.find((candidate) => candidate.source === best.source);
      if (!currentCandidate) {
        const row = analysed.find((candidate) => candidate.source === best.source);
        currentCandidate = {
          key: `current:${best.source}`,
          index: row?.index,
          source: best.source,
          answer: best.answer,
          teacher: best.teacher,
          model: best.model,
          device: Boolean(best.device || row?.device),
          kind: best.kind || row?.kind || null,
          lexical: row
            ? {
                score: row.score,
                hits: row.hits,
                coverage: row.memoryCoverage,
                phrase: row.phrase,
                rare: Boolean(row.rareMatch),
              }
            : {
                score: best.score,
                hits: best.hits || 0,
                coverage: best.memoryCoverage || 0,
                phrase: false,
                rare: Boolean(best.rareMatch),
              },
          phrasing: null,
          semantic: null,
          alias: best.via === 'alias',
          exact: best.via === 'phrasing',
          hits: best.hits || row?.hits || 0,
          memoryCoverage: best.memoryCoverage || row?.memoryCoverage || 0,
        };
        candidateUnion.push(currentCandidate);
      }
      currentCandidate.current = true;
    }

    let rerankRows = null;
    let rerankAccepted = false;
    let rerankThreshold = null;
    if (rerank && candidateUnion) {
      const outcome = rerankUnion(candidateUnion, rerank);
      rerankRows = outcome.rows;
      rerankThreshold = outcome.threshold;
      // A strong semantic paraphrase is legitimate evidence even when its
      // lexical overlap is too sparse for the ordinary under-specified gate.
      // Keep the gate for weakly supported candidates, but do not let it veto
      // a candidate the semantic path has already found with confidence.
      const semanticallySupported = (candidate) =>
        (candidate.semantic?.similarity || 0) >= RERANK_OVERRIDE_SEMANTIC;
      const underSpecifiedVeto = (candidate) =>
        Boolean(candidate.underSpecified) && !semanticallySupported(candidate);
      // Evidence gate for a replacement or a new recall: a high model score
      // alone is not enough. Either the candidate shares at least two content
      // hits, or it is a strong semantic paraphrase with real phrasing
      // coverage. This blocks the reranker's confident but shallow matches
      // (for example, one date word) from displacing a correct memory.
      const hasEvidence = (candidate) =>
        !underSpecifiedVeto(candidate) &&
        ((candidate.lexical?.hits || 0) >= MIN_CONTENT_HITS ||
          ((candidate.semantic?.similarity || 0) >= RERANK_OVERRIDE_SEMANTIC &&
            (candidate.phrasing?.coverage || 0) >= RERANK_OVERRIDE_PHRASING));
      const rankedCandidate = (row) => ({
        answer: row.candidate.answer,
        source: row.candidate.source,
        teacher: row.candidate.teacher,
        model: row.candidate.model,
        device: Boolean(row.candidate.device),
        kind: row.candidate.kind || null,
        score: row.probability,
        hits: row.candidate.lexical?.hits || 0,
        memoryCoverage: row.candidate.lexical?.coverage || 0,
        rareMatch: row.candidate.lexical?.rare || null,
        via: 'rerank',
      });

      const currentRow = outcome.rows.find((row) => row.candidate.current);
      const top = outcome.rows[0];
      const recallFloor = rerankOverride ? Math.min(outcome.threshold, rerankRecallFloor) : outcome.threshold;
      if (currentRow) {
        // The exact default path keeps the accepted memory. The opt-in
        // override only replaces it when the alternative is clearly ahead,
        // clears the recall floor, and carries independent retrieval evidence.
        const replace =
          rerankOverride &&
          top &&
          top !== currentRow &&
          top.probability >= recallFloor &&
          top.probability - currentRow.probability >= rerankOverrideMargin &&
          hasEvidence(top.candidate);
        if (replace) {
          best = rankedCandidate(top);
          rerankAccepted = true;
        } else {
          // Keep the existing accepted object (including its via label and
          // score) so the default reranker still defers exactly as before.
          rerankAccepted = true;
        }
      } else if (
        top &&
        top.probability >= outcome.threshold &&
        // The under-specified rule is a lexical heuristic for the *lexical*
        // path: two generic word hits should not answer a question whose other
        // subject words are absent. The reranker is the calibrated model, so a
        // candidate it clears its own threshold for is decided by that score;
        // all it still needs is one real content hit, not a bare semantic
        // ghost. Applying the lexical veto on top of the model refused
        // paraphrases the model itself was confident about (0.95-0.96).
        ((top.candidate.lexical?.hits || 0) >= 1 || semanticallySupported(top.candidate))
      ) {
        best = rankedCandidate(top);
        rerankAccepted = true;
      } else {
        best = null;
      }
    }

    const explainMemory = (doc) =>
      doc
        ? {
            prompt: doc.shared ? '[shared example]' : doc.source,
            answer: doc.answer,
            teacher: doc.teacher,
            model: doc.model,
            kind: doc.kind || null,
            score: Number((doc.score || 0).toFixed(3)),
            hits: doc.hits || 0,
            coverage: Number((doc.memoryCoverage || 0).toFixed(3)),
            via: doc.via || null,
          }
        : null;
    const explainCandidate = (row) =>
      row
        ? {
            prompt: row.candidate.shared ? '[shared example]' : row.candidate.source,
            answer: row.candidate.answer,
            teacher: row.candidate.teacher,
            model: row.candidate.model,
            kind: row.candidate.kind || null,
            score: Number((row.probability || 0).toFixed(3)),
            hits: row.candidate.lexical?.hits || 0,
            coverage: Number((row.candidate.lexical?.coverage || 0).toFixed(3)),
            via: 'rerank',
          }
        : null;
    const accepted = rerank ? rerankAccepted : answers(best);
    const winner = accepted ? best : null;
    const closest = accepted ? null : rerankRows?.[0] || best || ranked[0] || null;
    const closestSource = closest?.candidate?.source || closest?.source;
    const rerankRunner = rerankRows?.find(
      (row) => row.candidate.source !== (winner?.source || closestSource),
    );
    const runnerUp = rerankRunner
      ? rerankRunner
      : ranked.find((doc) => doc.source !== (winner?.source || closestSource));
    const why = {
      query: latest,
      winner: explainMemory(winner),
      // When a curated fact displaces a same-query research record, that record
      // is the runner-up the user actually needs to see, not an unrelated
      // corpus neighbor the reranker happened to score higher.
      runnerUp: curatedDisplaced
        ? explainMemory(curatedDisplaced)
        : rerankRunner
          ? explainCandidate(rerankRunner)
          : explainMemory(runnerUp),
      closest: accepted
        ? null
        : rerankRows?.[0]
          ? explainCandidate(rerankRows[0])
          : explainMemory(closest),
      thresholds: {
        recall: RECALL_THRESHOLD,
        coverage: MEMORY_COVERAGE,
        minHits: MIN_CONTENT_HITS,
        ...(rerankThreshold !== null ? { rerank: rerankThreshold } : {}),
      },
    };
    const candidateReport = rerankRows
      ? rerankRows.map((row) => ({ ...row.candidate, probability: row.probability }))
      : candidateUnion;

    const reply = (
      mode,
      answer,
      score,
      taught = { teacher: null, model: null, source: null, via: null },
    ) => ({
      mode,
      score: Number(Math.max(0, Math.min(1, score)).toFixed(3)),
      teacher: taught.teacher,
      model: taught.model,
      source: taught.source,
      via: taught.via || null,
      tokens: tokenize(answer),
      chunks: chunkText(answer),
    });

    if (!accepted) {
      const result = reply('unknown', missLine(), 0);
      result.why = why;
      if (candidateReport) result.candidates = candidateReport;
      return result;
    }

    // Retrieval produces evidence, not the final wording. Compose the reply
    // from the accepted memory and the strongest memories that actually cover
    // the question. A user-authored example is deliberately exact and skips
    // this step.
    const related = best.own
      ? []
      : ranked
          .filter((doc) => !doc.own && doc.source && doc.source !== best.source)
          .slice(0, 10)
          .map((doc) => ({
            source: doc.source,
            answer: doc.answer,
            score: doc.score,
          }));
    const synthesis = best.own
      ? null
      : composeGroundedReply({
          prompt: latest,
          primary: {
            source: best.source,
            answer: best.answer,
            score: best.score,
            via: best.via,
          },
          related,
        });
    const answer = synthesis?.answer || best.answer;
    const result = reply('recalled', answer, best.score, {
      teacher: best.teacher,
      model: best.model,
      source: best.source,
      via: best.via,
    });
    result.why = why;
    if (synthesis) {
      result.composed = Boolean(synthesis.composed);
      result.synthesis = {
        intent: synthesis.intent,
        lead: synthesis.lead,
        leadCoverage: synthesis.leadCoverage,
        sources: synthesis.sources,
        sourceCount: synthesis.sourceCount,
        structured: Boolean(synthesis.structured),
      };
      result.why.synthesis = result.synthesis;
    }
    if (candidateReport) result.candidates = candidateReport;
    return result;
  }

  return { createReply, modelInfo, knowledge, searchMemories, tokenize };
}

