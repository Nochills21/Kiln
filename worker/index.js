import { hasExactPersonaExample } from './engine-core.js';
import { createRuntimeEngine } from './runtime-engine.js';
import templatesPayload from '../model/templates.js';
import { decodeMemoryVectors, normalizeQuery } from './embedding.js';
import { createTemplates } from './templates.js';
import { gateBuild } from './build-skills.js';
import { createApps } from './apps.js';
import { behaviorReply } from './behavior.js';
import { toolReply as localToolReply } from './tools.js';
import { insufficientReasoning, looksLikeMathQuestion, reasoningReply } from './reasoning.js';
import { combineReplies, createPlan, resolveFollowUp, splitPrompt } from './thinking.js';
import {
  FALLBACK_DAILY_LIMIT,
  FALLBACK_TIMEOUT_MS,
  eligibleFallback,
  fallbackEnabled,
  fallbackEvidence,
  fallbackGuard,
  fallbackReply,
} from './fallback.js';
import {
  PERSONALITY,
  appDone,
  buildFailedLine,
  buildIntro,
  missLineOffline,
  pageDone,
} from './personality.js';
import {
  accessUser,
  authCallback,
  authClaim,
  authLogout,
  authMe,
  authStart,
  deleteAccount,
  isOwner,
  ownerClaimed,
} from './auth.js';
import { harden, isAssetPath, methodNotAllowed, robots, serverError, sitemap } from './http.js';
import { health } from './health.js';
import { captureError } from './alerts.js';
import { ResearchError, answerResearch, researchConfigured, researchSources } from './research.js';
import {
  approvedPairs,
  deletePair,
  isMissingLearningSchema,
  isOptedIn,
  moderatePair,
  pairsByAuthor,
  pairCounts,
  pendingPairs,
  setOptIn,
  sharePair,
  sharedLearningAvailable,
} from './learning-store.js';

import {
  isMissingSitesSchema,
  listSites as listAccountSites,
  publishSite,
  readSite,
  siteDocument,
  sitesAvailable,
  unpublishSite,
} from './sites.js';

import { assetLinks } from './applinks.js';
import {
  generateWithLocalModel,
  localModelEnabled,
  localModelSettings,
  platformCanSpawn,
} from './local-model.js';

const pages = createTemplates(templatesPayload);
const apps = createApps();

let modelPromise = null;
let semanticPromise = null;

const modelAsset = (request, name) => new URL(`/model/${name}`, request.url).toString();

async function fetchModelAsset(env, request, name) {
  if (!env?.ASSETS) throw new Error('ASSETS binding is missing');
  const response = await env.ASSETS.fetch(new Request(modelAsset(request, name)));
  if (!response.ok) throw new Error(`${name} returned ${response.status}`);
  return response.json();
}

/**
 * The weights are the only asset needed to answer lexically. Build that small
 * engine first so a cold isolate can serve before the semantic index is ready.
 * The memory vectors are static assets, not script modules: bundling them put
 * the Worker over Cloudflare's gzip limit.
 */
async function loadModel(env, request) {
  if (!modelPromise) {
    modelPromise = (async () => {
      const weights = await fetchModelAsset(env, request, 'weights.json');
      const engine = createRuntimeEngine(weights);
      return { engine, weights, decodedMemory: null };
    })().catch((error) => {
      // A transient asset failure must not poison the isolate forever.
      modelPromise = null;
      semanticPromise = null;
      throw error;
    });
  }
  return modelPromise;
}

/**
 * Decode the semantic vectors after the first lexical answer, or on demand
 * when a lexical miss actually needs them. The lexical engine remains usable
 * if this fails; a later request retries the asset load.
 */
async function loadSemanticModel(env, request, model) {
  if (model.decodedMemory) return model;
  if (!semanticPromise) {
    semanticPromise = (async () => {
      const decodedMemory = decodeMemoryVectors(
        await fetchModelAsset(env, request, 'memory-vectors.json'),
      );
      if (!decodedMemory) throw new Error('memory vectors asset is invalid');
      // A stale vector file must not silently pair fewer vectors than memories:
      // the engine drops the index and answers lexically while the surface still
      // claims semantic search. Fail loudly, keep lexical answers, and retry the
      // asset on a later request.
      if (decodedMemory.docs !== model.weights.docs.length) {
        throw new Error(
          `memory vectors cover ${decodedMemory.docs} memories but weights have ${model.weights.docs.length}`,
        );
      }
      model.engine = createRuntimeEngine(model.weights, {
        memoryVectors: decodedMemory,
      });
      model.decodedMemory = decodedMemory;
      return model;
    })().catch((error) => {
      semanticPromise = null;
      throw error;
    });
  }
  return semanticPromise;
}

/** Start semantic work only after the first SSE answer has been queued. */
function warmSemanticAfterAnswer(env, request, model, embedding, ctx) {
  if (!embedding || model.decodedMemory || semanticPromise) return;
  const warm = () =>
    loadSemanticModel(env, request, model).catch((error) => {
      console.error('semantic model load failed:', error?.message || error);
    });
  if (!ctx?.waitUntil) return;
  // Keep the isolate alive after the response, but do not run a timer beside
  // local perf/test callers: a synchronous decode there would compete with
  // their query samples and is not how the deployed Worker schedules work.
  ctx.waitUntil(warm());
}

async function requireModel(env, request) {
  try {
    return { model: await loadModel(env, request) };
  } catch (error) {
    console.error('model asset load failed:', error?.message || error);
    return {
      error: json(
        { error: 'model_unavailable', message: 'The model assets are unavailable.' },
        503,
      ),
    };
  }
}

const DAILY_LIMIT = 80;
const RESEARCH_DAILY_LIMIT = 20;
const RESEARCH_PROXY_TIMEOUT_MS = 50_000;
// Reading official docs serially avoids origin rate limits; allow that path
// enough time to finish before the chat falls back to a local miss.
const AUTO_RESEARCH_TIMEOUT_MS = 20_000;
const AUTO_RESEARCH_MAX_SOURCES = 5;
const MAX_INPUT_CHARS = 20_000;
// One account cannot fill the owner's moderation queue with unique prompts.
const SHARE_DAILY_LIMIT = 40;
// Approved pairs change rarely; an isolate can reuse them for a minute.
// Keyed by database so one environment's pairs can never answer another's.
const SHARED_CACHE_MS = 60_000;
const sharedCache = new WeakMap();

function clearSharedCache(env) {
  if (env?.DB) sharedCache.delete(env.DB);
}
// Keep the typewriter cadence without making a short answer wait a second for
// its own text. At 6ms, a 60-token reply finishes about 0.7s sooner.
const PACING_MS = 6;
const buckets = new Map();

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });

/**
 * The largest request body the API will look at. Without a ceiling a single
 * request can hand the Worker megabytes to buffer and parse before any schema
 * check runs, and the CPU budget is shared with everyone else.
 */
const MAX_BODY_BYTES = 512 * 1024;

const payloadTooLarge = () =>
  json(
    {
      error: 'payload_too_large',
      message: `Request bodies are limited to ${MAX_BODY_BYTES / 1024} KB.`,
    },
    413,
  );

/**
 * Read a JSON body with the size ceiling enforced while streaming, so an
 * oversized request is dropped instead of buffered. A declared length that is
 * already too big is refused without reading anything.
 */
async function readJson(request, limit = MAX_BODY_BYTES) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > limit) return { error: payloadTooLarge() };
  if (!request.body) return { error: json({ error: 'bad_json' }, 400) };

  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return { error: payloadTooLarge() };
    }
    chunks.push(value);
  }

  try {
    const text = await new Response(new Blob(chunks)).text();
    return { value: JSON.parse(text) };
  } catch {
    return { error: json({ error: 'bad_json' }, 400) };
  }
}

