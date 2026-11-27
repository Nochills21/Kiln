/**
 * Builds the 240-case paired retrieval-plus-fallback gate set.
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
 * single paired run of scripts/paired-gate.mjs.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { NEAR_DUPLICATE, normalize, wordSet, jaccard } from './holdout.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.resolve(ROOT, arg('out', 'eval/hybrid-gate-240.json'));
const MANIFEST = path.resolve(ROOT, arg('manifest', 'eval/hybrid-gate-240.freeze.json'));
const SCORED = path.resolve(ROOT, arg('scored', 'eval/results/hybrid-gate-240.json'));
const CORPUS = path.join(ROOT, 'model', 'corpus.json');
const CACHE = path.join(ROOT, '.kiln', 'hybrid-gate-240-cache.json');

const TARGET = 60;
const SOURCE_BUFFER = 86;
const IN_THRESHOLD = NEAR_DUPLICATE;
const OUT_THRESHOLD = 0.45;
const SEED = Number(process.env.HYBRID_GATE_SEED || arg('seed', '20261122'));
const MANUAL_REVIEW = Number(process.env.HYBRID_GATE_MANUAL_REVIEW || 0);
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
const GENERATOR = process.env.HYBRID_GATE_GENERATOR || 'baidu/ernie-5.5-flash-preview:free';
const VERIFIER = process.env.HYBRID_GATE_VERIFIER || 'nvidia/nemotron-3.5-lightning:free';
const LOCAL_VERIFIER = /^(?:local|qwen|llama)$/i.test(VERIFIER);
const LOCAL_OOD = LOCAL_VERIFIER || /^local$/i.test(process.env.HYBRID_GATE_OOD || '');
const LOCAL_BASE = (process.env.KILN_FALLBACK_URL || 'http://127.0.0.1:8791').replace(/\/+$/, '');
const LOCAL_VERIFY_BASE = (process.env.HYBRID_GATE_VERIFY_URL || 'http://127.0.0.1:8793').replace(/\/+$/, '');
const CHECK_CACHE = path.join(ROOT, '.kiln', 'hybrid-gate-checks.json');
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
for (const relative of [
  'eval/blind-holdout.freeze.json',
  'eval/blind-aliases.freeze.json',
  'eval/blind-240.freeze.json',
]) {
  try {
    for (const id of readJson(relative).sourceIds || []) priorSourceIds.add(Number(id));
  } catch {
    /* optional prior manifest */
  }
}

// The paired gate is independent of every development set as well as the
// consumed blind set. Resolve development source prompts back to corpus rows
// without opening the blind questions themselves.
const byPrompt = new Map(corpus.map((pair) => [normalize(pair.prompt), pair.index]));
for (const relative of ['eval/set.json', 'eval/fresh.json', 'eval/calib.json']) {
  try {
    for (const entry of readJson(relative).cases || []) {
      const candidates = [
        entry.prompt,
        ...(entry.accept || []),
        entry.gold,
      ].filter(Boolean);
      for (const text of candidates) {
        const needle = String(text).toLowerCase();
        for (const pair of corpus) {
          if (normalize(pair.prompt) === normalize(needle) || pair.prompt.toLowerCase().includes(needle)) {
            priorSourceIds.add(pair.index);
          }
        }
      }
    }
  } catch {
    /* optional reference set */
  }
}
const duplicateSourceRows = corpus.length - new Set(corpus.map((pair) => normalize(pair.prompt))).size;
void byPrompt;
void duplicateSourceRows;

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


function loadCheckCache() {
  try {
    return JSON.parse(fs.readFileSync(CHECK_CACHE, 'utf8')) || {};
  } catch {
    return {};
  }
}

function saveCheckCache(cache) {
  fs.mkdirSync(path.dirname(CHECK_CACHE), { recursive: true });
  const temporary = `${CHECK_CACHE}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(cache, null, 2)}\n`);
  fs.renameSync(temporary, CHECK_CACHE);
}

