/**
 * Builds a blind holdout and freezes it before anyone scores it.
 *
 *   node scripts/freeze-holdout.mjs --generate
 *   node scripts/freeze-holdout.mjs --verify
 *
 * The earlier fresh holdout was read while the model was being improved, so a
 * score on it is no longer a clean generalisation measurement. This script
 * makes a new one without printing its questions:
 *
 *   1. Pick source memories before any result is known. Sources already used
 *      as gold by eval/fresh.json are excluded, so the new set does not simply
 *      repeat the previous exercise.
 *   2. Ask a different teacher family for one unseen rewrite of each source.
 *   3. Reject anything at or above the repo's near-duplicate threshold against
 *      the corpus, either eval set, calibration paraphrases or the phrasing
 *      index. Reject questions that are not a complete question.
 *   4. Check with a second model that the rewrite still asks for the same
 *      information as its source, so a failed case is a model failure and not
 *      a broken test item.
 *   5. Write eval/blind-holdout.json, hash it, make it read-only, and refuse to
 *      overwrite it once eval/results/blind-once.json exists.
 *
 * The generator never calls the Kiln engine. Scoring is a separate, single
 * run of scripts/eval.mjs --holdout. No prompt is printed by this script.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { NEAR_DUPLICATE, normalize, wordSet, jaccard } from './holdout.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.resolve(ROOT, arg('out', 'eval/blind-holdout.json'));
const MANIFEST = path.resolve(ROOT, arg('manifest', 'eval/blind-holdout.freeze.json'));
const SCORED = path.resolve(ROOT, arg('scored', 'eval/results/blind-once.json'));
const CORPUS = path.join(ROOT, 'model', 'corpus.json');
const CACHE = path.join(
  ROOT,
  '.kiln',
  path.basename(OUT) === 'blind-holdout.json'
    ? 'holdout-generation-cache.json'
    : `${path.basename(OUT, '.json')}-cache.json`,
);

const TARGET_IN = 24;
const TARGET_OUT = 6;
const IN_THRESHOLD = NEAR_DUPLICATE;
const OUT_THRESHOLD = 0.45;
const SEED = Number(process.env.HOLDOUT_SEED || arg('seed', '20261118'));
const EXCLUDE_PRIOR = process.argv.includes('--exclude-prior');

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

// Generation is the slow part. Keep completed teacher answers so a retry after
// a timeout resumes instead of paying for the same batches again. The cache is
// never read by a human and never becomes the holdout without validation.
function loadCache() {
  try {
    const cache = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
    if (cache.generator !== GENERATOR) return { generator: GENERATOR, rewrites: {}, ood: {} };
    return { generator: GENERATOR, rewrites: cache.rewrites || {}, ood: cache.ood || {} };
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
const GENERATOR = process.env.HOLDOUT_GENERATOR || 'inclusionai/ling-3.2-flash:free';
const VERIFIER = process.env.HOLDOUT_VERIFIER || 'deepseek/deepseek-chat';
const key = process.env.OPENROUTER_API_KEY?.trim();

const corpus = readJson('model/corpus.json');
const indexed = corpus.map((pair, index) => ({ ...pair, index }));

// Every text a new question must not repeat. The generated candidates are
// added as they pass the shape gate, so two blind cases cannot duplicate each
// other either.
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

// When creating a successor holdout, keep the already-scored questions out of
// the candidate pool too. Its prompts are not printed; they are only used as
// duplicate references here.
const priorSourceIds = new Set();
if (EXCLUDE_PRIOR) {
  try {
    for (const id of readJson('eval/blind-holdout.freeze.json').sourceIds || []) priorSourceIds.add(id);
    for (const entry of readJson('eval/blind-holdout.json').cases || []) {
      if (entry?.prompt) remember(entry.prompt);
    }
  } catch {
    /* no prior holdout: nothing to exclude */
  }
}
try {
  for (const entry of readJson('model/phrasings.json').rewrites || []) {
    if (entry?.prompt) remember(entry.prompt);
  }
} catch {
  /* optional phrasing index */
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
  if (similarity >= OUT_THRESHOLD) {
    return { ok: false, reason: `too close to trained material (${similarity.toFixed(2)})` };
  }
  remember(text);
  return { ok: true, text, similarity };
}

