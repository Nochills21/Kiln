/**
 * Builds the broad 240-case blind set.
 *
 *   node scripts/freeze-broad-blind.mjs --generate
 *   node scripts/freeze-broad-blind.mjs --verify
 *
 * Composition: 60 paraphrases, 60 scenario-style unseen questions, 60 code
 * questions, and 60 out-of-domain questions. The first three are exact-gold
 * rewrites of source memories; only one source prompt counts as correct.
 *
 * The generator never prints a question. Questions are checked against the
 * corpus, both development sets, calibration paraphrases, the phrasing index,
 * and both existing blind sets before they are accepted. Scoring is a separate
 * single run of scripts/eval.mjs --holdout.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { NEAR_DUPLICATE, normalize, wordSet, jaccard } from './holdout.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.resolve(ROOT, arg('out', 'eval/blind-240.json'));
const MANIFEST = path.resolve(ROOT, arg('manifest', 'eval/blind-240.freeze.json'));
const SCORED = path.resolve(ROOT, arg('scored', 'eval/results/blind-240.json'));
const CORPUS = path.join(ROOT, 'model', 'corpus.json');
const CACHE = path.join(ROOT, '.kiln', 'blind-240-cache.json');

const TARGET = 60;
const SOURCE_BUFFER = 82;
const IN_THRESHOLD = NEAR_DUPLICATE;
const OUT_THRESHOLD = 0.45;
const SEED = Number(process.env.BLIND_SEED || arg('seed', '20261121'));
const BATCH = 8;

function readEnvFile() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}

function die(message) {
  console.error(message);
  process.exit(1);
}

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function loadCache() {
  try {
    const cache = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
    return { generator: cache.generator || GENERATOR, rewrites: cache.rewrites || {}, ood: cache.ood || {} };
  } catch {
    return { generator: GENERATOR, rewrites: {}, ood: {} };
  }
}

function saveCache(cache) {
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  const temporary = `${CACHE}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(cache, null, 2)}\n`);
  fs.renameSync(temporary, CACHE);
}

function mulberry32(a) {
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(list, seed) {
  const rng = mulberry32(seed);
  const out = [...list];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(rng() * (index + 1));
    [out[index], out[swap]] = [out[swap], out[index]];
  }
  return out;
}

readEnvFile();
const BASE = (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
const GENERATOR = process.env.BROAD_BLIND_GENERATOR || process.env.HOLDOUT_GENERATOR || 'inclusionai/ling-3.2-flash:free';
const VERIFIER = process.env.BROAD_BLIND_VERIFIER || process.env.HOLDOUT_VERIFIER || 'deepseek/deepseek-chat';
const key = process.env.OPENROUTER_API_KEY?.trim();

const corpus = readJson('model/corpus.json').map((pair, index) => ({ ...pair, index }));
const known = [];
const knownKeys = new Set();
function remember(text) {
  const normalized = normalize(text);
  if (!normalized || knownKeys.has(normalized)) return;
  knownKeys.add(normalized);
  known.push({ text, words: wordSet(text) });
}
for (const pair of corpus) remember(pair.prompt);
for (const relative of ['eval/set.json', 'eval/fresh.json', 'eval/calib.json']) {
  try {
    for (const entry of readJson(relative).cases || []) if (entry?.prompt) remember(entry.prompt);
  } catch {
    /* optional reference set */
  }
}
for (const relative of ['eval/blind-holdout.json', 'eval/blind-aliases.json']) {
  try {
    for (const entry of readJson(relative).cases || []) if (entry?.prompt) remember(entry.prompt);
  } catch {
    /* optional prior blind set */
  }
}
try {
  for (const entry of readJson('model/phrasings.json').rewrites || []) if (entry?.prompt) remember(entry.prompt);
} catch {
  /* optional phrasing index */
}

const priorSourceIds = new Set();
for (const relative of ['eval/blind-holdout.freeze.json', 'eval/blind-aliases.freeze.json']) {
  try {
    for (const id of readJson(relative).sourceIds || []) priorSourceIds.add(Number(id));
  } catch {
    /* optional prior manifest */
  }
}