/** Seconds until the daily limit resets, so a client backs off instead of retrying. */
function secondsUntilUtcMidnight() {
  const now = Date.now();
  const current = new Date(now);
  const midnight = Date.UTC(
    current.getUTCFullYear(),
    current.getUTCMonth(),
    current.getUTCDate() + 1,
  );
  return Math.max(60, Math.ceil((midnight - now) / 1000));
}

/**
 * A 429 as an API contract: the same error shape as every other refusal, plus
 * `retry-after`, because these limits are daily and a blind retry only wastes
 * the caller's attempts.
 */
export const rateLimited = (message) =>
  json({ error: 'rate_limited', message }, 429, {
    'retry-after': String(secondsUntilUtcMidnight()),
  });

/** A signed-in account is required away from a direct loopback request. */
function signInRequired() {
  return json({ error: 'sign_in_required', message: 'Sign in to use Kiln.' }, 401);
}

// Kiln's offline tutors. Both trained the model; neither answers a request.
const OFFLINE_TEACHERS = 'DeepSeek & Nemotron';

function clientKey(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip') || 'local';
}

/** Counts this isolate only; used when D1 is unbound or briefly failing. */
function allowedHere(key, day, limit) {
  const entry = buckets.get(key);
  if (!entry || entry.day !== day) {
    if (buckets.size > 5000) buckets.clear();
    buckets.set(key, { day, count: 1 });
    return true;
  }
  if (entry.count >= limit) return false;
  entry.count += 1;
  return true;
}

/** Yesterday's rows are tidiness, so one prune per isolate per day is enough. */
let lastPruneDay = '';
async function pruneRateLimits(db, day) {
  if (lastPruneDay === day) return;
  lastPruneDay = day;
  try {
    await db.prepare('DELETE FROM rate_limits WHERE day < ?').bind(day).run();
  } catch {
    // Sweeping old counters must never fail a request.
  }
}

/**
 * Keeps a public deployment from being hammered, and keeps the count across
 * isolates: the Map resets whenever Cloudflare recycles the Worker, so an
 * 80/day cap in memory is really 80 per isolate lifetime. The counter lives in
 * D1 and is shared by every isolate, which is what makes the cap a day.
 *
 * Answers are computed here: DeepSeek and Nemotron are offline teachers, never
 * request-time dependencies.
 */
export async function consumeDailyLimit(env, key, limit = DAILY_LIMIT) {
  const day = new Date().toISOString().slice(0, 10);
  const db = env?.DB;
  if (!db) return allowedHere(key, day, limit);
  try {
    const row = await db.prepare('SELECT day, count FROM rate_limits WHERE key = ?').bind(key).first();
    const today = row?.day === day;
    const count = Number(row?.count);
    // Refuse without writing: an over-limit caller retrying all day must not turn
    // into one database write per attempt.
    if (today && Number.isFinite(count) && count >= limit) return false;
    await db
      .prepare(
        `INSERT INTO rate_limits (key, day, count) VALUES (?, ?, 1)
         ON CONFLICT(key) DO UPDATE SET
           count = CASE
             WHEN rate_limits.day <> ? THEN 1
             WHEN rate_limits.count < ? THEN rate_limits.count + 1
             ELSE rate_limits.count
           END,
           day = excluded.day`,
      )
      .bind(key, day, day, limit)
      .run();
    if (!today) await pruneRateLimits(db, day);
    return true;
  } catch {
    // A database blip must not lock visitors out; this isolate still counts.
    return allowedHere(key, day, limit);
  }
}

function sameOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

function planText(plan) {
  return plan?.steps?.length
    ? `${buildIntro}\n\n${plan.summary}\n${plan.steps
        .map((step, index) => `${index + 1}. ${step}`)
        .join('\n')}\n\n`
    : '';
}

/** The reply shape shared by built pages and apps. */
export function builtReply({ text, via, html, template, plan, app = false, brief = '' }) {
  // Every build runs the three build skills before it is handed over, and the
  // ledger decides whether there is anything to hand over at all. A page that
  // still fails after the repair passes is not shipped: the reply says what
  // could not be built and carries no HTML, so the preview stays empty.
  const built = gateBuild({ html, brief });
  if (!built.ok) {
    const failure = built.failed.map((gate) => gate.id);
    const failureText = buildFailedLine(built.failed);
    return {
      mode: 'clarify',
      score: 1,
      via: 'behaviour',
      buildSkills: built.skills,
      buildFailure: failure,
      tokens: failureText.split(/\s+/).filter(Boolean),
      chunks: [failureText],
    };
  }
  return {
    mode: 'built',
    score: 1,
    via,
    page: built.html,
    pageTemplate: template,
    buildSkills: built.skills,
    ...(app ? { app: true } : {}),
    plan,
    tokens: text.split(/\s+/).filter(Boolean),
    chunks: [text],
  };
}

/**
 * A page shaped by the templates the teachers wrote, filled in from the brief.
 * It is complete on its own: the answer says so, and the page travels beside it
 * for the preview.
 */
function pageReply(page, brief = '') {
  return builtReply({
    text: `${planText(page.plan)}${pageDone(page)}`,
    via: 'template',
    html: page.html,
    template: page.name,
    plan: page.plan,
    brief,
  });
}

/**
 * A small working app, composed from the brief. It travels in the same page
 * slot as a built page so the preview and the transcript already know how to
 * render it.
 */
function appReply(app, brief = '') {
  return builtReply({
    text: `${planText(app.plan)}${appDone(app)}`,
    via: 'app',
    html: app.html,
    template: app.name,
    plan: app.plan,
    app: true,
    brief,
  });
}

function isLoopbackHost(host) {
  const name = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
  return name === 'localhost' || name === '::1' || name.endsWith('.localhost') || /^127\./.test(name);
}

/**
 * Base URL of the private browser service, or null when this deployment cannot
 * reach it. A loopback sidecar only exists on the machine running the Worker,
 * so a deployed Worker must treat it as absent instead of advertising or
 * forwarding to a dead address.
 */
function sidecarBase(env, request) {
  const raw = env?.BROWSER_SERVICE_URL;
  if (!raw) return null;
  let target;
  let origin;
  try {
    target = new URL(String(raw));
    origin = new URL(request.url);
  } catch {
    return null;
  }
  if (isLoopbackHost(target.hostname) && !isLoopbackHost(origin.hostname)) return null;
  return String(raw).replace(/\/+$/, '');
}

/**
 * Research is available when the private service is reachable or a provider is
 * keyed for this deployment. Both answer `/api/research/answer`.
 */
function researchAvailable(env, request) {
  return Boolean(sidecarBase(env, request)) || researchConfigured(env);
}

/**
 * Same-origin entry point for the preview Fix button. The browser service is
 * private; the Worker only forwards the structured failure and never runs
 * Chromium itself.
 */
