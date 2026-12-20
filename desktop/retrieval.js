'use strict';

/**
 * Offline lookup over Kiln's licensed docs passages (kiln-docs.jsonl).
 *
 * BM25 over word tokens, with heading words counted twice and code identifiers
 * split (useEffect -> use, effect), all in memory. ~9,000 passages index in
 * well under a second and a query takes milliseconds, so the local model gets
 * relevant documentation before every answer without any network.
 */

const fs = require('node:fs');

const STOP = new Set(
  'a an and are as at be by can do does for from how i in is it its me my of on or so that the this to was what when where which who why will with you your'.split(' '),
);

function tokens(text) {
  const out = [];
  for (const raw of String(text).match(/[A-Za-z][A-Za-z0-9]*|\d+/g) || []) {
    const word = raw.toLowerCase();
    if (!STOP.has(word) && word.length > 1) out.push(word);
    // camelCase / PascalCase parts: useEffect -> use, effect
    const parts = raw.split(/(?<=[a-z0-9])(?=[A-Z])/).map((p) => p.toLowerCase());
    if (parts.length > 1) for (const part of parts) if (!STOP.has(part) && part.length > 1) out.push(part);
  }
  return out;
}

function createIndex(passages, { k1 = 1.2, b = 0.75 } = {}) {
  const docs = passages.map((passage) => {
    const counts = new Map();
    const words = [...tokens(passage.title), ...tokens(passage.title), ...tokens(passage.text)];
    for (const word of words) counts.set(word, (counts.get(word) || 0) + 1);
    return { passage, counts, length: words.length };
  });
  const df = new Map();
  for (const doc of docs) for (const word of doc.counts.keys()) df.set(word, (df.get(word) || 0) + 1);
  const avg = docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(1, docs.length);
  const n = docs.length;
  const idf = (word) => {
    const f = df.get(word) || 0;
    return Math.log(1 + (n - f + 0.5) / (f + 0.5));
  };

  function search(query, { limit = 3, minScore = 9 } = {}) {
    const words = [...new Set(tokens(query))];
    if (!words.length) return [];
    const scored = [];
    for (const doc of docs) {
      let score = 0;
      for (const word of words) {
        const tf = doc.counts.get(word);
        if (!tf) continue;
        score += idf(word) * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * doc.length) / avg)));
      }
      if (score >= minScore) scored.push({ score, passage: doc.passage });
    }
    scored.sort((x, y) => y.score - x.score);
    // One passage per page keeps the context varied.
    const seen = new Set();
    const hits = [];
    for (const hit of scored) {
      const key = `${hit.passage.url}#${hit.passage.title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push(hit);
      if (hits.length >= limit) break;
    }
    return hits;
  }

  return { size: n, search };
}

function loadIndex(file) {
  const passages = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
  return createIndex(passages);
}

/** The reference block added to the system prompt, and the sources to show. */
function groundingFor(index, question, { limit = 3, maxChars = 3600 } = {}) {
  if (!index) return { context: '', sources: [] };
  const hits = index.search(question, { limit });
  if (!hits.length) return { context: '', sources: [] };
  const per = Math.floor(maxChars / hits.length);
  const blocks = hits.map(
    ({ passage }, i) => `[${i + 1}] ${passage.source}: ${passage.title}\n${passage.text.slice(0, per)}`,
  );
  return {
    context:
      'Reference passages from the official docs (licensed for this use). Use them when they answer the ' +
      'question and cite them as [1], [2]. If they do not cover the question, answer from what you know or ' +
      'say you are not sure.\n\n' +
      blocks.join('\n\n'),
    sources: hits.map(({ passage }, i) => ({
      n: i + 1,
      title: passage.title,
      source: passage.source,
      licence: passage.licence,
      url: passage.url,
    })),
  };
}

module.exports = { tokens, createIndex, loadIndex, groundingFor };