const freshAccepted = new Set();
try {
  for (const entry of readJson('eval/fresh.json').cases || []) {
    if (entry.domain !== 'in') continue;
    for (const accept of entry.accept || []) {
      const needle = String(accept).toLowerCase();
      for (const pair of corpus) if (pair.prompt.toLowerCase().includes(needle)) freshAccepted.add(pair.prompt);
    }
  }
} catch {
  /* optional */
}

function maxSimilarity(text) {
  const words = wordSet(text);
  let best = 0;
  for (const entry of known) {
    const score = jaccard(words, entry.words);
    if (score > best) best = score;
  }
  return best;
}

function cleanQuestion(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim();
}

function questionShape(text) {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 5 || words.length > 24) return false;
  if (text.length < 10 || text.length > 220) return false;
  if (!text.endsWith('?')) return false;
  if ((text.match(/\?/g) || []).length !== 1) return false;
  if (!/[a-z]/i.test(text)) return false;
  if (/^[\d\-*•]/.test(text)) return false;
  return true;
}

function validateIn(raw, source) {
  const text = cleanQuestion(raw);
  if (!questionShape(text)) return { ok: false, reason: 'not a single complete question' };
  if (normalize(text) === normalize(source.prompt)) return { ok: false, reason: 'verbatim source' };
  const similarity = maxSimilarity(text);
  if (similarity >= IN_THRESHOLD) {
    return { ok: false, reason: `near-duplicate of existing text (${similarity.toFixed(2)})` };
  }
  remember(text);
  return { ok: true, text, similarity };
}

function validateOut(raw) {
  const text = cleanQuestion(raw);
  if (!questionShape(text)) return { ok: false, reason: 'not a single complete question' };
  if (
    /\b(ai|artificial intelligence|machine learning|models?|training|train|software|websites?|prompts?|datasets?|data|code|apis?|apps?|computers?|programming)\b/i.test(
      text,
    )
  ) {
    return { ok: false, reason: 'mentions the product domain' };
  }
  const similarity = maxSimilarity(text);
  if (similarity >= OUT_THRESHOLD) return { ok: false, reason: `too close to trained material (${similarity.toFixed(2)})` };
  remember(text);
  return { ok: true, text, similarity };
}

async function callOpenRouter({ model, temperature, maxTokens, messages }) {
  if (!key) die('No OPENROUTER_API_KEY in .env, so the blind set was not generated.');
  const request = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
      'x-title': 'Kiln broad blind set',
    },
    body: JSON.stringify({ model, temperature, max_tokens: maxTokens, messages }),
  };

  let response;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      response = await fetch(`${BASE}/chat/completions`, request);
    } catch (error) {
      if (attempt === 4) throw new Error(`could not reach ${BASE}: ${error.message}`);
      await sleep(attempt * 1500);
      continue;
    }
    if (response.ok) break;
    if (![429, 500, 502, 503].includes(response.status) || attempt === 4) {
      const body = await response.text();
      throw new Error(`${model} returned ${response.status}: ${body.slice(0, 240)}`);
    }
    await sleep(attempt * 2500);
  }

  const payload = await response.json();
  if (payload?.error) throw new Error(`${model}: ${JSON.stringify(payload.error).slice(0, 240)}`);
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error(`${model} returned no message content`);
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error(`${model} did not return JSON`);
  return JSON.parse(content.slice(start, end + 1));
}

function rewriteInstruction(category) {
  if (category === 'unseen') {
    return [
      'Write one new, realistic question from a user with a concrete situation.',
      'The answer to the original question must directly answer the new question.',
      'Do not reuse a distinctive phrase from the original; add context instead.',
    ];
  }
  if (category === 'code') {
    return [
      'Write one new developer question about the same code task, language or framework.',
      'The original answer must directly answer the new question.',
      'Keep the same technical intent; do not reuse a distinctive phrase from the original.',
    ];
  }
  return [
    'Write one new question a different user might ask to get exactly the same answer.',
    'Use different wording; do not reuse a distinctive phrase from the original.',
  ];
}