async function previewTelemetryProxy(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const target = sidecarBase(env, request);
  if (!target) {
    return json(
      {
        error: 'browser_service_unavailable',
        message: 'BROWSER_SERVICE_URL is not configured for this deployment.',
      },
      503,
    );
  }

  let body;
  try {
    body = await request.text();
  } catch {
    return json({ error: 'bad_body' }, 400);
  }
  if (!body || body.length > 256_000) return json({ error: 'bad_body' }, 413);
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return json({ error: 'bad_json' }, 400);
    }
  } catch {
    return json({ error: 'bad_json' }, 400);
  }

  try {
    const response = await fetch(`${String(target).replace(/\/+$/, '')}/api/preview/telemetry`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(env?.BROWSER_SERVICE_TOKEN
          ? { authorization: `Bearer ${env.BROWSER_SERVICE_TOKEN}` }
          : {}),
      },
      body,
    });
    const text = await response.text();
    return new Response(text, {
      status: response.status,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  } catch {
    return json(
      {
        error: 'browser_service_unreachable',
        message: 'The private browser service did not respond.',
      },
      502,
    );
  }
}

async function fixProxy(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const target = sidecarBase(env, request);
  if (!target) {
    return json(
      {
        error: 'browser_service_unavailable',
        message: 'BROWSER_SERVICE_URL is not configured for this deployment.',
      },
      503,
    );
  }

  let body;
  try {
    body = await request.text();
  } catch {
    return json({ error: 'bad_body' }, 400);
  }
  if (!body || body.length > 1_000_000) return json({ error: 'bad_body' }, 413);
  try {
    JSON.parse(body);
  } catch {
    return json({ error: 'bad_json' }, 400);
  }

  try {
    const response = await fetch(`${String(target).replace(/\/+$/, '')}/api/fix`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(env?.BROWSER_SERVICE_TOKEN
          ? { authorization: `Bearer ${env.BROWSER_SERVICE_TOKEN}` }
          : {}),
      },
      body,
    });
    const text = await response.text();
    return new Response(text, {
      status: response.status,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  } catch {
    return json(
      {
        error: 'browser_service_unreachable',
        message: 'The private browser service did not respond.',
      },
      502,
    );
  }
}

/**
 * A local miss may use the private research service. This is deliberately
 * separate from the explicit research toggle: it only runs when the local
 * engine refused, it sends the question and nothing else, and it disables the
 * teacher so the public chat answer is still grounded in search evidence, not
 * a hosted model call.
 */
const RESEARCH_QUESTION =
  /^(?:so\s+|and\s+|but\s+)?(?:who|what|when|where|why|how|which|whose|whom|can|could|do|does|did|is|are|was|were|should|would|will|may|might|must|have|has|had)\b/i;
const RESEARCH_IMPERATIVE =
  /^(?:please\s+)?(?:explain|define|describe|compare|summari[sz]e|tell me about|teach me|find|look up|research|give me|show me)\b/i;
const RESEARCH_REQUEST =
  /\b(?:i\s+(?:need|want)\s+to\s+know|i(?:'d| would)\s+like\s+to\s+know|i(?:'m| am)\s+curious\s+about|i\s+wonder|can\s+you\s+tell\s+me|do\s+you\s+know)\b/i;
const RESEARCH_META =
  /\b(?:teach|show|tell)\s+you\s+something\b|\b(?:i\s+(?:need|want|have|got)\s+to|let\s+me|can\s+i|may\s+i)\s+(?:teach|show|tell)\s+you\b/i;
// Openings, acknowledgements and product/meta turns are conversational. They
// can miss the local corpus without being questions the web should answer.
// These match the whole message only: a greeting or acknowledgement can
// precede a real question ("Can you help me find the capital of Iceland?")
// and must not swallow it.
const RESEARCH_GREETING =
  /^(?:(?:hi|hello|hey|hiya|yo|sup|howdy)(?:\s+there)?|good\s+(?:morning|afternoon|evening)|how\s+are\s+you(?:\s+(?:doing|today|these\s+days|lately))*|(?:how's|hows)\s+it\s+going(?:\s+(?:today|lately))?|how\s+are\s+things|(?:what's|whats)\s+up(?:\s+(?:with\s+you|today))?|(?:what's|whats)\s+going\s+on|(?:what's|whats)\s+new|how\s+do\s+you\s+do|how\s+have\s+you\s+been|nice\s+to\s+meet\s+you|(?:good|great)\s+to\s+see\s+you|good\s+for\s+you|long\s+time\s+no\s+see|not\s+much|same\s+old)$/i;
const RESEARCH_ACKNOWLEDGEMENT =
  /^(?:(?:thanks|thank\s+you|thx|cheers)(?:\s+(?:a\s+lot|so\s+much|very\s+much|again))?(?:\s+for\s+(?:the|your)\s+(?:help|advice|answer|explanation|reply|response))?|(?:ok|okay)\s+(?:thanks|thank\s+you)|(?:sounds\s+(?:good|great|fine)|makes\s+sense|that\s+makes\s+sense|understood|i\s+see|fair\s+enough|no\s+problem|you're\s+welcome|never\s+mind|got\s+it|ok|okay|right|yes|yeah|yep|no|nope|sure|alright|all\s+right|cool|nice|great|perfect|awesome|good\s+job|well\s+done|nice\s+work|that's\s+(?:great|nice|cool))|(?:bye|goodbye|see\s+you(?:\s+(?:later|soon))?|good\s+night|goodnight))$/i;
const RESEARCH_META_QUERY =
  /^(?:who\s+are\s+you|what\s+are\s+you|what\s+is\s+kiln|tell\s+me\s+about\s+yourself|what\s+can\s+you\s+do|what\s+do\s+you\s+do|how\s+can\s+you\s+help|(?:can\s+you\s+)?help\s+me(?:\s+with\s+(?:this|that))?|what\s+should\s+i\s+do|make\s+(?:this|it|that)\s+better|improve\s+(?:this|it|that)|can\s+you\s+(?:build|make|create|design))$/i;
// An invitation to start work has no subject to look up. "what shall we build"
// begins with "what" but means "pick something", so it must not be sent to the
// web, where the phrase matches a company and a children's book. The pattern
// is whole-message so a topic still makes it a real question ("what can we
// build with Cloudflare Workers?" stays researchable).
const RESEARCH_PLANNING =
  /^(?:so\s+|ok(?:ay)?[,\s]+|alright[,\s]+|now[,\s]+)?(?:what\s+(?:shall|should|can|could|will|would)\s+(?:we|i|you)\s+(?:build|make|create|design|work\s+on|do|start|try|ship)|what\s+are\s+we\s+(?:building|making)|what\s+(?:do|would)\s+you\s+(?:want|like)\s+to\s+(?:build|make|create|design))\s*(?:today|next|now|first|again|together|here)?$/i;
// A bare noun phrase such as "capital of Iceland" is a legitimate lookup even
// without a question mark. Requiring a relationship word keeps random
// statements and one-word replies out of the research path.
const RESEARCH_NOUN_PHRASE =
  /^(?:(?:the|a|an)\s+)?[a-z][a-z0-9'-]*(?:\s+[a-z0-9'-]+){0,7}\s+(?:of|in|on|for|from|at|with|about|between)\s+[a-z0-9]/i;

/**
 * Automatic research is for information-seeking turns only. Small talk and
 * meta messages can miss the local corpus without becoming web queries.
 */
