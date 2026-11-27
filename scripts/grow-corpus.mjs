/**
 * Grows Kiln's corpus toward a target size, offline, from one or more sources.
 *
 *   node scripts/grow-corpus.mjs --source openrouter --target 20000 --concurrency 6
 *   node scripts/grow-corpus.mjs --source workers-ai --target 20000
 *   node scripts/grow-corpus.mjs --source gemini --domains app --target 20000
 *   node scripts/grow-corpus.mjs --from model/lessons/deepseek-session-4.json --target 20000
 *   node scripts/grow-corpus.mjs --source workers-ai --compliance cleanroom --target 20000
 *
 * Every appended pair records two provenance fields: `licence` (the licence
 * governing the assistant text) and `provenance` (who produced it). Pairs that
 * predate these fields are left exactly as they are and are never rewritten.
 * --compliance cleanroom refuses a teacher whose licence is not clean-room
 * eligible and rejects any pair that would carry an ineligible licence, so the
 * same corpus can feed a standard build and a publishable clean-room build. A
 * standard build is the default and records the fields without filtering.
 *
 * Workers AI's free allocation is per UTC day, not per process, so the
 * workers-ai source keeps a ledger at .kiln/neurons-<date>.json and treats
 * --max-neurons as the day's budget minus what earlier runs spent.
 *
 * Every candidate goes through the same rules distill.mjs applies: a complete
 * question of at least five words, an answer of two or three concrete
 * sentences, no exact duplicate, and no near-duplicate at Jaccard 0.8 against
 * the corpus or the current batch. Accepted pairs are appended to
 * model/corpus.json under an exclusive lock, so several grower processes can
 * run at once without losing a batch.
 *
 * Training and embedding are deliberately not run per batch: at twenty
 * thousand pairs they are the slow part. Run `npm run train` and
 * `node scripts/embed-memory.mjs` once when the growth session ends.
 *
 * Resume state lives in .kiln/grow-<source>.json, keyed by topic, so an
 * interrupted run continues where it stopped instead of repeating topics.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DOMAINS, DOMAIN_ORDER, allInstances } from './domains.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
// The corpus and state dir are overridable so tests can exercise real appends
// without touching the project's corpus or resume state.
const CORPUS = process.env.KILN_CORPUS
  ? path.resolve(ROOT, process.env.KILN_CORPUS)
  : path.join(ROOT, 'model', 'corpus.json');
const STATE_DIR = process.env.KILN_STATE_DIR
  ? path.resolve(ROOT, process.env.KILN_STATE_DIR)
  : path.join(ROOT, '.kiln');
const NEAR_DUPLICATE = 0.8;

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
function numArg(name, fallback) {
  const value = Number(arg(name, fallback));
  return Number.isFinite(value) ? value : fallback;
}
function die(message) {
  console.error(message);
  process.exit(1);
}

// "nvidia/nemotron-3.5-super-vl" -> "Nemotron 3.5 Super VL" for provenance.
const MODEL_LABEL_TOKENS = { vl: 'VL', ai: 'AI', gpt: 'GPT', llm: 'LLM', api: 'API', ocr: 'OCR' };
function modelLabel(slug) {
  const bare = String(slug).split('/').pop();
  return bare
    .split('-')
    .filter(Boolean)
    .map((word) => MODEL_LABEL_TOKENS[word.toLowerCase()] || (/^\d/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ');
}

readEnvFile();

const source = String(arg('source', 'openrouter')).toLowerCase();
// A clean-room build may only contain pairs whose assistant text is traceable
// to a permissive licence. Standard is the default and filters nothing.
const COMPLIANCE = ['standard', 'cleanroom'];
const compliance = String(arg('compliance', 'standard')).toLowerCase();
if (!COMPLIANCE.includes(compliance)) {
  die(`Unknown --compliance value "${compliance}". Use standard or cleanroom.`);
}

/**
 * The licence registry. Order matters: the first model substring that matches
 * decides. An unknown teacher is recorded as `unknown` and excluded from
 * clean-room builds rather than guessed at, because a wrong licence is worse
 * than a missing one.
 */
const LICENCE_RULES = [
  { match: /gemini/i, licence: 'gemini-api-terms', provenance: 'proprietary-teacher', cleanRoom: false },
  { match: /gemma/i, licence: 'gemma-terms', provenance: 'open-weight-teacher', cleanRoom: false },
  { match: /\b(gpt|claude|anthropic|openai)\b/i, licence: 'provider-api-terms', provenance: 'proprietary-teacher', cleanRoom: false },
  { match: /llama/i, licence: 'llama-3.3-community', provenance: 'open-weight-teacher', cleanRoom: true },
  { match: /nemotron/i, licence: 'openmdw-1.1', provenance: 'open-weight-teacher', cleanRoom: true },
  { match: /deepseek/i, licence: 'deepseek-open-platform-terms', provenance: 'open-weight-teacher', cleanRoom: true },
  { match: /qwen|mistral/i, licence: 'apache-2.0', provenance: 'open-weight-teacher', cleanRoom: true },
  { match: /human|authored|kiln editor/i, licence: 'own-work', provenance: 'human-authored', cleanRoom: true },
];
const UNKNOWN_LICENCE = { licence: 'unknown', provenance: 'unknown-teacher', cleanRoom: false };
const warnedLicences = new Set();