async function requestRewrites(batch, category) {
  const lines = batch.map((source, index) => `${index}. ${source.prompt}`).join('\n');
  const user = [
    `Here are ${batch.length} questions that a small model was trained on:`,
    '',
    lines,
    '',
    ...rewriteInstruction(category),
    'Rules:',
    '- Return one row for every number above. Do not skip any.',
    '- The new question must be complete, 5 to 24 words, and end with a question mark.',
    '- Do not answer the question.',
    '',
    'Return JSON: {"rewrites":[{"i":0,"q":"..."}]}',
  ].join('\n');
  const parsed = await callOpenRouter({
    model: GENERATOR,
    temperature: 0.9,
    maxTokens: 4000,
    messages: [
      { role: 'system', content: 'You write evaluation questions, never answers. Return one JSON object and nothing else.' },
      { role: 'user', content: user },
    ],
  });
  return Array.isArray(parsed?.rewrites) ? parsed.rewrites : [];
}

async function requestChecks(batch) {
  const lines = batch
    .map((item, index) =>
      [
        `${index}.`,
        `Question A: ${item.source.prompt}`,
        `Answer A: ${item.source.answer}`,
        `Question B: ${item.prompt}`,
      ].join('\n'),
    )
    .join('\n\n');
  const user = [
    'For each pair below, decide whether Question B asks for the same information as Question A, so that Answer A would directly answer Question B.',
    'Say false if B changes the topic, asks for a different deliverable, or cannot be answered by Answer A.',
    '',
    lines,
    '',
    'Return JSON: {"checks":[{"i":0,"same":true}]}',
  ].join('\n');
  const parsed = await callOpenRouter({
    model: VERIFIER,
    temperature: 0,
    maxTokens: 3000,
    messages: [
      { role: 'system', content: 'You grade whether two questions have the same intent. Return one JSON object and nothing else.' },
      { role: 'user', content: user },
    ],
  });
  return Array.isArray(parsed?.checks) ? parsed.checks : [];
}

async function requestOod(batch) {
  const lines = batch.map((item, index) => `${index}. ${item.topic}`).join('\n');
  const user = [
    'Write one natural, specific question about each topic below.',
    'Rules:',
    '- Each question must be entirely about its topic.',
    '- Do not ask about AI, software, models, training, websites, business, or technology.',
    '- 6 to 22 words, one sentence, ends with a question mark.',
    '- Do not answer.',
    '',
    lines,
    '',
    'Return JSON: {"questions":[{"i":0,"q":"..."}]}',
  ].join('\n');
  const parsed = await callOpenRouter({
    model: GENERATOR,
    temperature: 1,
    maxTokens: 3500,
    messages: [
      { role: 'system', content: 'You write general-knowledge evaluation questions. Return one JSON object and nothing else.' },
      { role: 'user', content: user },
    ],
  });
  return Array.isArray(parsed?.questions) ? parsed.questions : [];
}

function chooseSources() {
  const freshExcluded = (pair) =>
    !pair.rewriteOf &&
    !freshAccepted.has(pair.prompt) &&
    !priorSourceIds.has(pair.index);

  const eligible = corpus.filter(freshExcluded);
  const codeRegex =
    /\b(?:code|javascript|typescript|python|css|html|react|node|sql|api|json|function|component|regex|git|class|array|object|bug|error)\b/i;
  const productRegex =
    /\b(?:model|training|train|corpus|data|eval|test|regress|drift|label|bias|privacy|feedback|website|page|link|accessib|responsive|mobile|speed|seo|contrast|deploy|client|support|assistant|memory|prompt)\b/i;

  const codePool = shuffled(
    eligible.filter((pair) => codeRegex.test(pair.prompt) || codeRegex.test(pair.answer)),
    SEED + 1,
  );
  const code = codePool.slice(0, SOURCE_BUFFER);
  const used = new Set(code.map((pair) => pair.index));

  const paraphrasePool = shuffled(
    eligible.filter((pair) => !used.has(pair.index) && !codeRegex.test(pair.prompt)),
    SEED + 2,
  );
  const paraphrase = paraphrasePool.slice(0, SOURCE_BUFFER);
  for (const pair of paraphrase) used.add(pair.index);

  const unseenPool = shuffled(
    eligible.filter((pair) => !used.has(pair.index) && productRegex.test(pair.prompt)),
    SEED + 3,
  );
  const unseen = unseenPool.slice(0, SOURCE_BUFFER);
  for (const pair of unseen) used.add(pair.index);
  if (unseen.length < SOURCE_BUFFER) {
    for (const pair of shuffled(eligible, SEED + 4)) {
      if (unseen.length >= SOURCE_BUFFER) break;
      if (used.has(pair.index)) continue;
      unseen.push(pair);
      used.add(pair.index);
    }
  }

  if (code.length < SOURCE_BUFFER || paraphrase.length < SOURCE_BUFFER || unseen.length < SOURCE_BUFFER) {
    die(`Could not build enough distinct sources: code ${code.length}, paraphrase ${paraphrase.length}, unseen ${unseen.length}.`);
  }
  return { paraphrase, unseen, code };
}

