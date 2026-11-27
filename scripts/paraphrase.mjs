/**
 * Teaches Kiln-1 more than one way to ask the same thing.
 *
 *   node scripts/paraphrase.mjs --kind train --count 2
 *   node scripts/paraphrase.mjs --kind train --match "website" --count 2 --corpus
 *   node scripts/paraphrase.mjs --kind calib --sample 6
 *
 * A user rarely types a question the way it appears in the training corpus.
 * For every trained question the teacher (DeepSeek through OpenRouter) writes
 * a few different ways a real person might ask it. The answer stays the one the
 * original teacher taught; only the phrasing is new, so the model can recognise
 * a question by its words in a shape it has not seen.
 *
 * Training rewrites normally go to model/phrasings.json, the per-memory
 * phrasing index. With --corpus they are appended to model/corpus.json as
 * their own memories (provenance preserved, plus a `rewriteOf` note) so the
 * retrained corpus grows; use that sparingly. Calibration rewrites go to
 * eval/calib.json and are never trained on: they are new questions, used only
 * to choose the semantic threshold honestly instead of tuning against the
 * holdout.
 *
 * Nothing here runs in the app: the product never calls a teacher or needs a
 * key.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const CORPUS = path.join(ROOT, 'model', 'corpus.json');
const CALIB = path.join(ROOT, 'eval', 'calib.json');
const PHRASINGS = path.join(ROOT, 'model', 'phrasings.json');
const BASE = (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
const MODEL = process.env.OPENROUTER_DEEPSEEK_MODEL || 'deepseek/deepseek-chat';

function readEnvFile() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const normalize = (value) =>
  String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const wordSet = (value) => new Set(normalize(value).split(' ').filter(Boolean));

function jaccard(left, right) {
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  const union = left.size + right.size - shared;
  return union ? shared / union : 0;
}

readEnvFile();
const key = process.env.OPENROUTER_API_KEY?.trim();
if (!key) {
  console.error('No OPENROUTER_API_KEY in .env, so nothing was generated.');
  process.exit(1);
}

const kind = arg('kind', 'train');
const count = Math.max(1, Math.min(4, Number(arg('count', 2)) || 2));
const batchSize = Math.max(4, Math.min(24, Number(arg('batch', 14)) || 14));
const concurrency = Math.max(1, Math.min(8, Number(arg('concurrency', 4)) || 4));
const sample = Math.max(1, Number(arg('sample', 1)) || 1);
const limit = Number(arg('limit', 0)) || 0;

// --match keeps a run focused on the prompts that need more phrasings. It is a
// case-insensitive substring match, repeatable; without it every source is in
// scope as before.
const matches = [];
for (let index = 0; index < process.argv.length; index += 1) {
  if (process.argv[index] === '--match' && process.argv[index + 1]) {
    matches.push(process.argv[index + 1].toLowerCase());
  }
}
const intoCorpus = process.argv.includes('--corpus');
const exactMatch = process.argv.includes('--exact');
const dryRun = process.argv.includes('--dry-run');

const corpus = JSON.parse(fs.readFileSync(CORPUS, 'utf8'));
const rewriteCounts = new Map();
for (const pair of corpus) {
  if (!pair.rewriteOf) continue;
  rewriteCounts.set(pair.rewriteOf, (rewriteCounts.get(pair.rewriteOf) || 0) + 1);
}

// Questions the model was trained on, in corpus order. Rewrites are not sources.
const sources = [];
for (const [index, pair] of corpus.entries()) {
  if (pair.rewriteOf) continue;
  if (!pair?.prompt?.trim() || !pair?.answer?.trim()) continue;
  if (
    matches.length &&
    !matches.some((needle) =>
      exactMatch ? pair.prompt.toLowerCase() === needle : pair.prompt.toLowerCase().includes(needle),
    )
  ) {
    continue;
  }
  if (kind === 'train' && (rewriteCounts.get(pair.prompt) || 0) >= count) continue;
  sources.push({ index, prompt: pair.prompt, answer: pair.answer, teacher: pair.teacher, model: pair.model });
}

const calib = fs.existsSync(CALIB) ? JSON.parse(fs.readFileSync(CALIB, 'utf8')) : { cases: [] };
const calibKeys = new Set(calib.cases.map((entry) => normalize(entry.prompt)));

const queue = [];
if (kind === 'calib') {
  for (let index = 0; index < sources.length; index += sample) {
    const source = sources[index];
    if (calibKeys.has(normalize(source.prompt))) continue;
    queue.push({ ...source, wish: 1 });
  }
} else {
  for (const source of sources) queue.push({ ...source, wish: count - (rewriteCounts.get(source.prompt) || 0) });
}

const selected = limit ? queue.slice(0, limit) : queue;
if (!selected.length) {
  console.log(`Nothing to generate: every source already has ${count} rewrites.`);
  process.exit(0);
}

const system = [
  'You rewrite questions for a retrieval model that must match a question by meaning, not by its exact words.',
  'You never answer the question. You only restate it.',
  'Return one JSON object and nothing else.',
].join(' ');

function buildPrompt(items) {
  const lines = items.map((entry, index) => `${index}. ${entry.prompt}`).join('\n');
  const tone =
    kind === 'calib'
      ? 'Write each one the way a hurried person types it into a chat box: casual, concrete, no essay titles, no numbered lists.'
      : 'Write each one the way a different real person would ask it: same intent, different vocabulary and sentence shape.';
  return [
    `Here are ${items.length} questions a small model was trained on:`,
    '',
    lines,
    '',
    `For each question, write ${count === 1 ? 'one different way' : `${count} different ways`} to ask exactly the same thing.`,
    'Rules:',
    '- Return one row for every number above. Do not skip any question.',
    `- Every q array must contain exactly ${count} ${count === 1 ? 'question' : 'questions'}.`,
    '- Every rewrite must be a complete question that ends with a question mark.',
    '- Keep the same topic and the same thing being asked for.',
    '- Use different words from the original where you can; at most two consecutive words may repeat.',
    '- 6 to 18 words, one sentence, no numbering, no quotation marks.',
    `- ${tone}`,
    '',
    'Return JSON: {"rewrites":[{"i":0,"q":["...","..."]}]} where i is the number above.',
  ].join('\n');
}

async function callTeacher(items) {
  const request = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
      'x-title': 'Kiln paraphrase',
    },
    body: JSON.stringify({
      model: MODEL,
      temperature: 1,
      max_tokens: 4000,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: buildPrompt(items) },
      ],
    }),
  };

  let response;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      response = await fetch(`${BASE}/chat/completions`, request);
    } catch (error) {
      if (attempt === 4) throw new Error(`could not reach ${BASE}: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
      continue;
    }
    if (response.ok || (response.status !== 429 && response.status !== 502 && response.status !== 503)) break;
    await new Promise((resolve) => setTimeout(resolve, attempt * 2500));
  }
  if (!response.ok) throw new Error(`teacher returned ${response.status}: ${(await response.text()).slice(0, 240)}`);

  const payload = await response.json();
  const content = payload?.choices?.[0]?.message?.content;
  const text = typeof content === 'string' ? content : '';
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('teacher did not return JSON');
  return JSON.parse(text.slice(start, end + 1));
}

const known = new Set(corpus.map((pair) => normalize(pair.prompt)));
for (const entry of calib.cases) known.add(normalize(entry.prompt));
// Never let a generated variant duplicate a phrasing that already exists, and
// never let one leak into either eval set: a paraphrase that is really an eval
// question would turn a held-out measurement into training data.
const existingPhrasings = fs.existsSync(PHRASINGS)
  ? JSON.parse(fs.readFileSync(PHRASINGS, 'utf8'))
  : { rewrites: [] };
for (const entry of existingPhrasings.rewrites || []) {
  if (entry?.prompt) known.add(normalize(entry.prompt));
}
for (const relative of ['eval/set.json', 'eval/fresh.json']) {
  try {
    const set = JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));
    for (const entry of set.cases || []) {
      if (entry?.prompt) known.add(normalize(entry.prompt));
    }
  } catch {
    /* the eval sets are optional for this generator */
  }
}
const accepted = [];
let persisted = 0;