function licenceFor(model) {
  const name = String(model || '');
  const rule = LICENCE_RULES.find((entry) => entry.match.test(name));
  if (rule) {
    return { licence: rule.licence, provenance: rule.provenance, cleanRoom: rule.cleanRoom };
  }
  if (!warnedLicences.has(name)) {
    warnedLicences.add(name);
    console.warn(
      `  ! no licence rule for "${name}"; recording it as unknown and excluding it from clean-room builds`,
    );
  }
  return UNKNOWN_LICENCE;
}
const domains = String(arg('domains', DOMAIN_ORDER.join(',')))
  .split(',')
  .map((value) => value.trim().toLowerCase())
  .filter(Boolean);
for (const domain of domains) {
  if (!DOMAINS[domain]) die(`Unknown --domains value "${domain}". Use web, app or chat.`);
}
if (!domains.length) die('At least one --domains value is required.');
const target = Math.max(1, numArg('target', 20000));
// Authored files carry no teacher labels, so a whole file is tagged with the
// domain it was written for when --domain is given.
const authoredDomain = String(arg('domain', '')).toLowerCase();
if (authoredDomain && !DOMAINS[authoredDomain]) die(`Unknown --domain "${authoredDomain}". Use web, app or chat.`);
const concurrency = Math.max(1, Math.min(32, numArg('concurrency', 6)));
const perRequest = Math.max(1, Math.min(64, numArg('count', source === 'gemini' ? 40 : 16)));
const maxRequests = Math.max(0, numArg('max-requests', 0));
// Workers AI bills in neurons and the free allocation is 10,000/day, so a
// workers-ai run has a budget by default. Any other source has none. Passing
// --max-neurons 0 removes the limit for a paid account.
const maxNeurons = Math.max(0, numArg('max-neurons', source === 'workers-ai' ? 10_000 : 0));
const minutes = Math.max(0, numArg('minutes', 0));
const deadline = minutes ? Date.now() + minutes * 60_000 : 0;

// Workers AI bills per UTC day, so repeated runs share one allocation. The
// ledger records what earlier runs spent and every response updates it. A long
// run can cross midnight, so the date is re-checked on every read and write:
// spend after midnight goes to the new day's file and a fresh allocation.
// KILN_NEURON_LEDGER redirects the ledger for tests or a proxy; when it points
// at a directory, files are named neurons-<date>.json inside it.
// KILN_NEURON_CLOCK_FILE is a test seam holding an ISO timestamp to read as
// "now", so a stub run can cross midnight without waiting.
// --max-neurons 0 (paid account) skips the ledger entirely.
const LEDGER_CLOCK_FILE = process.env.KILN_NEURON_CLOCK_FILE
  ? path.resolve(ROOT, process.env.KILN_NEURON_CLOCK_FILE)
  : '';
function ledgerNow() {
  if (LEDGER_CLOCK_FILE) {
    try {
      const value = new Date(fs.readFileSync(LEDGER_CLOCK_FILE, 'utf8').trim());
      if (!Number.isNaN(value.getTime())) return value;
    } catch {
      /* fall through to the real clock */
    }
  }
  return new Date();
}
const utcDay = (date) => date.toISOString().slice(0, 10);
function ledgerPath(date) {
  const configured = process.env.KILN_NEURON_LEDGER;
  if (!configured) return path.join(ROOT, '.kiln', `neurons-${date}.json`);
  const resolved = path.resolve(ROOT, configured);
  try {
    if (fs.statSync(resolved).isDirectory()) return path.join(resolved, `neurons-${date}.json`);
  } catch {
    /* a path that does not exist yet is a file */
  }
  return resolved;
}
function readLedger(file, date) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.date === date) {
      return {
        spent: Math.max(0, Number(saved.spent) || 0),
        runs: Math.max(0, Number(saved.runs) || 0),
      };
    }
  } catch {
    /* first run of the day */
  }
  return { spent: 0, runs: 0 };
}

let ledgerDate = utcDay(ledgerNow());
let ledgerFile = source === 'workers-ai' && maxNeurons ? ledgerPath(ledgerDate) : '';
let spentToday = 0;
let ledgerRuns = 0;
let neuronsToday = 0;
if (ledgerFile) {
  const saved = readLedger(ledgerFile, ledgerDate);
  spentToday = saved.spent;
  ledgerRuns = saved.runs;
}
const daySpent = () => spentToday + neuronsToday;

/** Move this run onto the new UTC day's ledger when the date changes. */
function rollLedger() {
  if (!ledgerFile) return;
  const today = utcDay(ledgerNow());
  if (today === ledgerDate) return;
  ledgerDate = today;
  ledgerFile = ledgerPath(today);
  const saved = readLedger(ledgerFile, today);
  spentToday = saved.spent;
  // This run is active on the new day too, even when it started yesterday.
  ledgerRuns = saved.runs + 1;
  neuronsToday = 0;
}