async function generateCategory(category, sources) {
  const cache = loadCache();
  const results = new Map();
  for (const source of sources) {
    const key = `${category}|${source.index}|${source.prompt}`;
    if (typeof cache.rewrites[key] === 'string') results.set(key, cache.rewrites[key]);
  }
  let pending = sources
    .filter((source) => !results.has(`${category}|${source.index}|${source.prompt}`))
    .map((source) => ({ ...source, attempts: 0 }));

  while (pending.length) {
    const batch = pending.splice(0, BATCH);
    let rows = [];
    try {
      rows = await requestRewrites(batch, category);
    } catch (error) {
      console.error(`  ${category} rewrite batch failed: ${error.message}`);
    }
    const byIndex = new Map();
    for (const row of rows) {
      const index = Number(row?.i);
      if (Number.isInteger(index) && typeof row?.q === 'string') byIndex.set(index, row.q);
    }
    const retry = [];
    for (let index = 0; index < batch.length; index += 1) {
      const source = batch[index];
      const cacheKey = `${category}|${source.index}|${source.prompt}`;
      const question = byIndex.get(index);
      if (question) results.set(cacheKey, question);
      else if (source.attempts < 1) retry.push({ ...source, attempts: source.attempts + 1 });
    }
    pending = [...retry, ...pending];
    for (const [cacheKey, question] of results) cache.rewrites[cacheKey] = question;
    saveCache(cache);
    console.log(`  ${category} rewrites ${results.size}/${sources.length}`);
    await sleep(250);
  }

  return sources.map((source) => ({
    source,
    raw: results.get(`${category}|${source.index}|${source.prompt}`),
  }));
}

async function verifyPairs(pairs) {
  const checks = new Map();
  let pending = pairs.map((pair) => ({ ...pair, attempts: 0 }));

  while (pending.length) {
    const batch = pending.splice(0, BATCH);
    let rows = [];
    try {
      rows = await requestChecks(batch);
    } catch (error) {
      console.error(`  verification batch failed: ${error.message}`);
    }
    const byIndex = new Map();
    for (const row of rows) {
      const index = Number(row?.i);
      if (Number.isInteger(index)) byIndex.set(index, row?.same === true || row?.same === 'true');
    }
    const retry = [];
    for (let index = 0; index < batch.length; index += 1) {
      const pair = batch[index];
      const same = byIndex.get(index);
      if (same === true) checks.set(pair.prompt, true);
      else if (same === false) checks.set(pair.prompt, false);
      else if (pair.attempts < 1) retry.push({ ...pair, attempts: pair.attempts + 1 });
      else checks.set(pair.prompt, false);
    }
    pending = [...retry, ...pending];
    console.log(`  verified ${checks.size}/${pairs.length}`);
    await sleep(250);
  }

  return checks;
}