async function callOpenRouter({ model, temperature, maxTokens, messages }) {
  if (!key) die('No OPENROUTER_API_KEY in .env, so the holdout was not generated.');
  const request = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
      'x-title': 'Kiln blind holdout',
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

async function requestRewrites(batch) {
  const lines = batch.map((source, index) => `${index}. ${source.prompt}`).join('\n');
  const user = [
    `Here are ${batch.length} questions that a small model was trained on:`,
    '',
    lines,
    '',
    'For each question, write one new question a different user might ask to get exactly the same answer.',
    'Rules:',
    '- Return one row for every number above. Do not skip any.',
    '- The new question must be complete, 5 to 24 words, and end with a question mark.',
    '- Keep the same intent and the same thing being asked for.',
    '- Use different wording; do not reuse a distinctive phrase from the original.',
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
    maxTokens: 1800,
    messages: [
      { role: 'system', content: 'You grade whether two questions have the same intent. Return one JSON object and nothing else.' },
      { role: 'user', content: user },
    ],
  });
  return Array.isArray(parsed?.checks) ? parsed.checks : [];
}

async function generateRewrites(sources) {
  const cache = loadCache();
  const results = new Map();
  for (const source of sources) {
    if (typeof cache.rewrites[source.prompt] === 'string') results.set(source.prompt, cache.rewrites[source.prompt]);
  }
  let pending = sources
    .filter((source) => !results.has(source.prompt))
    .map((source) => ({ ...source, attempts: 0 }));

  while (pending.length) {
    const batch = pending.splice(0, 3);
    let rows = [];
    try {
      rows = await requestRewrites(batch);
    } catch (error) {
      console.error(`  rewrite batch failed: ${error.message}`);
    }
    const byIndex = new Map();
    for (const row of rows) {
      const index = Number(row?.i);
      if (Number.isInteger(index) && typeof row?.q === 'string') byIndex.set(index, row.q);
    }
    const retry = [];
    for (let index = 0; index < batch.length; index += 1) {
      const question = byIndex.get(index);
      if (question) results.set(batch[index].prompt, question);
      else if (batch[index].attempts < 1) retry.push({ ...batch[index], attempts: batch[index].attempts + 1 });
      else console.error(`  no rewrite for source #${batch[index].index}`);
    }
    pending = [...retry, ...pending];
    cache.rewrites = { ...cache.rewrites, ...Object.fromEntries(results) };
    saveCache(cache);
    console.log(`  rewrites ${results.size}/${sources.length}`);
    await sleep(300);
  }

  return results;
}

async function verifyPairs(pairs) {
  const checks = new Map();
  let pending = pairs.map((pair) => ({ ...pair, attempts: 0 }));

  while (pending.length) {
    const batch = pending.splice(0, 6);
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
      const same = byIndex.get(index);
      if (same === true) checks.set(batch[index].prompt, true);
      else if (same === false) checks.set(batch[index].prompt, false);
      else if (batch[index].attempts < 1) retry.push({ ...batch[index], attempts: batch[index].attempts + 1 });
      else checks.set(batch[index].prompt, false);
    }
    pending = [...retry, ...pending];
    console.log(`  verified ${checks.size}/${pairs.length}`);
    await sleep(300);
  }

  return checks;
}

async function generateOod(topics) {
  const cache = loadCache();
  const results = new Map();
  for (const [index, topic] of topics.entries()) {
    if (typeof cache.ood[topic] === 'string') results.set(index, cache.ood[topic]);
  }
  let pending = topics
    .map((topic, index) => ({ topic, index, attempts: 0 }))
    .filter((entry) => !results.has(entry.index));

  while (pending.length) {
    const batch = pending.splice(0, 3);
    let rows = [];
    try {
      rows = await requestOodForBatch(batch);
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
      const question = byIndex.get(index);
      if (question) results.set(batch[index].index, question);
      else if (batch[index].attempts < 1) retry.push({ ...batch[index], attempts: batch[index].attempts + 1 });
    }
    pending = [...retry, ...pending];
    for (const [index, question] of results.entries()) cache.ood[topics[index]] = question;
    saveCache(cache);
    console.log(`  out-of-domain candidates ${results.size}/${topics.length}`);
    await sleep(300);
  }

  return results;
}

async function requestOodForBatch(batch) {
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
    maxTokens: 2500,
    messages: [
      { role: 'system', content: 'You write general-knowledge evaluation questions. Return one JSON object and nothing else.' },
      { role: 'user', content: user },
    ],
  });
  return Array.isArray(parsed?.questions) ? parsed.questions : [];
}