function writeLedger() {
  if (!ledgerFile) return;
  rollLedger();
  try {
    fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
    fs.writeFileSync(
      ledgerFile,
      `${JSON.stringify(
        {
          date: ledgerDate,
          spent: Math.round(daySpent() * 100) / 100,
          runs: ledgerRuns,
          updated: ledgerNow().toISOString(),
        },
        null,
        2,
      )}\n`,
    );
  } catch {
    /* accounting must not stop a run */
  }
}
function reportDailyBudget() {
  if (!ledgerFile) return;
  const used = daySpent();
  const left = Math.max(0, maxNeurons - used);
  console.log(`daily neurons: ${used.toFixed(1)} of ${maxNeurons} used, ${left.toFixed(1)} left today.`);
}
if (ledgerFile && spentToday >= maxNeurons) {
  console.log(
    `Workers AI allocation already spent today: ${spentToday.toFixed(1)} of ${maxNeurons} neurons. ` +
      'Another source should run; this one resumes after 00:00 UTC.',
  );
  process.exit(3);
}
if (ledgerFile) {
  ledgerRuns += 1;
  writeLedger();
}

const localFiles = [];
for (let index = 0; index < process.argv.length; index += 1) {
  if (process.argv[index] === '--from' && process.argv[index + 1]) localFiles.push(process.argv[index + 1]);
}
const localMode = localFiles.length > 0;
// Measurement mode calls a teacher and validates its pairs without appending
// anything, so two models can be compared on identical topics.
const measure = process.argv.includes('--measure');
const modelOverride = arg('model', '');

const SOURCES = {
  openrouter: {
    label: 'Nemotron 3 Ultra via OpenRouter',
    provenance: 'Nemotron 3 Ultra',
    keyVar: 'OPENROUTER_API_KEY',
    base: (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, ''),
    model: process.env.OPENROUTER_MODEL || 'nvidia/nemotron-3-ultra-550b-a55b',
    maxTokens: 6000,
  },
  'workers-ai': {
    label: 'Workers AI via Cloudflare API',
    provenance: 'Workers AI',
    keyVar: 'CLOUDFLARE_API_TOKEN',
    // Overridable so the neuron budget can be tested against a local stub
    // without spending the real allocation.
    base: (process.env.KILN_WORKERS_AI_BASE || 'https://api.cloudflare.com/client/v4').replace(/\/+$/, ''),
    // Use the fp8-fast build, not plain `@cf/meta/llama-3.1-8b-instruct`:
    // the plain build is deprecated (2026-05-30) and costs 75,147 neurons per
    // million output tokens, against 34,868 for this one and 204,805 for the
    // 70b. Override with KILN_WORKERS_AI_MODEL or --model.
    model: process.env.KILN_WORKERS_AI_MODEL || '@cf/meta/llama-3.1-8b-instruct-fp8-fast',
    maxTokens: 5000,
  },
  gemini: {
    label: 'Google Gemini via generativelanguage API',
    provenance: 'Google Gemini',
    keyVar: 'GEMINI_API_KEY',
    base: (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, ''),
    // gemini-3.6-flash answered a 40-pair structured batch in about 24s with
    // no truncation. The 3.8 build was returning 503 (high demand) on every
    // try, so it stays out of the default chain; override with GEMINI_MODEL.
    model: process.env.GEMINI_MODEL || 'gemini-3.6-flash',
    maxTokens: 16_000,
  },
};

const teacher = localMode
  ? {
      label: 'local authoring',
      provenance: 'Kiln editor',
      keyVar: '',
      base: '',
      model: 'human authored',
    }
  : SOURCES[source];
if (!teacher) die(`Unknown --source "${source}". Use openrouter, workers-ai, gemini, or --from <file>.`);
if (modelOverride && teacher) {
  teacher.model = modelOverride;
  // Provenance must name the model that actually wrote the pair; the source
  // default (e.g. "Nemotron 3 Ultra") would mislabel a different --model.
  teacher.provenance = modelLabel(modelOverride);
}
// Fail before asking for a key or spending a call: a clean-room lake that
// could never be published is not worth generating.
const teacherLicence = licenceFor(teacher.model);
if (compliance === 'cleanroom' && !teacherLicence.cleanRoom) {
  die(
    `--compliance cleanroom, but ${teacher.provenance} (${teacher.model}) carries ${teacherLicence.licence}, ` +
      'which is not clean-room eligible. Use an open-weight teacher, or --compliance standard.',
  );
}
const key = (process.env[teacher.keyVar] || '').trim();
if (teacher.keyVar && !key) die(`No ${teacher.keyVar} in .env. Nothing was changed.`);
const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CF_ACCOUNT_ID || '').trim();
if (source === 'workers-ai' && !accountId) {
  die('No CLOUDFLARE_ACCOUNT_ID in .env. Nothing was changed.');
}

/* ── Validation, mirrored from scripts/distill.mjs ─────────── */