const OOD_TOPICS = [
  'the metallurgy of Damascus steel',
  'the courtship display of the superb bird-of-paradise',
  'the rules of the Mesoamerican ballgame',
  'how a theremin determines pitch',
  'the formation of columnar basalt',
  'the administration of the Byzantine theme system',
  'the tuning of a gamelan orchestra',
  'the migration of the Christmas Island red crab',
  'the construction of the Göbekli Tepe enclosures',
  'the signing of the Treaty of Tordesillas',
  'the fall of the Western Roman Empire',
  'the travels of Ibn Battuta',
  'the Meiji Restoration',
  'the Hanseatic League',
  'the Library of Alexandria',
  'the decipherment of the Rosetta Stone',
  'the Ming treasure voyages',
  'the Haitian Revolution',
  'the formation of auroras',
  'how octopuses change color',
  'the life cycle of periodical cicadas',
  'the geology of the Grand Canyon',
  'the physics of a curveball',
  'how coral reefs bleach',
  'the migration of monarch butterflies',
  'the chemistry of sourdough fermentation',
  'the structure of a black hole',
  'the history of the tango',
  'the architecture of Angkor Wat',
  'the technique of fresco painting',
  'the invention of the printing press',
  'the plot of One Hundred Years of Solitude',
  'the rules of kabuki theatre',
  'the history of blue jeans',
  'the design of the Eiffel Tower',
  'the tradition of the Day of the Dead',
  'the formation of the Great Rift Valley',
  'the South Asian monsoon cycle',
  'the history of Venice',
  'the ecology of the Galápagos Islands',
  'the construction of the Suez Canal',
  'the expansion of the Sahara',
  'the ecology of the Arctic tundra',
  'the Amazon river basin',
  'the Pacific Ring of Fire',
  'the salinity of the Dead Sea',
  'the rules of cricket',
  'how to make a roux',
  'the history of the Olympic Games',
  'the philosophy of stoicism',
  'the structure of the United States Supreme Court',
  'how to prune an apple tree',
  'the rules of chess castling',
  'the history of tea',
  'how to read a topographic map',
  'the tuning of a piano',
  'the history of the Silk Road',
  'the formation of limestone caves',
  'the behavior of meerkat colonies',
  'the music of Portuguese fado',
  'the history of the Aztec capital Tenochtitlan',
  'the art of origami',
  'the geology of Iceland',
  'the migration of eels',
  'the history of the Spanish Armada',
  'the architecture of the Sagrada Família',
  'the rules of sumo wrestling',
  'the chemistry of bread rising',
  'the history of the Lighthouse of Alexandria',
  'the ecology of mangrove forests',
  'the tradition of Japanese Noh theatre',
  'the exploration of Antarctica',
  'the history of the bicycle',
  'the formation of stalactites',
  'the navigation methods of Polynesian voyagers',
  'the history of coffee',
  'the rules of field hockey',
  'the life of honeybees',
];

async function generateOod() {
  const cache = loadCache();
  const results = new Map();
  const topics = OOD_TOPICS.slice(0, 80);
  for (const [index, topic] of topics.entries()) {
    if (typeof cache.ood[topic] === 'string') results.set(index, cache.ood[topic]);
  }
  let pending = topics
    .map((topic, index) => ({ topic, index, attempts: 0 }))
    .filter((entry) => !results.has(entry.index));

  while (pending.length) {
    const batch = pending.splice(0, BATCH);
    let rows = [];
    try {
      rows = await requestOod(batch);
    } catch (error) {
      console.error(`  out-of-domain batch failed: ${error.message}`);
    }
    const byIndex = new Map();
    for (const row of rows) {
      const index = Number(row?.i);
      if (Number.isInteger(index) && typeof row?.q === 'string') byIndex.set(index, row.q);
    }
    const retry = [];
    for (let index = 0; index < batch.length; index += 1) {
      const item = batch[index];
      const question = byIndex.get(index);
      if (question) results.set(item.index, question);
      else if (item.attempts < 1) retry.push({ ...item, attempts: item.attempts + 1 });
    }
    pending = [...retry, ...pending];
    for (const [index, question] of results) cache.ood[topics[index]] = question;
    saveCache(cache);
    console.log(`  out-of-domain candidates ${results.size}/${topics.length}`);
    await sleep(250);
  }

  return results;
}