function keep(entry) {
  const text = String(entry || '').replace(/\s+/g, ' ').trim().replace(/^["“']|["”']$/g, '');
  if (text.length < 10 || text.length > 200) return null;
  const words = text.split(/\s+/);
  if (words.length < 4 || words.length > 24) return null;
  if (!/[a-z]/i.test(text)) return null;
  if (!text.endsWith('?')) return null;
  const key = normalize(text);
  if (!key || known.has(key)) return null;
  const set = wordSet(text);
  for (const existing of known) {
    if (jaccard(set, wordSet(existing)) >= 0.8) return null;
  }
  known.add(key);
  return text;
}

function persist() {
  if (dryRun) {
    persisted = accepted.length;
    return;
  }
  if (kind === 'calib') {
    calib.generator = MODEL;
    calib.note = 'Teacher-written paraphrases of trained questions. Never trained on; used to choose the semantic threshold.';
    fs.writeFileSync(CALIB, `${JSON.stringify(calib, null, 2)}\n`);
    return;
  }
  if (intoCorpus) {
    for (const entry of accepted.slice(persisted)) {
      corpus.push({
        prompt: entry.prompt,
        answer: entry.answer,
        teacher: entry.teacher,
        model: entry.model,
        rewriteOf: entry.of,
        paraphrasedBy: MODEL,
      });
    }
    persisted = accepted.length;
    const temporary = `${CORPUS}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(corpus, null, 2)}\n`);
    fs.renameSync(temporary, CORPUS);
    return;
  }
  // By default phrasings live beside the corpus, never inside it: each one
  // points at the question it rephrases. Adding them as memories of their own
  // dilutes the word statistics and makes unrelated memories compete with the
  // real ones, so --corpus is opt-in.
  const existing = fs.existsSync(PHRASINGS)
    ? JSON.parse(fs.readFileSync(PHRASINGS, 'utf8'))
    : { rewrites: [] };
  for (const entry of accepted.slice(persisted)) {
    existing.rewrites.push({ of: entry.of, prompt: entry.prompt });
  }
  persisted = accepted.length;
  existing.generator = MODEL;
  existing.note =
    'Teacher-written alternate phrasings of trained questions, plus any curated rewordings marked source: curated. They never become their own memories; training turns them into a per-memory phrasing index.';
  fs.writeFileSync(PHRASINGS, `${JSON.stringify(existing, null, 2)}\n`);
}

const batches = [];
for (let start = 0; start < selected.length; start += batchSize) {
  batches.push(selected.slice(start, start + batchSize));
}

let done = 0;
let failed = 0;

async function runBatch(batch) {
  try {
    const parsed = await callTeacher(batch);
    const rows = Array.isArray(parsed?.rewrites) ? parsed.rewrites : [];
    for (const row of rows) {
      const position = Number(row?.i);
      const source = batch[position];
      if (!source) continue;
      const phrases = Array.isArray(row?.q) ? row.q : [];
      for (const phrase of phrases.slice(0, source.wish)) {
        const text = keep(phrase);
        if (!text) continue;
        if (kind === 'calib') {
          calib.cases.push({
            id: `c-${String(calib.cases.length + 1).padStart(3, '0')}`,
            prompt: text,
            gold: source.prompt,
            answer: source.answer,
          });
        } else {
          accepted.push({
            of: source.prompt,
            prompt: text,
            answer: source.answer,
            teacher: source.teacher,
            model: source.model,
          });
        }
      }
    }
  } catch (error) {
    failed += 1;
    console.error(`batch failed: ${error.message}`);
  } finally {
    done += 1;
    persist();
    process.stdout.write(`  ${done}/${batches.length} batches · ${kind === 'calib' ? calib.cases.length : accepted.length} rewrites\r`);
  }
}

for (let index = 0; index < batches.length; index += concurrency) {
  await Promise.all(batches.slice(index, index + concurrency).map(runBatch));
}

persist();
console.log(
  `\n${kind === 'calib' ? calib.cases.length : accepted.length} rewrites from ${batches.length} batches (${failed} failed).`,
);
if (intoCorpus) console.log(`model/corpus.json: ${corpus.length} pairs (${accepted.length} new paraphrases).`);
if (dryRun) {
  console.log('Dry run: no files written.');
  for (const entry of accepted) console.log(`  ${entry.of}\n    -> ${entry.prompt}`);
}