export function shouldResearch(prompt) {
  const text = String(prompt || '').trim();
  if (!text) return false;
  const plain = text
    .toLowerCase()
    .replace(/[!.?,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    RESEARCH_GREETING.test(plain) ||
    RESEARCH_ACKNOWLEDGEMENT.test(plain) ||
    RESEARCH_META_QUERY.test(plain) ||
    RESEARCH_PLANNING.test(plain)
  ) return false;
  if (RESEARCH_META.test(text)) return false;
  if (text.split(/\s+/).filter(Boolean).length < 2) return false;
  return (
    text.includes('?') ||
    RESEARCH_QUESTION.test(text) ||
    RESEARCH_IMPERATIVE.test(text) ||
    RESEARCH_REQUEST.test(text) ||
    RESEARCH_NOUN_PHRASE.test(plain)
  );
}

/** A research payload, reduced to the fields the chat path keeps. */
function researchForChatReply(data) {
  if (typeof data?.answer !== 'string' || !data.answer.trim()) {
    return { attempted: true, error: 'empty_research_answer' };
  }
  const citations = (Array.isArray(data.citations) ? data.citations : [])
    .filter((citation) => /^https?:\/\//i.test(String(citation?.url || '')))
    .slice(0, AUTO_RESEARCH_MAX_SOURCES)
    .map((citation) => ({
      index: Number(citation.index) || 0,
      title: String(citation.title || citation.url).slice(0, 200),
      url: String(citation.url),
    }));
  const references = (Array.isArray(data.references) ? data.references : [])
    .filter((reference) => typeof reference === 'string' && reference.trim())
    .slice(0, AUTO_RESEARCH_MAX_SOURCES)
    .map((reference) => reference.trim().slice(0, 600));
  return { attempted: true, answer: data.answer.trim(), citations, references };
}

async function researchForChat(query, request, env) {
  const target = sidecarBase(env, request);
  if (!target && !researchConfigured(env)) return { attempted: false };
  if (!(await consumeDailyLimit(env, `research:${clientKey(request)}`, RESEARCH_DAILY_LIMIT))) {
    return { attempted: true, error: 'rate_limited' };
  }
  // A deployed Worker cannot reach a loopback sidecar; it answers from its own
  // provider instead of reporting the web as tried and failing.
  if (!target) {
    try {
      return researchForChatReply(await answerResearch({ query, env }));
    } catch (error) {
      return { attempted: true, error: error?.code || 'research_unreachable' };
    }
  }

  const configuredTimeout = Number(env?.AUTO_RESEARCH_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(configuredTimeout) && configuredTimeout > 0
      ? Math.min(20_000, Math.max(1_000, Math.trunc(configuredTimeout)))
      : AUTO_RESEARCH_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${String(target).replace(/\/+$/, '')}/api/research/answer`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(env?.BROWSER_SERVICE_TOKEN
          ? { authorization: `Bearer ${env.BROWSER_SERVICE_TOKEN}` }
          : {}),
      },
      body: JSON.stringify({ query, allowTeacher: false }),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) return { attempted: true, error: `research_${response.status}` };
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { attempted: true, error: 'bad_research_response' };
    }
    return researchForChatReply(data);
  } catch {
    return { attempted: true, error: 'research_unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

async function fallbackForChat(query, reply, request, env) {
  const target = sidecarBase(env, request);
  if (!target) return { attempted: false };
  if (!(await consumeDailyLimit(env, `fallback:${clientKey(request)}`, FALLBACK_DAILY_LIMIT))) {
    return { attempted: true, error: 'rate_limited' };
  }
  const evidence = fallbackEvidence(reply);
  if (!evidence.length) return { attempted: false, error: 'no_evidence' };

  const configuredTimeout = Number(env?.FALLBACK_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(configuredTimeout) && configuredTimeout > 0
      ? Math.min(8_000, Math.max(10, Math.trunc(configuredTimeout)))
      : FALLBACK_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${String(target).replace(/\/+$/, '')}/api/fallback/answer`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(env?.BROWSER_SERVICE_TOKEN
          ? { authorization: `Bearer ${env.BROWSER_SERVICE_TOKEN}` }
          : {}),
      },
      body: JSON.stringify({ query, evidence }),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) return { attempted: true, error: `fallback_${response.status}` };
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { attempted: true, error: 'bad_fallback_response' };
    }
    if (typeof data?.answer !== 'string' || !data.answer.trim()) {
      return { attempted: true, error: 'fallback_insufficient' };
    }
    return {
      attempted: true,
      answer: data.answer.trim(),
      model: String(data.model || 'Qwen3-0.6B local').slice(0, 80),
      latencyMs: Number(data.latencyMs) || 0,
    };
  } catch {
    return { attempted: true, error: 'fallback_unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

function computedReply(tool) {
  const text = tool.answer;
  return {
    mode: 'computed',
    score: 1,
    teacher: null,
    model: 'local tool',
    source: null,
    via: 'tool',
    tool: tool.tool,
    tokens: text.split(/\s+/).filter(Boolean),
    chunks: [text],
    // The tool name and verified result are the public explanation. The
    // parser state and intermediate steps stay internal.
    why: {
      reasoning: {
        kind: 'deterministic',
        tool: tool.tool,
        verified: true,
        ...(tool.result !== undefined ? { result: tool.result } : {}),
        ...(tool.steps !== undefined ? { steps: tool.steps } : {}),
        ...(tool.premises !== undefined ? { premises: tool.premises } : {}),
        ...(tool.circular !== undefined ? { circular: tool.circular } : {}),
      },
    },
  };
}

function researchedReply(research, previous) {
  const text = research.answer;
  return {
    mode: 'researched',
    score: 1,
    teacher: null,
    model: 'web research',
    source: null,
    via: 'research',
    citations: research.citations,
    references: research.references,
    tokens: text.split(/\s+/).filter(Boolean),
    chunks: [text],
    why: previous.why,
  };
}

/**
 * The deployed research answer, used when no private service is reachable. The
 * same JSON shape comes back, so the client does not know which one answered.
 */
async function localResearchAnswer(query, env) {
  try {
    return json(await answerResearch({ query, env }));
  } catch (error) {
    if (error instanceof ResearchError) {
      return json({ error: error.code, message: error.message }, error.status);
    }
    return json(
      { error: 'research_unreachable', message: 'The research provider did not respond.' },
      502,
    );
  }
}

async function researchProxy(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const target = sidecarBase(env, request);
  if (!target && !researchConfigured(env)) {
    return json(
      {
        error: 'research_unavailable',
        message: 'Web research is not configured for this deployment.',
      },
      503,
    );
  }
  if (!(await consumeDailyLimit(env, `research:${clientKey(request)}`, RESEARCH_DAILY_LIMIT))) {
    return rateLimited('Daily research limit reached for this network.');
  }

  let body;
  try {
    body = await request.text();
  } catch {
    return json({ error: 'bad_body' }, 400);
  }
  if (!body || body.length > MAX_INPUT_CHARS) return json({ error: 'bad_body' }, 413);
  let query = '';
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed?.query !== 'string' || !parsed.query.trim()) {
      return json({ error: 'query_required' }, 400);
    }
    query = parsed.query;
  } catch {
    return json({ error: 'bad_json' }, 400);
  }

  if (!target) return localResearchAnswer(query, env);

  // Research is light by owner decision (2026-12-17): one search pass composed
  // from the fetched pages. The Worker forwards only the question, so a client
  // cannot ask the private service for an outside model to write the answer
  // or for larger source/document limits.
  const forwarded = JSON.stringify({ query, allowTeacher: false });

  let timedOut = false;
  const configuredTimeout = Number(env?.RESEARCH_PROXY_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(configuredTimeout) && configuredTimeout > 0
      ? Math.max(1, Math.trunc(configuredTimeout))
      : RESEARCH_PROXY_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetch(`${String(target).replace(/\/+$/, '')}/api/research/answer`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(env?.BROWSER_SERVICE_TOKEN
          ? { authorization: `Bearer ${env.BROWSER_SERVICE_TOKEN}` }
          : {}),
      },
      body: forwarded,
      signal: controller.signal,
    });
    const text = await response.text();
    return new Response(text, {
      status: response.status,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  } catch {
    if (timedOut) {
      return json(
        {
          error: 'research_timeout',
          message: 'Web research timed out while waiting for the private service. Try again.',
        },
        504,
      );
    }
    return json(
      {
        error: 'research_unreachable',
        message: 'The private research service did not respond.',
      },
      502,
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Device memories are optional retrieval documents supplied by the client.
 * They are never written to the Worker, D1 or KV; this only bounds what one
 * request may contribute to local scoring.
 */
function validDeviceMemory(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 4).flatMap((entry) => {
    const prompt = typeof entry?.prompt === 'string' ? entry.prompt.trim().slice(0, 400) : '';
    const answer = typeof entry?.answer === 'string' ? entry.answer.trim().slice(0, 2500) : '';
    const kind =
      entry?.kind === 'research' ? 'research' : entry?.kind === 'fact' ? 'fact' : null;
    return prompt && answer ? [{ prompt, answer, kind }] : [];
  });
}

/**
 * Turn a local kiln_model result into the same reply shape the SSE stream and
 * the client already understand. The generated text is the whole answer: no
 * retrieval prose is mixed in, and no teacher/offline credit is claimed.
 */
function localModelReply(result) {
  const text = String(result?.text || '').trim();
  if (!text) return null;
  return {
    mode: 'local-model',
    score: 1,
    teacher: null,
    model: result.model || 'kiln-local',
    source: null,
    via: 'local-model',
    tokens: text.split(/\s+/).filter(Boolean),
    chunks: [text],
  };
}

async function chat(request, env, ctx) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  // Deployed requests need a session; a direct loopback request gets the
  // local guest identity so `npm run dev` needs no account.
  const user = await accessUser(request, env);
  if (!user) return signInRequired();

  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const body = parsed.value;

  const messages = Array.isArray(body?.messages) ? body.messages : [];
  if (!messages.length) return json({ error: 'empty_conversation' }, 400);

  const characters = messages.reduce(
    (total, turn) => total + (typeof turn?.content === 'string' ? turn.content.length : 0),
    0,
  );
  if (characters > MAX_INPUT_CHARS) return json({ error: 'conversation_too_long' }, 413);
  if (!(await consumeDailyLimit(env, clientKey(request)))) {
    return rateLimited('Daily message limit reached for this network.');
  }

  const loaded = await requireModel(env, request);
  if (loaded.error) return loaded.error;
  const { engine, decodedMemory } = loaded.model;

  let embedding = decodedMemory
    ? normalizeQuery(body?.embedding, decodedMemory.dim)
    : null;
  // A brief for a page is built before the question engine is asked: the
  // engine answers questions, it does not write markup.
  const latest = [...messages].reverse().find((turn) => turn?.role === 'user' && typeof turn.content === 'string');
  // A follow-up that edits the page just built is decided first. "Add a FAQ
  // section" also reads as a brief for a business called FAQ, so matching first
  // would rebuild a one-section page and throw the rest away.
  const revised = pages ? pages.revise(messages) : null;
  // Exact local tools are not page briefs. A word problem can otherwise look
  // like a business description to the page matcher, which would hide the
  // computed answer behind a generated page. Conversely, a page brief that
  // mentions a price is not a calculation; explicit build language wins.
  const buildIntent =
    /\b(?:page|site|website|landing|app|dashboard|template|build|create|make|design|generate)\b/i.test(
      latest?.content || '',
    );
  const computed = buildIntent
    ? null
    : localToolReply(latest?.content) || reasoningReply(latest?.content);
  const mathQuestion = looksLikeMathQuestion(latest?.content);
  const built = !computed && !mathQuestion && !revised && pages ? pages.match(latest?.content || '') : null;
  // Apps are a separate shape from pages: a dashboard or a task list is not a
  // document with sections. Pages win first so "a website for my app" stays a
  // website request.
  const builtApp =
    !computed && !mathQuestion && !built && !revised && apps ? apps.match(latest?.content || '') : null;
  // An exact example from the training panel is a deliberate answer. It must
  // win over the built-in greeting/thanks replies for the same prompt.
  const persona = body?.persona;
  const deviceMemories = validDeviceMemory(body?.deviceMemory);
  const taught = hasExactPersonaExample(persona, latest?.content);
  // A short follow-up inherits the topic from the previous user turn. The
  // assistant's prose is never used as evidence, and an exact persona example
  // is always answered on its own.
  const followUp = !built && !builtApp && !revised && !taught ? resolveFollowUp(messages) : null;
  const query = followUp?.query || latest?.content || '';
  // Approved shared pairs are account-independent memories. They are read once
  // per isolate-minute, never trusted from the client, and merged into the same
  // scoring as the corpus.
  const shared = await sharedLearningPairs(env);
  const answerFor = (content = query, useEmbedding = content === query && !followUp, question = content) =>
    loaded.model.engine.createReply({
      messages: [{ role: 'user', content }],
      question,
      persona,
      device: deviceMemories,
      shared,
      embedding: useEmbedding ? embedding : null,
      temperature: Number.isFinite(body?.temperature) ? body.temperature : 0.7,
    });

  let parts = [];
  const partAnswer = (part) => {
    // A part of a multi-part turn can be an exact tool or reasoning task just
    // like a whole turn. Keep that path local and deterministic.
    const tool = localToolReply(part) || reasoningReply(part);
    return tool ? computedReply(tool) : answerFor(part, false);
  };
  const localAnswer = () => {
    // Retrieval may use the resolved follow-up query; the reply still reports
    // the user's latest turn verbatim.
    let next = answerFor(query, !followUp, latest?.content || query);
    if (parts.length >= 2) {
      // A part that misses locally should not erase a grounded answer to the
      // rest of the turn. The combined reply names the missing part.
      const combined = combineReplies(parts.map(partAnswer), { allowPartial: true });
      if (combined) next = combined;
    }
    return next;
  };
  let reply;
  let localModel = null;
  let researchAttempted = false;
  let fallbackAttempted = false;
  if (built) {
    reply = pageReply(built, latest?.content || query);
  } else if (builtApp) {
    reply = appReply(builtApp, latest?.content || query);
  } else if (revised) {
    reply = pageReply(revised, latest?.content || query);
  } else if (taught) {
    reply = answerFor(latest?.content);
  } else {
    const behaviour = computed ? null : behaviorReply(latest?.content);
    if (computed) {
      reply = computedReply(computed);
    } else if (behaviour) {
      reply = behaviour;
    } else {
      // A turn with independent questions can use more than one memory. A
      // follow-up is one resolved question, not a new multi-part turn.
      parts = followUp ? [] : splitPrompt(latest?.content);
      reply = localAnswer();
      // A lexical miss may still be a valid paraphrase. Wait for the deferred
      // vectors only when the lexical engine refused, so a cold known question
      // is not charged for semantic decoding.
      if (reply.mode === 'unknown' && !followUp && body?.embedding) {
        try {
          await loadSemanticModel(env, request, loaded.model);
        } catch (error) {
          console.error('semantic model load failed:', error?.message || error);
        }
        if (loaded.model.decodedMemory) {
          embedding = normalizeQuery(body.embedding, loaded.model.decodedMemory.dim);
          reply = localAnswer();
        }
      }
      // Opt-in local generation: when KILN_LOCAL_MODEL is on, answer normal
      // question turns with Kiln's own kiln_model checkpoint. The retrieval
      // reply above is kept as the fallback; a structured status explains
      // either path in the streamed metadata.
      if (localModelEnabled(env)) {
        const local = await generateWithLocalModel({ prompt: query }, env);
        const generated = local.ok ? localModelReply(local) : null;
        if (generated) {
          localModel = {
            enabled: true,
            used: true,
            model: generated.model,
            parameters: Number(local.parameters) || 0,
            step: Number(local.step) || 0,
            tokens: Number(local.stats?.tokens) || 0,
            meanLayersUsed: Number(local.stats?.mean_layers_used) || 0,
            depthFraction: Number(local.stats?.depth_fraction) || 0,
            latencyMs: Number(local.latencyMs) || 0,
          };
          reply = generated;
        } else {
          localModel = {
            enabled: true,
            used: false,
            reason: local.reason || 'generation_error',
            fallback: 'kiln-1-retrieval',
            message: String(local.message || 'The local model was unavailable.').slice(0, 300),
            latencyMs: Number(local.latencyMs) || 0,
          };
        }
      }
      // Only a genuine local miss escalates. Known questions never leave the
      // Worker. The private CPU fallback is tried only when the flag is on and
      // the nearest memory has enough overlap to ground an answer; a failure
      // falls through to the existing research and honest-miss paths.
      if (reply.mode === 'unknown' && sidecarBase(env, request) && shouldResearch(query)) {
        if (
          fallbackEnabled(env) &&
          eligibleFallback(reply) &&
          fallbackGuard(reply, query).allowed
        ) {
          fallbackAttempted = true;
          const fallback = await fallbackForChat(query, reply, request, env);
          if (fallback.answer) reply = fallbackReply(fallback, reply);
        }
        if (reply.mode === 'unknown') {
          researchAttempted = true;
          const research = await researchForChat(query, request, env);
          if (research.answer) reply = researchedReply(research, reply);
        }
      }
      // A miss that was never eligible for research must not claim the web was
      // tried; the default miss line mentions it.
      if (reply.mode === 'unknown' && !researchAttempted) {
        reply = { ...reply, answer: missLineOffline() };
      }
    }
  }
  if (reply.mode === 'unknown') {
    const insufficient = insufficientReasoning(latest?.content);
    if (insufficient) {
      reply.why = {
        ...(reply.why || {}),
        reasoning: {
          kind: 'insufficient-evidence',
          tool: insufficient.tool,
          reason: insufficient.reason,
          insufficient: true,
        },
      };
    }
  }
  reply.thinking = createPlan({
    page: Boolean(built || revised),
    app: Boolean(builtApp),
    taught,
    behaviour: reply.via === 'behaviour',
    reply,
    parts,
    followUp,
    synthesis: reply.synthesis || null,
    researchAvailable: researchAvailable(env, request),
    // What the deployment can actually search, for a client that paints the
    // toggle from this event instead of /api/status.
    researchWeb: Boolean(sidecarBase(env, request)) || Boolean(researchSources(env).web),
    researchPapers: Boolean(sidecarBase(env, request)) || Boolean(researchSources(env).literature),
    researchAttempted,
    fallbackAttempted,
  });

  const promptTokens = messages.reduce(
    (total, turn) => total + (typeof turn?.content === 'string' ? turn.content.split(/\s+/).length : 0),
    0,
  );

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      try {
        send({
          meta: {
            mode: reply.mode,
            score: reply.score,
            via: reply.via,
            teacher:
              reply.via === 'research' ||
              reply.via === 'fallback' ||
              reply.via === 'local-model'
                ? null
                : OFFLINE_TEACHERS,
            teacherModel:
              reply.via === 'research'
                ? 'web research'
                : reply.via === 'fallback'
                  ? 'local CPU fallback'
                  : reply.via === 'local-model'
                    ? 'Kiln local model'
                    : 'offline tutors',
            fallback:
              reply.via === 'fallback'
                ? {
                    model: reply.model || 'Qwen3-0.6B local',
                    latencyMs: Number(reply.fallbackLatencyMs) || 0,
                  }
                : null,
            template: reply.pageTemplate,
            skills: reply.buildSkills || null,
            buildFailure: reply.buildFailure || null,
            page: reply.page,
            app: Boolean(reply.app),
            plan: reply.plan,
            thinking: reply.thinking,
            why: reply.why,
            tool: reply.tool || null,
            composed: Boolean(reply.composed),
            partial: Boolean(reply.partial),
            missingParts: Array.isArray(reply.missingParts) ? reply.missingParts : [],
            deviceMemory: deviceMemories.length,
            synthesis: reply.synthesis || null,
            citations: Array.isArray(reply.citations) ? reply.citations : [],
            references: Array.isArray(reply.references) ? reply.references : [],
            context: followUp
              ? { previous: followUp.previous, anchor: followUp.anchor, query: followUp.query }
              : null,
            ...(localModel ? { localModel } : {}),
            ...publicModelInfo(engine.modelInfo()),
          },
        });
        for (const chunk of reply.chunks) {
          send({ text: chunk });
          await new Promise((resolve) => setTimeout(resolve, PACING_MS));
        }
        send({ usage: { prompt: promptTokens, completion: reply.tokens.length, total: promptTokens + reply.tokens.length } });
        send({ done: true });
        warmSemanticAfterAnswer(env, request, loaded.model, body?.embedding, ctx);
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}

/** Owner-only resources and training controls. Deployed hosts are closed. */
async function ownerRequest(request, env) {
  const user = await accessUser(request, env);
  if (!user) return false;
  if (isOwner(request, user, env)) return true;
  return ownerClaimed(request, user, env);
}

/**
 * Public model metadata. The teacher names and their pair split are corpus
 * provenance, which is a training resource: `/api/knowledge` hands it to the
 * owner, and no public response does.
 */
function publicModelInfo(info) {
  const { teachers, ...rest } = info;
  return rest;
}

function forbiddenResource() {
  return {
    error: 'forbidden',
    message: 'Training and model resources belong to the owner of this deployment.',
  };
}

async function sharedLearningPairs(env) {
  const db = env?.DB;
  if (!db) return [];
  const now = Date.now();
  const cached = sharedCache.get(db);
  if (cached && now - cached.at < SHARED_CACHE_MS) return cached.pairs;
  try {
    const pairs = await approvedPairs(db);
    sharedCache.set(db, { at: now, pairs });
    return pairs;
  } catch {
    return cached?.pairs || [];
  }
}

const unavailable = () =>
  json(
    {
      error: 'shared_learning_unavailable',
      message: 'Shared learning is not configured on this deployment.',
    },
    503,
  );

const schemaMissing = () =>
  json(
    {
      error: 'shared_learning_not_initialized',
      message:
        'The shared-learning tables are missing. Run `npm run db:local` (or apply worker/schema.sql) and retry.',
    },
    503,
  );

/** Turn a missing table into an actionable error instead of an uncaught 500. */
async function learningRoute(handler, request, env) {
  try {
    return await handler(request, env);
  } catch (error) {
    if (isMissingLearningSchema(error)) return schemaMissing();
    throw error;
  }
}

async function learningMe(request, env) {
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
  const user = await accessUser(request, env);
  // Owner status is checked for a signed session; an anonymous request gets
  // the 401 below. The moderation UI needs availability but no opt-in of its own.
  if (!user && !(await ownerRequest(request, env))) {
    return json({ error: 'sign_in_required' }, 401);
  }
  return json({
    available: sharedLearningAvailable(env),
    optedIn: user && env?.DB ? await isOptedIn(env.DB, user.sub) : false,
  });
}

async function learningOptIn(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const user = await accessUser(request, env);
  if (!user) return json({ error: 'sign_in_required' }, 401);
  if (!env?.DB) return unavailable();

  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const body = parsed.value;
  if (typeof body?.enabled !== 'boolean') return json({ error: 'enabled_required' }, 400);

  const optedIn = await setOptIn(env.DB, user, body.enabled);
  return json({ ok: true, optedIn });
}

async function learningShare(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const user = await accessUser(request, env);
  if (!user) return json({ error: 'sign_in_required' }, 401);
  if (!env?.DB) return unavailable();
  if (!(await consumeDailyLimit(env, `share:${user.sub}`, SHARE_DAILY_LIMIT))) {
    return rateLimited('Daily shared-pair limit reached.');
  }
  if (!(await isOptedIn(env.DB, user.sub))) return json({ error: 'not_opted_in' }, 409);

  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const body = parsed.value;
  const result = await sharePair(env.DB, {
    sub: user.sub,
    email: user.email,
    prompt: body?.prompt,
    answer: body?.answer,
  });
  if (result.error === 'pair_required') return json({ error: result.error }, 400);
  if (result.error === 'pair_too_long') return json({ error: result.error }, 413);
  if (result.error === 'not_self_contained') return json({ error: result.error }, 422);
  return json({ ok: true, status: result.status, id: result.id ?? null });
}

async function learningList(request, env) {
  const user = await accessUser(request, env);
  if (!user) return json({ error: 'sign_in_required' }, 401);
  if (!env?.DB) return unavailable();
  return json({ pairs: await pairsByAuthor(env.DB, user.sub) });
}

async function learningDelete(request, env) {
  const user = await accessUser(request, env);
  const owner = await ownerRequest(request, env);
  if (!user && !owner) return json({ error: 'sign_in_required' }, 401);
  if (!env?.DB) return unavailable();

  const id = new URL(request.url).searchParams.get('id');
  const result = await deletePair(env.DB, {
    id,
    sub: user?.sub,
    owner: Boolean(owner),
  });
  if (result.error === 'bad_id') return json({ error: result.error }, 400);
  if (result.error === 'not_found') return json({ error: result.error }, 404);
  // Withdrawing an approved pair must stop retrieval in this isolate at once.
  clearSharedCache(env);
  return json({ ok: true });
}

async function learningPending(request, env) {
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
  if (!(await ownerRequest(request, env))) return json(forbiddenResource(), 403);
  if (!env?.DB) return unavailable();
  const [pending, counts] = await Promise.all([pendingPairs(env.DB), pairCounts(env.DB)]);
  return json({ pending, counts });
}

async function learningModerate(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (!(await ownerRequest(request, env))) return json(forbiddenResource(), 403);
  if (!env?.DB) return unavailable();

  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const body = parsed.value;
  const result = await moderatePair(env.DB, {
    id: body?.id,
    decision: body?.decision,
    reviewer: 'owner',
  });
  if (result.error === 'bad_decision' || result.error === 'bad_id') {
    return json({ error: result.error }, 400);
  }
  if (result.error === 'not_pending') return json({ error: result.error }, 409);
  // The next chat request in this isolate must see the new decision.
  clearSharedCache(env);
  return json({ ok: true, status: result.status });
}

/* ── Published sites ─────────────────────────────────────── */

function sitesUnavailable() {
  return json(
    {
      error: 'sites_unavailable',
      message: 'Publishing needs the D1 database: apply worker/schema.sql, then deploy again.',
    },
    503,
  );
}

/** Every site mutation and listing is scoped to the signed-in account. */
async function sitesRoute(handler, request, env) {
  const user = await accessUser(request, env);
  if (!user) return signInRequired();
  if (!sitesAvailable(env)) return sitesUnavailable();
  try {
    return await handler(user, env);
  } catch (error) {
    // A deployment whose schema predates this feature is a configuration
    // problem, not a crash: say so instead of returning a generic 500.
    if (isMissingSitesSchema(error)) return sitesUnavailable();
    throw error;
  }
}

const PUBLISH_ERRORS = {
  html_required: ['Publishing needs the page HTML.', 400],
  site_too_large: ['That page is larger than 512 KB.', 413],
  too_many_sites: ['This account has reached its published-site limit.', 429],
  not_found: ['That site is not on this account.', 404],
  bad_id: ['That site id is not valid.', 400],
  slug_unavailable: ['Could not allocate a site address. Try again.', 503],
};

async function sitesList(user, env) {
  return json({ sites: await listAccountSites(env.DB, user.sub) });
}

async function sitesPublish(user, env, request) {
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const body = parsed.value;
  const result = await publishSite(env.DB, user.sub, {
    id: body?.id,
    title: body?.title,
    html: body?.html,
    // The build knows which template it used; that is a better title than none.
    fallbackTitle: body?.pageTemplate,
  });
  if (result.error) {
    const [message, status] = PUBLISH_ERRORS[result.error] || ['Could not publish that page.', 400];
    return json({ error: result.error, message }, status);
  }
  return json(
    { ok: true, site: result.site, url: new URL(`/s/${result.site.id}`, request.url).toString() },
    201,
  );
}

async function sitesUnpublish(user, env, id) {
  const result = await unpublishSite(env.DB, user.sub, id);
  if (result.error) {
    const [message, status] = PUBLISH_ERRORS[result.error] || ['Could not unpublish that site.', 400];
    return json({ error: result.error, message }, status);
  }
  return json({ ok: true });
}

/** The public document. There is no session check: that is what publishing is. */
async function sitesDocument(request, env, id) {
  if (!sitesAvailable(env)) return notFound(request, env);
  let site = null;
  try {
    site = await readSite(env.DB, id);
  } catch (error) {
    if (!isMissingSitesSchema(error)) throw error;
  }
  if (!site) return notFound(request, env);
  return siteDocument(site, request.method.toUpperCase());
}

async function handleRequest(request, env, ctx) {
    const { pathname } = new URL(request.url);

    // Cross-site requests may not change state. Safe methods are exempt, and
    // non-browser callers send no Origin (sameOrigin treats that as local).
    // This is the default for every API route, so a new mutation is covered
    // without remembering to call sameOrigin() in its handler.
    const method = request.method.toUpperCase();
    if (
      pathname.startsWith('/api/') &&
      method !== 'GET' &&
      method !== 'HEAD' &&
      method !== 'OPTIONS' &&
      !sameOrigin(request)
    ) {
      return json({ error: 'forbidden' }, 403);
    }

    // Public on purpose: a monitor has no session, and a check that needs one
    // could not tell "signed out" from "database gone".
    if (pathname === '/health') return health(request, env);

    if (pathname === '/api/auth/me') return authMe(request, env);
    if (pathname === '/api/auth/google/start') return authStart(request, env);
    if (pathname === '/api/auth/google/callback') return authCallback(request, env);
    if (pathname === '/api/auth/logout') return authLogout(request, env);
    if (pathname === '/api/auth/claim') return authClaim(request, env);
    if (pathname === '/api/account/delete') return deleteAccount(request, env);
    if (pathname === '/api/status') {
      const owner = await ownerRequest(request, env);
      const loaded = await requireModel(env, request);
      if (loaded.error) return loaded.error;
      const { engine, decodedMemory } = loaded.model;
      const status = {
        local: true,
        configured: true,
        semantic: Boolean(decodedMemory),
        research: researchAvailable(env, request),
        // What is actually connected, so the page can name it instead of
        // promising a web index a literature-only deployment does not have.
        researchWeb: Boolean(sidecarBase(env, request)) || Boolean(researchSources(env).web),
        researchPapers: Boolean(sidecarBase(env, request)) || Boolean(researchSources(env).literature),
        templates: pages?.size || 0,
        apps: apps?.size || 0,
        model: owner ? engine.modelInfo() : publicModelInfo(engine.modelInfo()),
        localModel: localModelEnabled(env)
          ? {
              enabled: true,
              platform: platformCanSpawn() ? 'node' : 'unsupported',
              maxTokens: localModelSettings(env).maxTokens,
              timeoutMs: localModelSettings(env).timeoutMs,
            }
          : { enabled: false },
      };
      // The personality and the corpus provenance are the trained voice, not
      // public metadata: no client reads either, and both are owner-only.
      if (owner) status.personality = PERSONALITY;
      return json(status);
    }
    if (pathname === '/api/knowledge') {
      if (!(await ownerRequest(request, env))) return json(forbiddenResource(), 403);
      const loaded = await requireModel(env, request);
      if (loaded.error) return loaded.error;
      return json(loaded.model.engine.knowledge());
    }
    if (pathname === '/api/memories') {
      if (!(await ownerRequest(request, env))) return json(forbiddenResource(), 403);
      const params = new URL(request.url).searchParams;
      const query = params.get('q') || '';
      const rawLimit = params.get('limit');
      // Number(null) is 0, which would cap the inspector at one memory.
      const limit = rawLimit === null || rawLimit === '' ? undefined : Number(rawLimit);
      const loaded = await requireModel(env, request);
      if (loaded.error) return loaded.error;
      return json(loaded.model.engine.searchMemories(query, limit));
    }
    if (
      pathname === '/api/fix' ||
      pathname === '/api/research/answer' ||
      pathname === '/api/preview/telemetry'
    ) {
      if (!(await accessUser(request, env))) return signInRequired();
      if (pathname === '/api/preview/telemetry') return previewTelemetryProxy(request, env);
      return pathname === '/api/fix' ? fixProxy(request, env) : researchProxy(request, env);
    }
    if (pathname === '/api/learning/me') return learningRoute(learningMe, request, env);
    if (pathname === '/api/learning/opt-in') return learningRoute(learningOptIn, request, env);
    if (pathname === '/api/learn') {
      if (method === 'GET') return learningRoute(learningList, request, env);
      if (method === 'POST') return learningRoute(learningShare, request, env);
      if (method === 'DELETE') return learningRoute(learningDelete, request, env);
      return json({ error: 'method_not_allowed' }, 405);
    }
    if (pathname === '/api/learning/pending') return learningRoute(learningPending, request, env);
    if (pathname === '/api/learning/moderate') return learningRoute(learningModerate, request, env);
    if (pathname === '/api/chat') return chat(request, env, ctx);
    if (pathname === '/api/sites') {
      if (method === 'GET') return sitesRoute(sitesList, request, env);
      if (method === 'POST') return sitesRoute((user, e) => sitesPublish(user, e, request), request, env);
      return json({ error: 'method_not_allowed' }, 405);
    }
    if (pathname.startsWith('/api/sites/')) {
      if (method !== 'DELETE') return json({ error: 'method_not_allowed' }, 405);
      const id = pathname.slice('/api/sites/'.length);
      return sitesRoute((user, e) => sitesUnpublish(user, e, id), request, env);
    }
    if (pathname.startsWith('/api/')) return json({ error: 'not_found' }, 404);

    // Crawler files are built from the origin that served them, so a deployment
    // on any domain advertises the right absolute URL.
    if (pathname === '/robots.txt' || pathname === '/sitemap.xml') {
      if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed();
      const origin = new URL(request.url).origin;
      return pathname === '/robots.txt' ? robots(origin) : sitemap(origin);
    }
    // Android proves the app belongs to this origin with this document. It is
    // public and cacheable, and a 404 simply means no app is verified yet.
    if (pathname === '/.well-known/assetlinks.json') {
      if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed();
      return assetLinks(request, env) || json({ error: 'not_found' }, 404);
    }
    // A published site is a public document with its own sandboxed policy, so
    // it is answered before the app's page gate and never needs a session.
    const sitePath = /^\/s\/([a-z0-9]{10,24})$/.exec(pathname);
    if (sitePath) {
      if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed();
      return sitesDocument(request, env, sitePath[1]);
    }
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed();

    // The marketing site is the front door; the app, including its sign-in
    // gate, lives at /app so a first visit never starts at a sign-in card.
    if ((method === 'GET' || method === 'HEAD') && env.ASSETS) {
      const page =
        pathname === '/' ? '/landing.html'
        : pathname === '/app' ? '/index.html'
        : pathname === '/home' || pathname === '/dashboard' || pathname === '/home.html'
          ? '/home.html'
        : pathname === '/settings' || pathname === '/settings.html' ? '/settings.html'
        : pathname === '/memories' || pathname === '/memories.html' ? '/memories.html'
        : pathname === '/privacy' || pathname === '/privacy.html' ? '/privacy.html'
        : pathname === '/terms' || pathname === '/terms.html' ? '/terms.html'
        : pathname === '/report' || pathname === '/report.html' ? '/report.html'
        : '';
      if (page) {
        // The marketing site and the app shell are public. Every other app
        // page needs a session; signed-out visitors see the studio gate. The
        // 404 document is not a page route: a direct request for /404.html is
        // an asset, and gating it only redirected people away from the page
        // that explains the miss.
        const legal =
          page === '/privacy.html' || page === '/terms.html' || page === '/report.html';
        const gated = page !== '/landing.html' && page !== '/index.html' && !legal;
        if (gated && !(await accessUser(request, env))) {
          return new Response(null, {
            status: 302,
            headers: { location: '/app', 'cache-control': 'no-store' },
          });
        }
        const asset = new URL(request.url);
        asset.pathname = page;
        return env.ASSETS.fetch(
          new Request(asset.toString(), { method, headers: request.headers }),
        );
      }
    }

    if (env.ASSETS) {
      const response = await env.ASSETS.fetch(request);
      if (response.status !== 404) return response;
    }

    return notFound(request, env);
}

/**
 * A real 404. Serving the landing page with a 200 for every unknown path hid
 * broken links from crawlers and returned HTML where a script or a favicon was
 * expected, so the fallback is gone and this is what a miss looks like.
 */
async function notFound(request, env) {
  const { pathname } = new URL(request.url);
  const plain = () =>
    new Response('Not found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    });
  if (isAssetPath(pathname) || !env?.ASSETS) return plain();

  const asset = new URL(request.url);
  asset.pathname = '/404.html';
  const page = await env.ASSETS.fetch(new Request(asset.toString(), { headers: request.headers }));
  if (!page.ok) return plain();

  return new Response(request.method === 'HEAD' ? null : page.body, {
    status: 404,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export default {
  async fetch(request, env, ctx) {
    try {
      const response = await harden(await handleRequest(request, env, ctx), request);
      // A route that caught its own failure and answered 5xx is still a
      // production failure, and used to be quieter than a thrown one. The
      // throttle in captureError keeps a repeating 503 to one alert per five
      // minutes.
      if (response.status >= 500) {
        await captureError({
          request,
          env,
          ctx,
          error: new Error(`route answered ${response.status}`),
          status: response.status,
        });
      }
      return response;
    } catch (error) {
      // The log keeps the detail; the reply must not. A thrown handler used to
      // surface as a platform error page with no product answer at all.
      const { pathname } = new URL(request.url);
      // One structured line for Workers Logs, and a webhook alert when the
      // deployment is configured with one, so a 500 in production is seen
      // rather than only stored.
      await captureError({ request, env, ctx, error, status: 500 });
      return harden(pathname.startsWith('/api/') ? json({ error: 'internal' }, 500) : serverError(), request);
    }
  },
};