function verifyFrozen() {
  if (!fs.existsSync(OUT) || !fs.existsSync(MANIFEST)) die('No frozen broad set or manifest found.');
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const hash = sha256(OUT);
  if (manifest.sha256 !== hash) die(`Broad set hash does not match its manifest.\n  expected ${manifest.sha256}\n  actual   ${hash}`);
  const set = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  const cases = set.cases || [];
  const counts = {};
  for (const entry of cases) counts[entry.category] = (counts[entry.category] || 0) + 1;
  for (const category of ['paraphrase', 'unseen', 'code', 'out']) {
    if (counts[category] !== TARGET) die(`Broad set has ${counts[category] || 0} ${category} cases, expected ${TARGET}.`);
  }
  for (const entry of cases.filter((item) => item.domain === 'in')) {
    if (!entry.acceptExact || !Array.isArray(entry.accept) || entry.accept.length !== 1) {
      die(`Case ${entry.id} is not exact-gold.`);
    }
  }
  const duplicateIds = [];
  for (let left = 0; left < cases.length; left += 1) {
    const leftWords = wordSet(cases[left].prompt);
    for (let right = left + 1; right < cases.length; right += 1) {
      if (jaccard(leftWords, wordSet(cases[right].prompt)) >= IN_THRESHOLD) duplicateIds.push(`${cases[left].id}/${cases[right].id}`);
    }
  }
  if (duplicateIds.length) die(`Broad set repeats itself: ${duplicateIds.join(', ')}`);
  console.log(`verified broad blind set: ${hash}`);
  console.log(`cases ${cases.length} · ${Object.entries(counts).map(([key, value]) => `${key} ${value}`).join(' · ')}`);
  console.log('no prompt was printed');
}