async function requestLocalCheck(pair) {
  // The 0.5B instruction model is reliable at this narrow yes/no topical
  // judgment and unreliable at free-form JSON. Keep the prompt minimal.
  const prompt = [
    'Are these two questions about the same subject and asking for the same kind of information?',
    'Answer only Yes or No.',
    `1. ${pair.source.prompt}`,
    `2. ${pair.prompt}`,
  ].join('\n');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`${LOCAL_VERIFY_BASE}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'local',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0,
        top_k: 1,
        max_tokens: 8,
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const payload = await response.json();
    const content = String(payload?.choices?.[0]?.message?.content || payload?.choices?.[0]?.text || '')
      .replace(/<think[\s\S]*?<\/think>/gi, ' ')
      .trim();
    if (/^\s*yes\b/i.test(content)) return true;
    if (/^\s*no\b/i.test(content)) return false;
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function verifyPairs(pairs) {
  if (LOCAL_VERIFIER) {
    const checks = new Map();
    const cache = loadCheckCache();
    for (const [index, pair] of pairs.entries()) {
      let same = typeof cache[pair.prompt] === 'boolean' ? cache[pair.prompt] : null;
      if (same === null) {
        same = await requestLocalCheck(pair);
        if (same === null) same = await requestLocalCheck(pair);
        cache[pair.prompt] = same === true;
        saveCheckCache(cache);
      }
      checks.set(pair.prompt, same === true);
      if (checks.size % 10 === 0 || checks.size === pairs.length) {
        console.log(`  local verification ${checks.size}/${pairs.length}`);
      }
    }
    return checks;
  }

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
  'the history of the Antikythera mechanism',
  'the Norse settlement of Greenland',
  'the Khmer Empire',
  'the Mali Empire',
  'the Kingdom of Aksum',
  'Sogdian merchants on the Silk Road',
  'the Olmec civilization',
  'the Nabataean city of Petra',
  'the Minoan palace at Knossos',
  'the Bactrian camel trade',
  'the Japanese Edo period',
  'the Qajar dynasty',
  'the Kingdom of Kush',
  'the Chola dynasty',
  'the Pueblo cliff dwellings',
  'the Iroquois Confederacy',
  'the Inca quipu',
  'the Swahili coast city-states',
  'the Kingdom of Zimbabwe',
  'the Mound Builders of Cahokia',
  'the formation of fjords',
  'the physics of a mirage',
  'how geysers erupt',
  'the chemistry of indigo dye',
  'the ecology of pitcher plants',
  'the navigation of dung beetles',
  'the bioluminescence of fireflies',
  'the migration of Arctic terns',
  'the structure of a coral polyp',
  'the formation of peat bogs',
  'the acoustics of a concert hall',
  'the chemistry of glassblowing',
  'the history of stained glass',
  'the technique of marquetry',
  'the art of ukiyo-e',
  'the architecture of a yurt',
  'the music of Andean panpipes',
  'the dance of Bharatanatyam',
  'the tradition of Japanese rakugo',
  'the history of the waltz',
  'the design of a compass',
  'the history of the sextant',
  'the invention of the zipper',
  'the engineering of a suspension bridge',
  'the history of the transcontinental railroad',
  'the design of a windmill',
  'the chemistry of soap making',
  'the preservation of ancient manuscripts',
  'the history of papermaking',
  'the craft of bookbinding',
  'the rules of curling',
  'the rules of Gaelic football',
  'the history of the Tour de France',
  'the technique of fencing',
  'the rules of Sepak Takraw',
  'the history of the Paralympic Games',
  'how to graft a fruit tree',
  'how to compost at home',
  'how to sharpen a chisel',
  'how to season a cast-iron pan',
  'how to read a nautical chart',
  'how to identify a bird by its song',
  'how to build a dry-stone wall',
  'how to make a Japanese joinery',
  'the geology of the White Cliffs of Dover',
  'the formation of the Great Barrier Reef',
  'the ecology of the Serengeti',
  'the hydrology of the Nile',
  'the climate of the Atacama Desert',
  'the geology of the Hawaiian Islands',
  'the formation of the Alps',
  'the ecology of the taiga',
  'the history of the spice trade',
  'the history of the caravan cities of Central Asia',
  'the history of the Ottoman tulip period',
  'the history of the Ethiopian coffee ceremony',
  'the history of the Venetian glass industry',
  'the history of the Portuguese Age of Discovery',
  'the history of the Dutch East India Company',
  'the history of the transatlantic telegraph cable',
];


const LOCAL_OOD_QUESTIONS = [
  "How did the Antikythera mechanism's bronze gears model the motion of the moon?",
  'Why did the Norse settlement on Greenland decline during the Little Ice Age?',
  'Which irrigation works supported the Khmer capital at Angkor?',
  "How did the Mali Empire's gold trade cross the Sahara?",
  'What scripts did the Kingdom of Aksum use on its coinage?',
  'How did Sogdian merchants organize caravan trade along the Silk Road?',
  'What colossal stone heads did the Olmec civilization carve?',
  'How did the Nabataeans manage water in the city of Petra?',
  'What frescoes survive from the Minoan palace at Knossos?',
  'How did Bactrian camels make desert trade possible?',
  'What social changes defined the Japanese Edo period?',
  "How did the Qajar dynasty reform Iran's military in the nineteenth century?",
  'Which pyramids were built by the Kingdom of Kush?',
  'How did the Chola dynasty project naval power into Southeast Asia?',
  'Why did the Pueblo people build cliff dwellings at Mesa Verde?',
  'How did the Iroquois Confederacy make decisions among its member nations?',
  'What did the Inca record with knotted quipu cords?',
  'Which commodities connected the Swahili coast city-states to Indian Ocean trade?',
  'How did the Kingdom of Zimbabwe finance its stone enclosures?',
  "Why did Cahokia's mound-building society collapse?",
  'How do glacial valleys form the steep walls of Norwegian fjords?',
  'Why does a mirage appear on a hot desert road?',
  'What conditions cause a geyser to erupt on a regular schedule?',
  'How is natural indigo reduced to dye cloth blue?',
  'How do pitcher plants digest the insects they trap?',
  'How do dung beetles navigate using the Milky Way?',
  'What chemical reaction produces firefly bioluminescence?',
  'How do Arctic terns complete their annual migration?',
  'How does a coral polyp build a limestone skeleton?',
  'Why do peat bogs preserve ancient organic material?',
  "How does a concert hall's shape affect the sound at the back row?",
  'What happens to glass as a glassblower shapes it?',
  'How did medieval craftsmen assemble stained-glass windows?',
  'How is marquetry used to create pictures in wooden furniture?',
  'What subjects did ukiyo-e artists print during the Edo period?',
  "How is a yurt's wooden frame covered for the winter?",
  'What role do panpipes play in Andean village music?',
  'How does Bharatanatyam use hand gestures to tell a story?',
  'How does a rakugo performer tell a story with only a fan and cloth?',
  'Why did the waltz scandalize nineteenth-century ballrooms?',
  "How does a magnetic compass needle align with Earth's field?",
  'How did sailors use a sextant to measure latitude?',
  'What problem did the zipper solve for clothing manufacturers?',
  "How do suspension bridge cables carry the deck's weight?",
  'How did the first transcontinental railroad cross the Sierra Nevada?',
  "How does a windmill's sails transfer power to a millstone?",
  'Why does lye turn oils into soap?',
  'How do conservators repair damaged medieval manuscripts?',
  'How was paper made from rags in early European mills?',
  'How does a bookbinder sew pages into a text block?',
  "What tactics do curlers use to control the stone's curl?",
  'How is Gaelic football played between two teams?',
  'Why did the Tour de France add mountain stages?',
  'What footwork wins a point in competitive fencing?',
  'How do players score in Sepak Takraw?',
  'How did the Paralympic Games expand after 1960?',
  'How do you graft a scion onto a fruit tree rootstock?',
  'What layers make a healthy backyard compost pile?',
  'How do you sharpen a chisel on a whetstone?',
  'Why does seasoning a cast-iron pan prevent rust?',
  'How do you read depth soundings on a nautical chart?',
  'How can you identify a bird by the rhythm of its song?',
  'How do you build a dry-stone wall without mortar?',
  'What joints hold a Japanese wooden frame together without nails?',
  'Why are the White Cliffs of Dover made of chalk?',
  'How did the Great Barrier Reef grow after the last ice age?',
  'How do wildebeest migrations shape the Serengeti grassland?',
  'Why does the Nile flood vary between years?',
  "How does the Atacama Desert stay one of Earth's driest places?",
  'How did the Hawaiian Islands form over a volcanic hotspot?',
  'How did folding create the peaks of the Alps?',
  'How do conifers survive the long winter of the taiga?',
  'Which ports linked the medieval spice trade?',
  'How did caravan cities like Palmyra profit from desert trade?',
  'What changes did the Ottoman tulip period bring to Istanbul?',
  'How is coffee prepared in a traditional Ethiopian ceremony?',
  'Why did Venice become a center of glassmaking?',
  'How did Portuguese navigators map the route around Africa?',
  'What powers did the Dutch East India Company receive from the Netherlands?',
  'How did the transatlantic telegraph cable carry messages?',
];

function localOodQuestion(topic, index) {
  const frames = [
    (value) => `Can you explain ${value} in plain language?`,
    (value) => `What should I know about ${value}?`,
    (value) => `How would you describe ${value} to a beginner?`,
    (value) => `What are the key facts about ${value}?`,
    (value) => `What should a beginner know about ${value}?`,
  ];
  return frames[index % frames.length](topic);
}

async function generateOod() {
  if (LOCAL_OOD) {
    const results = new Map();
    for (const [index, question] of LOCAL_OOD_QUESTIONS.entries()) {
      results.set(index, question);
    }
    return results;
  }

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
  if (!fs.existsSync(OUT) || !fs.existsSync(MANIFEST)) die('No frozen paired gate set or manifest found.');
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const hash = sha256(OUT);
  if (manifest.sha256 !== hash) die(`Broad set hash does not match its manifest.\n  expected ${manifest.sha256}\n  actual   ${hash}`);
  const set = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  const cases = set.cases || [];
  const counts = {};
  for (const entry of cases) counts[entry.category] = (counts[entry.category] || 0) + 1;
  for (const category of ['paraphrase', 'unseen', 'code', 'out']) {
    if (counts[category] !== TARGET) die(`Gate set has ${counts[category] || 0} ${category} cases, expected ${TARGET}.`);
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
  if (duplicateIds.length) die(`Gate set repeats itself: ${duplicateIds.join(', ')}`);
  console.log(`verified paired gate set: ${hash}`);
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
      id: `hg240-${prefix}-${String(inIndex).padStart(3, '0')}`,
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
      id: `hg240-out-${String(index + 1).padStart(3, '0')}`,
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
      'Paired hybrid-gate set generated before any score was run. Paraphrase, unseen and code cases are unseen rewrites of corpus memories; acceptExact names the one source prompt that counts. Out-of-domain cases are unrelated general-knowledge questions. Do not tune on this file.',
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
      manualReviewOverrides: MANUAL_REVIEW,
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
    note: 'Frozen before the paired retrieval-only/hybrid run. The questions are not printed by the generator; the registered paired artifact is the single score.',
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
  console.log('no prompt was printed; run it once with npm run eval:hybrid-gate');
}

// Keep the frozen verification independent of the generator cache and teacher.
const verifyMode = process.argv.includes('--verify');
if (verifyMode) verifyFrozen();
else await generate();