const normalize = (value) =>
  String(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const tokenSet = (value) => new Set(normalize(value).split(' ').filter(Boolean));
function jaccard(left, right) {
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  const union = left.size + right.size - shared;
  return union ? shared / union : 0;
}

function readCorpus() {
  return JSON.parse(fs.readFileSync(CORPUS, 'utf8'));
}

function problem(pair) {
  if (!pair || typeof pair !== 'object' || Array.isArray(pair)) return 'not an object';
  if (typeof pair.prompt !== 'string' || typeof pair.answer !== 'string') return 'prompt and answer must be strings';
  const prompt = pair.prompt.trim();
  const answer = pair.answer.trim();
  if (!prompt || !answer) return 'empty prompt or answer';
  if (prompt.length < 12) return 'prompt is too short';
  if (!prompt.endsWith('?') || prompt.split(/\s+/).length < 5) return 'prompt is not a complete question';
  if (prompt.length > 240) return 'prompt is too long';
  if (answer.length < 20) return 'answer is too short';
  if (answer.length > 1200) return 'answer is too long';
  if (normalize(prompt) === normalize(answer)) return 'prompt and answer are identical';
  return null;
}

/* ── Locked append ────────────────────────────────────────── */

const lockFile = path.join(STATE_DIR, 'corpus.lock');
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// A killed process cannot run its own cleanup, so a lock left behind by a dead
// pid must be reclaimed or every later grower waits forever.
function lockIsStale() {
  try {
    const owner = fs.readFileSync(lockFile, 'utf8').trim();
    const pid = Number(owner);
    if (!Number.isFinite(pid) || pid <= 0) {
      return Date.now() - fs.statSync(lockFile).mtimeMs > 30_000;
    }
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  } catch {
    return true;
  }
}

function withCorpusLock(callback) {
  for (let attempt = 0; attempt < 1_200; attempt += 1) {
    let fd;
    try {
      fd = fs.openSync(lockFile, 'wx');
      fs.writeSync(fd, String(process.pid));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (lockIsStale()) {
        fs.rmSync(lockFile, { force: true });
        continue;
      }
      sleep(100);
      continue;
    }
    try {
      return callback();
    } finally {
      fs.closeSync(fd);
      fs.rmSync(lockFile, { force: true });
    }
  }
  throw new Error('timed out waiting for the corpus lock');
}

/**
 * Validates against the corpus as it is right now, then appends. Doing the
 * duplicate check inside the lock is what makes concurrent growers safe.
 */
let lastRejectReasons = [];

/** Applies the same rules as appendAccepted, but never writes. */
function previewAccepted(candidates, model = teacher.model) {
  const stamp = licenceFor(model);
  if (compliance === 'cleanroom' && !stamp.cleanRoom) {
    return { accepted: 0, reasons: [`not clean-room eligible: ${stamp.licence}`] };
  }
  const corpus = readCorpus();
  const existingKeys = new Set(corpus.map((pair) => normalize(pair.prompt)));
  const existingTokenSets = corpus.map((pair) => tokenSet(pair.prompt));
  const batchTokenSets = [];
  const reasons = [];
  let accepted = 0;
  for (const candidate of candidates) {
    const issue = problem(candidate);
    if (issue) {
      reasons.push(issue);
      continue;
    }
    const prompt = candidate.prompt.trim();
    const tokens = tokenSet(prompt);
    if (existingKeys.has(normalize(prompt))) {
      reasons.push('duplicate of an existing prompt');
      continue;
    }
    if (existingTokenSets.some((existing) => jaccard(tokens, existing) >= NEAR_DUPLICATE)) {
      reasons.push('near-duplicate of an existing prompt');
      continue;
    }
    if (batchTokenSets.some((existing) => jaccard(tokens, existing) >= NEAR_DUPLICATE)) {
      reasons.push('near-duplicate within this batch');
      continue;
    }
    batchTokenSets.push(tokens);
    accepted += 1;
  }
  return { accepted, reasons };
}

function appendAccepted(candidates, domain = '', model = '') {
  lastRejectReasons = [];
  // The reply may name a different model than the configured one (a provider
  // can route a request), so the pair's licence comes from the model that
  // actually wrote it, not from the source default.
  const stamp = licenceFor(model || teacher.model);
  if (compliance === 'cleanroom' && !stamp.cleanRoom) {
    lastRejectReasons = [`not clean-room eligible: ${stamp.licence}`];
    return 0;
  }
  return withCorpusLock(() => {
    const corpus = readCorpus();
    const existingKeys = new Set(corpus.map((pair) => normalize(pair.prompt)));
    const existingTokenSets = corpus.map((pair) => tokenSet(pair.prompt));
    const batchTokenSets = [];
    const appended = [];

    for (const candidate of candidates) {
      const issue = problem(candidate);
      if (issue) {
        lastRejectReasons.push(issue);
        continue;
      }
      const prompt = candidate.prompt.trim();
      const answer = candidate.answer.trim();
      const keyOfPrompt = normalize(prompt);
      const tokens = tokenSet(prompt);
      const nearExisting = existingTokenSets.find((existing) => jaccard(tokens, existing) >= NEAR_DUPLICATE);
      const nearBatch = batchTokenSets.find((existing) => jaccard(tokens, existing) >= NEAR_DUPLICATE);
      if (existingKeys.has(keyOfPrompt)) {
        lastRejectReasons.push('duplicate of an existing prompt');
        continue;
      }
      if (nearExisting) {
        lastRejectReasons.push(`near-duplicate of "${nearExisting.prompt}"`);
        continue;
      }
      if (nearBatch) {
        lastRejectReasons.push('near-duplicate within this batch');
        continue;
      }
      batchTokenSets.push(tokens);
      const accepted = {
        prompt,
        answer,
        teacher: teacher.provenance,
        model: model || teacher.model,
        licence: stamp.licence,
        provenance: stamp.provenance,
      };
      if (domain) accepted.domain = domain;
      appended.push(accepted);
    }

    if (!appended.length) return 0;
    const temporary = `${CORPUS}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify([...corpus, ...appended], null, 2)}\n`);
    fs.renameSync(temporary, CORPUS);
    return appended.length;
  });
}