function verifyFrozen() {
  if (!fs.existsSync(OUT) || !fs.existsSync(MANIFEST)) die('No frozen holdout or manifest found.');
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const hash = sha256(OUT);
  if (manifest.sha256 !== hash) die(`Holdout hash does not match its manifest.\n  expected ${manifest.sha256}\n  actual   ${hash}`);

  const set = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  const inCases = (set.cases || []).filter((entry) => entry.domain === 'in');
  const outCases = (set.cases || []).filter((entry) => entry.domain === 'out');
  if (inCases.length !== TARGET_IN || outCases.length !== TARGET_OUT) {
    die(`Frozen holdout has ${inCases.length} in / ${outCases.length} out, expected ${TARGET_IN} / ${TARGET_OUT}.`);
  }
  for (const entry of inCases) {
    if (!entry.acceptExact || !Array.isArray(entry.accept) || entry.accept.length !== 1) {
      die(`Frozen case ${entry.id} is not exact-gold.`);
    }
  }

  const duplicateIds = [];
  for (let left = 0; left < set.cases.length; left += 1) {
    const leftWords = wordSet(set.cases[left].prompt);
    for (let right = left + 1; right < set.cases.length; right += 1) {
      if (jaccard(leftWords, wordSet(set.cases[right].prompt)) >= IN_THRESHOLD) {
        duplicateIds.push(`${set.cases[left].id}/${set.cases[right].id}`);
      }
    }
  }
  if (duplicateIds.length) die(`Frozen holdout repeats itself: ${duplicateIds.join(', ')}`);

  const leaks = [];
  for (const entry of set.cases) {
    const similarity = maxSimilarity(entry.prompt);
    const limit = entry.domain === 'out' ? OUT_THRESHOLD : IN_THRESHOLD;
    if (similarity >= limit) leaks.push(`${entry.id} (${similarity.toFixed(2)})`);
  }
  if (leaks.length) die(`Frozen holdout is not clean: ${leaks.join(', ')}`);

  console.log(`verified frozen holdout: ${hash}`);
  console.log(`cases ${inCases.length} in / ${outCases.length} out · generator ${manifest.generator} · verifier ${manifest.verifier}`);
  console.log('no prompt was printed');
}