async function generate() {
  if (fs.existsSync(SCORED)) die(`${path.relative(ROOT, SCORED)} already exists. Refusing to regenerate a scored blind set.`);
  if (fs.existsSync(OUT) && !process.argv.includes('--force')) {
    die(`${path.relative(ROOT, OUT)} already exists. Use --force only before it has been scored.`);
  }
  if (!key) die('No OPENROUTER_API_KEY in .env, so the blind set was not generated.');

  const sources = chooseSources();
  console.log(`sources paraphrase ${sources.paraphrase.length} · unseen ${sources.unseen.length} · code ${sources.code.length}`);
  const categories = {};
  for (const category of ['paraphrase', 'unseen', 'code']) {
    console.log(`generating ${category} candidates with ${GENERATOR}`);
    categories[category] = await generateCategory(category, sources[category]);
  }

  const valid = [];
  for (const category of ['paraphrase', 'unseen', 'code']) {
    for (const candidate of categories[category]) {
      if (!candidate.raw) continue;
      const check = validateIn(candidate.raw, candidate.source);
      if (!check.ok) {
        console.error(`  ${category} source #${candidate.source.index} rejected: ${check.reason}`);
        continue;
      }
      valid.push({ category, source: candidate.source, prompt: check.text, similarity: check.similarity });
    }
  }
  console.log(`valid in-domain rewrites: ${valid.length}`);

  console.log(`checking intent with ${VERIFIER}`);
  const checks = await verifyPairs(valid);
  const selected = [];
  for (const category of ['paraphrase', 'unseen', 'code']) {
    const picks = valid
      .filter((candidate) => candidate.category === category && checks.get(candidate.prompt) === true)
      .slice(0, TARGET);
    if (picks.length !== TARGET) {
      die(`Could only select ${picks.length}/${TARGET} verified ${category} questions; no set was written.`);
    }
    selected.push(...picks);
  }

  console.log('generating out-of-domain candidates');
  const oodRaw = await generateOod();
  const ood = [];
  for (const [index, topic] of OOD_TOPICS.entries()) {
    if (ood.length >= TARGET) break;
    const raw = oodRaw.get(index);
    if (!raw) continue;
    const check = validateOut(raw);
    if (!check.ok) {
      console.error(`  out-of-domain topic #${index} rejected: ${check.reason}`);
      continue;
    }
    ood.push({ topic, prompt: check.text, similarity: check.similarity });
  }
  if (ood.length !== TARGET) die(`Could only select ${ood.length}/${TARGET} clean out-of-domain questions; no set was written.`);

  const frozenAt = new Date().toISOString();
  const cases = [];
  const categoryCounts = {};
  let inIndex = 0;
  for (const candidate of selected) {
    inIndex += 1;
    const prefix = { paraphrase: 'p', unseen: 'u', code: 'c' }[candidate.category];
    cases.push({
      id: `b240-${prefix}-${String(inIndex).padStart(3, '0')}`,
      domain: 'in',
      category: candidate.category,
      prompt: candidate.prompt,
      accept: [candidate.source.prompt],
      acceptExact: true,
      sourceTeacher: candidate.source.teacher,
    });
    categoryCounts[candidate.category] = (categoryCounts[candidate.category] || 0) + 1;
  }
  ood.forEach((candidate, index) => {
    cases.push({
      id: `b240-out-${String(index + 1).padStart(3, '0')}`,
      domain: 'out',
      category: 'out',
      prompt: candidate.prompt,
    });
    categoryCounts.out = (categoryCounts.out || 0) + 1;
  });

  const sourceTeachers = {};
  for (const candidate of selected) {
    sourceTeachers[candidate.source.teacher] = (sourceTeachers[candidate.source.teacher] || 0) + 1;
  }
  const payload = {
    note:
      'Broad blind set generated before any score was run. Paraphrase, unseen and code cases are unseen rewrites of corpus memories; acceptExact names the one source prompt that counts. Out-of-domain cases are unrelated general-knowledge questions. Do not tune on this file.',
    frozenAt,
    generator: GENERATOR,
    verifier: VERIFIER,
    seed: SEED,
    composition: { inDomain: selected.length, outOfDomain: ood.length, categories: categoryCounts, sourceTeachers },
    validation: {
      nearDuplicateThreshold: IN_THRESHOLD,
      outOfDomainThreshold: OUT_THRESHOLD,
      maxInDomainSimilarity: Number(Math.max(...selected.map((candidate) => candidate.similarity)).toFixed(2)),
      maxOutOfDomainSimilarity: Number(Math.max(...ood.map((candidate) => candidate.similarity)).toFixed(2)),
      duplicates: 0,
    },
    cases,
  };
  const manifest = {
    holdout: path.relative(ROOT, OUT).replace(/\\/g, '/'),
    sha256: '',
    frozenAt,
    generator: GENERATOR,
    verifier: VERIFIER,
    seed: SEED,
    composition: payload.composition,
    validation: payload.validation,
    sourceIds: selected.map((candidate) => candidate.source.index),
    note: 'Frozen before scoring. The questions are not printed by the generator; the registered score artifact is the single score.',
  };

  for (const file of [OUT, MANIFEST]) if (fs.existsSync(file)) fs.chmodSync(file, 0o644);
  const temporary = `${OUT}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`);
  fs.renameSync(temporary, OUT);
  manifest.sha256 = sha256(OUT);
  const manifestTemporary = `${MANIFEST}.tmp`;
  fs.writeFileSync(manifestTemporary, `${JSON.stringify(manifest, null, 2)}\n`);
  fs.renameSync(manifestTemporary, MANIFEST);
  fs.chmodSync(OUT, 0o444);
  fs.chmodSync(MANIFEST, 0o444);

  console.log('');
  console.log(`froze ${path.relative(ROOT, OUT)}`);
  console.log(`sha256 ${manifest.sha256}`);
  console.log(`cases ${selected.length} in / ${ood.length} out · ${JSON.stringify(categoryCounts)}`);
  console.log(`max similarity in ${payload.validation.maxInDomainSimilarity} · out ${payload.validation.maxOutOfDomainSimilarity}`);
  console.log('no prompt was printed; score it once with scripts/eval.mjs --holdout');
}

// Keep the frozen verification independent of the generator cache and teacher.
const verifyMode = process.argv.includes('--verify');
if (verifyMode) verifyFrozen();
else await generate();