/* ── Topic instances ──────────────────────────────────────── */

const stateFile = path.join(STATE_DIR, `grow-${localMode ? 'local' : source}.json`);
let state = { source, done: {}, added: 0, requests: 0, updated: new Date().toISOString() };
try {
  state = { ...state, ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) };
} catch {
  /* a fresh run starts from the beginning */
}

function saveState() {
  state.updated = new Date().toISOString();
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
}

function topicInstances() {
  const instances = allInstances(ROOT, domains);
  // Stable shuffle: the same run order across restarts, spread over the banks.
  let seed = 20261121;
  for (let index = instances.length - 1; index > 0; index -= 1) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const swap = seed % (index + 1);
    [instances[index], instances[swap]] = [instances[swap], instances[index]];
  }
  return instances;
}

/* ── Teacher calls ────────────────────────────────────────── */

const SYSTEM_PROMPTS = {
  web: [
    'You write training data for a small model that answers web development questions in two or three short, concrete sentences.',
    'Everything must be about building websites and web applications: HTML, CSS, JavaScript, TypeScript, frameworks, accessibility, performance, security, deployment, and web UX.',
    'Rules: plain English, no filler, no exclamation marks, no marketing voice, no code blocks longer than six lines.',
    'Each question must be a complete question of 6 to 14 words ending with a question mark, phrased like a developer typing into a chat product.',
    'Answers name the concrete mechanism or step, and mention the common mistake when there is one.',
    'Questions must not repeat each other. Always answer with a single JSON object and nothing else.',
  ].join(' '),
  app: [
    'You write training data for a small model that answers questions about building web applications in two or three short, concrete sentences.',
    'Everything must be about application development: product flows, data models, authentication, permissions, billing, notifications, offline sync, background jobs, analytics, testing, deployment, and app UX.',
    'Rules: plain English, no filler, no exclamation marks, no marketing voice, no code blocks longer than six lines.',
    'Each question must be a complete question of 6 to 14 words ending with a question mark, phrased like a developer or product engineer typing into a chat product.',
    'Answers name the concrete mechanism or step, and mention the common mistake when there is one.',
    'Questions must not repeat each other or paraphrase another pair. Always answer with a single JSON object and nothing else.',
  ].join(' '),
  chat: [
    'You write training data for a small model that is a general-purpose assistant, answering in two or three short, concrete sentences.',
    'Everything must be about chatting and everyday assistance: explaining ideas, writing and editing, planning, decisions, brainstorming, summarizing, work communication, customer conversations, and practical advice.',
    'Do not turn a pair into a software tutorial unless the topic explicitly asks for one.',
    'Rules: plain English, no filler, no exclamation marks, no marketing voice, no code blocks longer than six lines, and no medical, legal, or financial advice beyond general information.',
    'Each question must be a complete question of 6 to 14 words ending with a question mark, phrased like a person typing into a chat product.',
    'Answers name the concrete step, wording, or tradeoff, and mention the common mistake when there is one.',
    'Questions must not repeat each other or paraphrase another pair. Always answer with a single JSON object and nothing else.',
  ].join(' '),
};

// Workers AI models often write a perfectly good question and omit the final
// question mark. Adding it is a formatting repair, not a content change, so
// the pair can still be trained instead of being thrown away.
const QUESTION_START =
  /^(what|why|how|when|where|which|who|whose|should|can|could|do|does|did|is|are|was|were|will|would|must|may|might)\b/i;

function normalizePairs(pairs) {
  return (Array.isArray(pairs) ? pairs : []).map((pair) => {
    if (!pair || typeof pair !== 'object' || typeof pair.prompt !== 'string') return pair;
    const prompt = pair.prompt.trim();
    if (!/[?.!]$/.test(prompt) && QUESTION_START.test(prompt)) {
      return { ...pair, prompt: `${prompt}?` };
    }
    return pair;
  });
}

function parsePairs(content) {
  const cleaned = String(content).replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const candidates = [cleaned];
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end > start) candidates.push(cleaned.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      /* try the next shape */
    }
  }
  return null;
}

// Free-tier Gemini quota is per model, so each model keeps its own earliest
// next slot. Workers reserve a slot synchronously (JS is single-threaded), then
// wait, which paces the pool without a separate scheduler process.
const geminiNextAt = new Map();
function reserveGeminiModel(models, gap) {
  let best = models[0];
  for (const model of models) {
    if ((geminiNextAt.get(model) || 0) < (geminiNextAt.get(best) || 0)) best = model;
  }
  const at = geminiNextAt.get(best) || 0;
  geminiNextAt.set(best, Math.max(Date.now(), at) + gap);
  return { model: best, wait: Math.max(0, at - Date.now()) };
}