async function generateHoldout() {
  if (fs.existsSync(SCORED)) {
    die('eval/results/blind-once.json already exists. This holdout has been scored; refusing to regenerate it.');
  }
  if (fs.existsSync(OUT) && !process.argv.includes('--force')) {
    die(`${path.relative(ROOT, OUT)} already exists. Use --force only before it has been scored.`);
  }
  if (!key) die('No OPENROUTER_API_KEY in .env, so the holdout was not generated.');

  // Sources already used as gold in eval/fresh.json are excluded. The fresh
  // holdout was the one read during development, so reusing its memories would
  // make the new set a second look at the same fitted material.
  const fresh = readJson('eval/fresh.json');
  const freshAccepted = new Set();
  for (const entry of fresh.cases.filter((item) => item.domain === 'in')) {
    for (const accept of entry.accept || []) {
      const needle = String(accept).toLowerCase();
      for (const pair of corpus) {
        if (pair.prompt.toLowerCase().includes(needle)) freshAccepted.add(pair.prompt);
      }
    }
  }

  const eligible = indexed.filter(
    (pair) => !pair.rewriteOf && !freshAccepted.has(pair.prompt) && !priorSourceIds.has(pair.index),
  );
  const curriculum = eligible.filter((pair) => pair.teacher === 'Kiln curriculum');
  // A successor holdout has fewer eligible sources because the previous
  // holdout's memories are excluded. Widen the non-curriculum pool so the
  // same 24/6 target can still be met after duplicate rejection.
  const sourceQuota = EXCLUDE_PRIOR ? 18 : 10;
  const nemotron = shuffled(
    eligible.filter((pair) => pair.teacher === 'Nemotron 3 Ultra'),
    SEED + 1,
  ).slice(0, sourceQuota);
  const deepseek = shuffled(
    eligible.filter(
      (pair) =>
        pair.teacher === 'DeepSeek' &&
        /(model|train|corpus|data|eval|test|regress|drift|retrain|label|bias|privacy|feedback|website|page|link|accessib|responsive|mobile|speed|seo|contrast|404|deploy|client)/i.test(
          pair.prompt,
        ),
    ),
    SEED + 2,
  ).slice(0, sourceQuota);

  const sources = new Map();
  for (const pair of [...curriculum, ...nemotron, ...deepseek]) sources.set(pair.prompt, pair);
  const selectedSources = [...sources.values()];
  const targetCurriculum = Math.min(12, curriculum.length);

  console.log(`generating rewrites for ${selectedSources.length} sources with ${GENERATOR}`);
  const rewrites = await generateRewrites(selectedSources);

  const valid = [];
  for (const source of selectedSources) {
    const raw = rewrites.get(source.prompt);
    if (!raw) continue;
    const check = validateIn(raw, source);
    if (!check.ok) {
      console.error(`  source #${source.index} rejected: ${check.reason}`);
      continue;
    }
    valid.push({ source, prompt: check.text, similarity: check.similarity });
  }
  console.log(`valid unseen rewrites: ${valid.length}/${selectedSources.length}`);

  console.log(`checking intent with ${VERIFIER}`);
  const checks = await verifyPairs(valid);

  const selected = [];
  const counts = new Map();
  for (const teacher of ['Kiln curriculum', 'Nemotron 3 Ultra', 'DeepSeek']) {
    const target = teacher === 'Kiln curriculum' ? targetCurriculum : 6;
    for (const candidate of valid) {
      if ((counts.get(teacher) || 0) >= target) break;
      if (candidate.source.teacher !== teacher) continue;
      if (checks.get(candidate.prompt) !== true) continue;
      selected.push(candidate);
      counts.set(teacher, (counts.get(teacher) || 0) + 1);
    }
  }
  if (selected.length < TARGET_IN) {
    for (const candidate of valid) {
      if (selected.length >= TARGET_IN) break;
      if (selected.includes(candidate)) continue;
      if (checks.get(candidate.prompt) !== true) continue;
      selected.push(candidate);
      counts.set(candidate.source.teacher, (counts.get(candidate.source.teacher) || 0) + 1);
    }
  }
  if (selected.length !== TARGET_IN) {
    die(`Could only select ${selected.length}/${TARGET_IN} verified in-domain rewrites; no holdout was written.`);
  }

  // Specialist topics that the corpus was not trained on. The generator still
  // checks them against the whole corpus and rejects anything close.
  const oodTopics = [
    'the metallurgy of Damascus steel',
    'the courtship display of the superb bird-of-paradise',
    'the rules of the Mesoamerican ballgame',
    'how a theremin determines pitch',
    'the formation of columnar basalt',
    'the administration of the Byzantine theme system',
    'the tuning of a gamelan orchestra',
    'the migration of the Christmas Island red crab',
  ];
  console.log(`generating ${oodTopics.length} out-of-domain candidates`);
  const oodRewrites = await generateOod(oodTopics);
  const ood = [];
  for (const [index, topic] of oodTopics.entries()) {
    if (ood.length >= TARGET_OUT) break;
    const raw = oodRewrites.get(index);
    if (!raw) {
      console.error(`  out-of-domain topic #${index} produced nothing`);
      continue;
    }
    const check = validateOut(raw);
    if (!check.ok) {
      console.error(`  out-of-domain topic #${index} rejected: ${check.reason}`);
      continue;
    }
    ood.push({ topic, prompt: check.text, similarity: check.similarity });
  }
  if (ood.length !== TARGET_OUT) {
    die(`Could only select ${ood.length}/${TARGET_OUT} clean out-of-domain questions; no holdout was written.`);
  }

  const frozenAt = new Date().toISOString();
  const cases = [];
  selected.forEach((candidate, index) => {
    cases.push({
      id: `b-in-${String(index + 1).padStart(2, '0')}`,
      domain: 'in',
      prompt: candidate.prompt,
      accept: [candidate.source.prompt],
      acceptExact: true,
      sourceTeacher: candidate.source.teacher,
    });
  });
  ood.forEach((candidate, index) => {
    cases.push({
      id: `b-out-${String(index + 1).padStart(2, '0')}`,
      domain: 'out',
      prompt: candidate.prompt,
    });
  });

  const maxIn = Math.max(...selected.map((candidate) => candidate.similarity));
  const maxOut = Math.max(...ood.map((candidate) => candidate.similarity));
  const sourceTeachers = {};
  for (const candidate of selected) {
    sourceTeachers[candidate.source.teacher] = (sourceTeachers[candidate.source.teacher] || 0) + 1;
  }

  const payload = {
    note:
      `Blind holdout generated before any score was run. In-domain cases are unseen rewrites of corpus memories; acceptExact names the one source prompt that counts. Out-of-domain cases are unrelated specialist questions. Do not tune on this file.${EXCLUDE_PRIOR ? ' Successor of eval/blind-holdout.json with prior sources excluded.' : ''}`,
    frozenAt,
    generator: GENERATOR,
    verifier: VERIFIER,
    seed: SEED,
    composition: { inDomain: selected.length, outOfDomain: ood.length, sourceTeachers },
    validation: {
      nearDuplicateThreshold: IN_THRESHOLD,
      outOfDomainThreshold: OUT_THRESHOLD,
      maxInDomainSimilarity: Number(maxIn.toFixed(2)),
      maxOutOfDomainSimilarity: Number(maxOut.toFixed(2)),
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
    note: 'Frozen before scoring. The questions are not printed by the generator; eval/results/blind-once.json is the single score.',
  };

  for (const file of [OUT, MANIFEST]) {
    if (fs.existsSync(file)) fs.chmodSync(file, 0o644);
  }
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
  console.log(`cases ${selected.length} in / ${ood.length} out`);
  console.log(`sources ${JSON.stringify(sourceTeachers)}`);
  console.log(`max similarity in ${maxIn.toFixed(2)} · out ${maxOut.toFixed(2)}`);
  console.log('no prompt was printed; score it once with scripts/eval.mjs --holdout');
}

const verifyMode = process.argv.includes('--verify');
if (verifyMode) verifyFrozen();
else await generateHoldout();