// Gemini reports the wait as RetryInfo.retryDelay, e.g. "15s".
function retryDelayMs(payload) {
  const info = (payload?.error?.details || []).find((detail) => detail?.retryDelay);
  const match = String(info?.retryDelay || '').match(/^(\d+(?:\.\d+)?)s$/);
  return match ? Math.ceil(Number(match[1]) * 1000) : 0;
}

async function callTeacher(instance, count) {
  const system = SYSTEM_PROMPTS[instance.domain];
  const domainLabel = DOMAINS[instance.domain].label;
  if (source === 'workers-ai') {
    const response = await fetch(`${teacher.base}/accounts/${accountId}/ai/run/${teacher.model}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: system },
          {
            role: 'user',
            content:
              `Write ${count} new question/answer pairs about "${instance.text}". ` +
              'Return JSON: {"pairs":[{"prompt":"...","answer":"..."}]}. ' +
              `Keep every pair in ${domainLabel}. Do not repeat a question or paraphrase another pair.`,
          },
        ],
        max_tokens: teacher.maxTokens,
        temperature: 0.8,
      }),
      signal: AbortSignal.timeout(180_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.success === false) {
      const detail = JSON.stringify(payload?.errors || payload?.error || {}).slice(0, 240);
      throw new Error(`workers ai returned ${response.status}: ${detail}`);
    }
    const spent = Number(payload?.result?.usage?.neurons) || 0;
    neurons += spent;
    // A response after UTC midnight is charged to the new day, not the file
    // this run started with.
    rollLedger();
    neuronsToday += spent;
    writeLedger();
    const raw = payload?.result?.response ?? payload?.result?.choices?.[0]?.message?.content ?? '';
    // Workers AI parses a valid JSON answer for us, so the payload can already
    // be an object instead of the string the other providers return.
    if (raw && typeof raw === 'object') {
      if (Array.isArray(raw.pairs)) return { pairs: raw.pairs, model: teacher.model };
      if (Array.isArray(raw.response?.pairs)) return { pairs: raw.response.pairs, model: teacher.model };
      return { pairs: [], model: teacher.model };
    }
    const parsed = parsePairs(raw);
    return { pairs: Array.isArray(parsed?.pairs) ? parsed.pairs : [], model: teacher.model };
  }

  if (source === 'gemini') {
    // generateContent takes a systemInstruction and a response_schema, so the
    // reply is already the JSON shape we want instead of prose to parse.
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [
        {
          role: 'user',
          parts: [
            {
              text:
                `Write ${count} new question/answer pairs about "${instance.text}". ` +
                'Return JSON: {"pairs":[{"prompt":"...","answer":"..."}]}. ' +
                `Keep every pair in ${domainLabel}. Do not repeat a question or paraphrase another pair.`,
            },
          ],
        },
      ],
      generationConfig: {
        response_mime_type: 'application/json',
        response_schema: {
          type: 'OBJECT',
          properties: {
            pairs: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: { prompt: { type: 'STRING' }, answer: { type: 'STRING' } },
                required: ['prompt', 'answer'],
              },
            },
          },
          required: ['pairs'],
        },
        maxOutputTokens: teacher.maxTokens,
        temperature: 0.9,
        // Without this the model spends most of the output budget thinking:
        // a 4-pair probe burned 1,646 thought tokens against 301 of answer.
        thinkingConfig: { thinkingBudget: 0 },
      },
    };
    // Free-tier quota is per model (5 requests/minute each, 15s retry delay),
    // not per project, so a pool of builds clears far more work than one. The
    // 3.8 build answered 503 on every attempt while 3.6 served normally.
    // Only builds verified to accept this exact body belong here: the 2.5
    // models return 404 for new keys, 3.5-flash-lite rejects thinkingBudget 0
    // with a 400, and 3.8-flash answers 503 under load.
    const models = (process.env.GEMINI_MODELS || 'gemini-3.6-flash,gemini-3.5-flash,gemini-3.1-flash-lite')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const gap = Math.max(2_000, numArg('gemini-gap', 13_000));
    const deadlineForBatch = Date.now() + 10 * 60_000;
    let lastError = null;
    while (Date.now() < deadlineForBatch) {
      // Every model parked a long way out means the daily allowances are spent;
      // the caller treats this as a quota stop instead of waiting ten minutes.
      const soonest = Math.min(...models.map((model) => geminiNextAt.get(model) || 0));
      if (soonest - Date.now() > 5 * 60_000) throw new Error('gemini daily quota reached on every model');
      const slot = reserveGeminiModel(models, gap);
      if (slot.wait > 0) await new Promise((resolve) => setTimeout(resolve, slot.wait));
      const response = await fetch(`${teacher.base}/models/${slot.model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180_000),
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 429) {
        const failure = (payload?.error?.details || []).find((detail) => detail?.violations);
        const violation = failure?.violations?.[0] || {};
        const quotaId = String(violation.quotaId || '');
        const description = String(violation.description || payload?.error?.message || '').slice(0, 200);
        if (/per\s*day/i.test(quotaId)) {
          // The model's daily allowance is spent; other models keep their own.
          geminiNextAt.set(slot.model, Date.now() + 3_600_000);
          lastError = new Error(`gemini daily quota on ${slot.model}: ${description}`);
          continue;
        }
        geminiNextAt.set(slot.model, Date.now() + (retryDelayMs(payload) || 15_000) + 1_000);
        lastError = new Error(`gemini ${slot.model} rate limited: ${description}`);
        continue;
      }
      if (!response.ok) {
        const detail = JSON.stringify(payload?.error?.message || payload).slice(0, 240);
        lastError = new Error(`gemini ${slot.model} returned ${response.status}: ${detail}`);
        if (response.status >= 500) {
          geminiNextAt.set(slot.model, Date.now() + 20_000);
          continue;
        }
        throw lastError;
      }
      const candidate = payload?.candidates?.[0];
      if (!candidate) {
        lastError = new Error(`gemini ${slot.model} returned no candidate`);
        continue;
      }
      if (candidate.finishReason === 'MAX_TOKENS') {
        lastError = new Error(`gemini ${slot.model} hit the output cap; lower --count`);
        continue;
      }
      const text = (candidate.content?.parts || [])
        .filter((part) => !part.thought)
        .map((part) => part.text || '')
        .join('');
      const parsed = parsePairs(text);
      return { pairs: Array.isArray(parsed?.pairs) ? parsed.pairs : [], model: slot.model };
    }
    throw lastError || new Error('gemini kept failing for ten minutes');
  }

  const response = await fetch(`${teacher.base}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
      'x-title': 'Kiln grow',
    },
    body: JSON.stringify({
      model: teacher.model,
      temperature: 0.9,
      max_tokens: teacher.maxTokens,
      messages: [
        { role: 'system', content: system },
        {
          role: 'user',
          content:
            `Write ${count} new question/answer pairs about "${instance.text}". ` +
            'Return JSON: {"pairs":[{"prompt":"...","answer":"..."}]}. ' +
            `Keep every pair in ${domainLabel}. Do not repeat a question or paraphrase another pair.`,
        },
      ],
    }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 240);
    throw new Error(`teacher returned ${response.status}: ${detail}`);
  }
  const payload = await response.json();
  const raw = payload?.choices?.[0]?.message?.content;
  const content = Array.isArray(raw) ? raw.map((part) => part?.text || '').join('') : raw;
  const parsed = parsePairs(content);
  return { pairs: Array.isArray(parsed?.pairs) ? parsed.pairs : [], model: teacher.model };
}

/* ── Run ──────────────────────────────────────────────────── */

fs.mkdirSync(STATE_DIR, { recursive: true });
let corpusSize = readCorpus().length;
if (localMode) {
  const pairs = [];
  for (const file of localFiles) {
    const body = JSON.parse(fs.readFileSync(path.resolve(ROOT, file), 'utf8'));
    for (const pair of Array.isArray(body) ? body : body?.pairs || []) pairs.push(pair);
  }
  const added = appendAccepted(pairs, authoredDomain);
  if (pairs.length - added) {
    const byReason = {};
    for (const reason of lastRejectReasons) byReason[reason] = (byReason[reason] || 0) + 1;
    const top = Object.entries(byReason).sort((left, right) => right[1] - left[1]).slice(0, 3);
    console.log(`  rejected ${pairs.length - added}: ${top.map(([reason, count]) => `${reason} x${count}`).join('; ')}`);
  }
  console.log(
    `${added} of ${pairs.length} authored pairs added${authoredDomain ? ` as ${authoredDomain}` : ''}: ` +
      `corpus ${corpusSize} -> ${readCorpus().length}`,
  );
  process.exit(0);
}

// Topic progress is shared across sources: a topic Nemotron already covered
// should not be re-taught by Workers AI just because its own state is new.
function allDoneTopics() {
  const done = {};
  try {
    for (const file of fs.readdirSync(STATE_DIR)) {
      if (!file.startsWith('grow-') || !file.endsWith('.json')) continue;
      try {
        const saved = JSON.parse(fs.readFileSync(path.join(STATE_DIR, file), 'utf8'));
        // Older state files recorded a provider failure as -1. A failed call is
        // not coverage: the topic still needs teaching.
        for (const [topic, count] of Object.entries(saved.done || {})) {
          if (Number(count) < 0) continue;
          done[topic] = Math.max(done[topic] ?? 0, Number(count) || 0);
        }
      } catch {
        /* one unreadable state file must not block the run */
      }
    }
  } catch {
    /* no state directory yet */
  }
  return done;
}

const instances = topicInstances();
const covered = { ...allDoneTopics() };
for (const [topic, count] of Object.entries(state.done)) {
  if (Number(count) < 0) continue;
  covered[topic] = Math.max(covered[topic] ?? 0, Number(count) || 0);
}
// A measurement run must see the same topics for every model, so it ignores
// the per-topic progress that a real run uses to avoid repeating work.
const queue = measure ? instances : instances.filter((topic) => covered[topic] === undefined);
console.log(
  `${teacher.label}: ${corpusSize} pairs now, target ${target}, ${queue.length}/${instances.length} instances left ` +
    `(${domains.join(', ')}), ${Math.min(concurrency, queue.length)} at a time` +
    (maxNeurons
      ? `, neuron budget ${maxNeurons}` +
        (ledgerFile
          ? ` (${daySpent().toFixed(1)} used today, ${Math.max(0, maxNeurons - daySpent()).toFixed(1)} left)`
          : '')
      : ''),
);

let added = 0;
let requests = 0;
let failures = 0;
let neurons = 0;
// A quota stop is not a crash: the caller (grow-all.mjs) uses it to decide
// which source to try next.
let quotaHit = false;
const measured = { returned: 0, accepted: 0, reasons: [] };
let stopped = false;
let cursor = 0;

function shouldStop() {
  if (stopped) return true;
  if (corpusSize >= target) return true;
  if (maxRequests && requests >= maxRequests) return true;
  // This has to stay after the request cap checks and must not be a
  // `return requests >= maxRequests` early return: measure mode used to
  // bypass the neuron budget that way.
  if (maxNeurons) {
    rollLedger();
    if (daySpent() >= maxNeurons) return true;
  }
  if (deadline && Date.now() > deadline) return true;
  return false;
}

async function worker() {
  while (!shouldStop()) {
    const index = cursor;
    cursor += 1;
    const instance = queue[index];
    if (!instance) return;

    const want = Math.max(2, Math.min(perRequest, target - corpusSize));
    requests += 1;
    try {
      const reply = await callTeacher(instance, want);
      const pairs = normalizePairs(reply.pairs);
      if (measure) {
        const preview = previewAccepted(pairs, reply.model);
        measured.returned += pairs.length;
        measured.accepted += preview.accepted;
        measured.reasons.push(...preview.reasons);
        console.log(
          `  ${pairs.length} returned, ${preview.accepted} accepted, ${neurons.toFixed(1)} neurons  ${instance.text}`,
        );
        state.requests += 1;
        continue;
      }
      const count = appendAccepted(pairs, instance.domain, reply.model);
      if (count) {
        corpusSize += count;
        added += count;
        state.added += count;
        console.log(`+${count}  ${corpusSize}/${target}  ${neurons.toFixed(0)} neurons  ${instance.text}`);
      } else if (pairs.length) {
        console.log(`  rejected all ${pairs.length}  ${instance.text}  (${lastRejectReasons[0] || 'no reason'})`);
      }
      // A call that returned nothing is not a verdict either; retry it later.
      if (pairs.length) state.done[instance.key] = count;
      state.requests += 1;
      if (Object.keys(state.done).length % 5 === 0) saveState();
    } catch (error) {
      failures += 1;
      console.log(`  ! ${error.message}  ${instance.text}`);
      // A provider error is not a verdict on the topic: leave it out of the
      // done map so tomorrow's run picks it up again.
      saveState();
      if (failures >= 12 && added === 0) {
        console.log('Twelve failures with nothing added; stopping so a bad key or quota does not spin.');
        stopped = true;
      }
                      if (/\b(402|429)\b|insufficient|quota|used up your daily/i.test(error.message)) {
            console.log('Provider is refusing or rate limiting; stopping.');
            stopped = true;
            quotaHit = true;
          }
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
  }
}

await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));
saveState();
writeLedger();

if (measure) {
  const perAccepted = measured.accepted ? neurons / measured.accepted : 0;
  const perReturned = measured.returned ? neurons / measured.returned : 0;
  const byReason = {};
  for (const reason of measured.reasons) byReason[reason] = (byReason[reason] || 0) + 1;
  console.log(
    `\nmeasure ${teacher.model}: ${requests} requests, ${measured.returned} returned, ` +
      `${measured.accepted} accepted, ${neurons.toFixed(1)} neurons, ` +
      `${perAccepted.toFixed(2)} neurons per accepted pair, ${perReturned.toFixed(2)} per returned pair.`,
  );
  if (maxNeurons && daySpent() >= maxNeurons) {
    console.log(`neuron budget of ${maxNeurons} reached at ${daySpent().toFixed(1)}; stopped there.`);
  }
  reportDailyBudget();
  const top = Object.entries(byReason).sort((left, right) => right[1] - left[1]).slice(0, 3);
  if (top.length) console.log(`rejections: ${top.map(([reason, count]) => `${reason} x${count}`).join('; ')}`);
} else {
  const perAccepted = added ? neurons / added : 0;
  console.log(
    `\n${source}: +${added} pairs this run, ${requests} requests, ${failures} failures, ` +
      `${neurons.toFixed(1)} neurons (${perAccepted.toFixed(2)} per accepted pair). ` +
      `model/corpus.json is now ${readCorpus().length} pairs.`,
  );
  if (maxNeurons && daySpent() >= maxNeurons) {
    console.log(`neuron budget of ${maxNeurons} reached at ${daySpent().toFixed(1)}; stopped there.`);
  }
  reportDailyBudget();
  console.log('Next: npm run train, then node scripts/embed-memory.mjs');
}
// Exit 3 means the provider is exhausted for now, so another source should run.
if (quotaHit) process.exitCode = 3;
