/**
 * Kiln Worker: public site and signed-in app, local chat through the Kiln
 * runtime, deterministic page/app builder, auth, shared learning and sites.
 *
 * There is no hosted model fallback. Normal chat turns stream from the user's
 * loopback Kiln runtime (Qwen3-14B-Base + Kiln adaptation); when it is not
 * running the API answers 503 model_unavailable with install steps.
 */

import templatesPayload from './templates-data.js';
import { createTemplates } from './templates.js';
import { gateBuild } from './build-skills.js';
import { createApps } from './apps.js';
import {
  KILN_PERSONALITY,
  PERSONALITY_VERSION,
  appDone,
  buildFailedLine,
  buildIntro,
  buildSystemPrompt,
  pageDone,
} from '../intelligence/personality.mjs';
import { budgetFor } from '../runtime/budgets.mjs';
import {
  buildConversation,
  contextCharsForBudget,
  latestUserMessage,
  sanitizeTurns,
} from '../intelligence/conversation.mjs';
import { checkRuntime, resolveRuntimeConfig, streamRuntimeChat } from '../runtime/client.mjs';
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

const pages = createTemplates(templatesPayload);
const apps = createApps();

const DAILY_LIMIT = 80;
const RESEARCH_DAILY_LIMIT = 20;
const RESEARCH_PROXY_TIMEOUT_MS = 50_000;
const MAX_INPUT_CHARS = 20_000;
const SHARE_DAILY_LIMIT = 40;
const AUDIO_DAILY_LIMIT = 40;
const AUDIO_TIMEOUT_MS = 90_000;
const MAX_AUDIO_UPLOAD_BYTES = 20 * 1024 * 1024;
const AUDIO_OFFLINE_MESSAGE =
  'Local speech service is not running. Install whisper.cpp and Piper, then run "npm run audio:serve". Text chat keeps working.';
const PACING_MS = 6;
const MAX_BODY_BYTES = 512 * 1024;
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

const payloadTooLarge = () =>
  json({ error: 'payload_too_large', message: `Request bodies are limited to ${MAX_BODY_BYTES / 1024} KB.` }, 413);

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
    return { value: JSON.parse(await new Response(new Blob(chunks)).text()) };
  } catch {
    return { error: json({ error: 'bad_json' }, 400) };
  }
}

function secondsUntilUtcMidnight() {
  const now = Date.now();
  const current = new Date(now);
  const midnight = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate() + 1);
  return Math.max(60, Math.ceil((midnight - now) / 1000));
}

export const rateLimited = (message) =>
  json({ error: 'rate_limited', message }, 429, { 'retry-after': String(secondsUntilUtcMidnight()) });

function signInRequired() {
  return json({ error: 'sign_in_required', message: 'Sign in to use Kiln.' }, 401);
}

function clientKey(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip') || 'local';
}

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

export async function consumeDailyLimit(env, key, limit = DAILY_LIMIT) {
  const day = new Date().toISOString().slice(0, 10);
  const db = env?.DB;
  if (!db) return allowedHere(key, day, limit);
  try {
    const row = await db.prepare('SELECT day, count FROM rate_limits WHERE key = ?').bind(key).first();
    const today = row?.day === day;
    const count = Number(row?.count);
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
    ? `${buildIntro}\n\n${plan.summary}\n${plan.steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}\n\n`
    : '';
}

/** The reply shape shared by built pages and apps. */
export function builtReply({ text, via, html, template, plan, app = false, brief = '' }) {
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

function researchAvailable(env, request) {
  return Boolean(sidecarBase(env, request)) || researchConfigured(env);
}

async function previewTelemetryProxy(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const target = sidecarBase(env, request);
  if (!target) {
    return json(
      { error: 'browser_service_unavailable', message: 'BROWSER_SERVICE_URL is not configured for this deployment.' },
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
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return json({ error: 'bad_json' }, 400);
  } catch {
    return json({ error: 'bad_json' }, 400);
  }
  return forwardToSidecar({ target, env, path: '/api/preview/telemetry', body });
}

async function fixProxy(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const target = sidecarBase(env, request);
  if (!target) {
    return json(
      { error: 'browser_service_unavailable', message: 'BROWSER_SERVICE_URL is not configured for this deployment.' },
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
  return forwardToSidecar({ target, env, path: '/api/fix', body });
}

async function forwardToSidecar({ target, env, path, body, signal }) {
  try {
    const response = await fetch(`${String(target).replace(/\/+$/, '')}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(env?.BROWSER_SERVICE_TOKEN ? { authorization: `Bearer ${env.BROWSER_SERVICE_TOKEN}` } : {}),
      },
      body,
      ...(signal ? { signal } : {}),
    });
    const text = await response.text();
    return new Response(text, {
      status: response.status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
  } catch {
    return json(
      { error: 'browser_service_unreachable', message: 'The private browser service did not respond.' },
      502,
    );
  }
}

async function localResearchAnswer(query, env) {
  try {
    return json(await answerResearch({ query, env }));
  } catch (error) {
    if (error instanceof ResearchError) {
      return json({ error: error.code, message: error.message }, error.status);
    }
    return json({ error: 'research_unreachable', message: 'The research provider did not respond.' }, 502);
  }
}

async function researchProxy(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const target = sidecarBase(env, request);
  if (!target && !researchConfigured(env)) {
    return json(
      { error: 'research_unavailable', message: 'Web research is not configured for this deployment.' },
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
        ...(env?.BROWSER_SERVICE_TOKEN ? { authorization: `Bearer ${env.BROWSER_SERVICE_TOKEN}` } : {}),
      },
      body: forwarded,
      signal: controller.signal,
    });
    const text = await response.text();
    return new Response(text, {
      status: response.status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
  } catch {
    if (timedOut) {
      return json(
        { error: 'research_timeout', message: 'Web research timed out while waiting for the private service. Try again.' },
        504,
      );
    }
    return json(
      { error: 'research_unreachable', message: 'The private research service did not respond.' },
      502,
    );
  } finally {
    clearTimeout(timer);
  }
}

function customInstructions(body) {
  const raw = body?.persona?.instructions;
  return typeof raw === 'string' ? raw.trim().slice(0, 2000) : '';
}

function responseMode(text) {
  if (/\b(?:build|create|website|web app|landing page|component|repository|refactor)\b/i.test(text) && /```|\b(?:code|file|app|website)\b/i.test(text)) {
    return 'build';
  }
  if (/```|\b(?:function|class|code|bug|debug|typescript|javascript|python|sql)\b/i.test(text)) return 'code';
  return 'chat';
}

const REPLY_MODES = new Set(['chat', 'build', 'code', 'reason']);

function selectedMode(requested, text) {
  return typeof requested === 'string' && REPLY_MODES.has(requested) ? requested : responseMode(text);
}

function audioBase(env) {
  const raw = String(env?.KILN_AUDIO_URL || 'http://127.0.0.1:18081').trim().replace(/\/$/, '');
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1'].includes(host)) return raw;
  } catch {
    // fall through
  }
  return null;
}

function audioHeaders(env) {
  const token = String(env?.KILN_AUDIO_TOKEN || '').trim();
  return token ? { 'x-kiln-audio-token': token } : {};
}

async function relayAudioJson(response) {
  const text = await response.text();
  try {
    return json(JSON.parse(text), response.status);
  } catch {
    return json({ error: 'audio_failed', message: 'Speech service returned an invalid response.' }, 502);
  }
}

async function audioStatusRoute(request, env) {
  if (request.method !== 'GET') return methodNotAllowed();
  const user = await accessUser(request, env);
  if (!user) return signInRequired();
  const base = audioBase(env);
  const offline = {
    available: false,
    stt: { ok: false },
    tts: { ok: false },
    localOnly: true,
    error: base ? 'audio_unreachable' : 'invalid_audio_url',
    message: base ? AUDIO_OFFLINE_MESSAGE : 'KILN_AUDIO_URL must be a loopback http address.',
  };
  if (!base) return json(offline);
  try {
    const response = await fetch(`${base}/health`, {
      headers: audioHeaders(env),
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) return json(offline);
    const value = await response.json();
    return json({ ...value, localOnly: true });
  } catch {
    return json(offline);
  }
}

async function audioProxy(request, env, kind) {
  if (request.method !== 'POST') return methodNotAllowed();
  const user = await accessUser(request, env);
  if (!user) return signInRequired();
  const base = audioBase(env);
  if (!base) return json({ error: 'audio_unreachable', message: AUDIO_OFFLINE_MESSAGE }, 503);
  if (!(await consumeDailyLimit(env, `audio:${user.sub}`, AUDIO_DAILY_LIMIT))) {
    return rateLimited('Daily speech limit reached.');
  }
  const offline = () => json({ error: 'audio_unreachable', message: AUDIO_OFFLINE_MESSAGE }, 503);
  try {
    if (kind === 'transcribe') {
      const declared = Number(request.headers.get('content-length') || 0);
      if (declared > MAX_AUDIO_UPLOAD_BYTES) {
        return json({ error: 'too_large', message: 'Audio upload is larger than 20 MB.' }, 413);
      }
      const raw = await request.arrayBuffer();
      if (raw.byteLength === 0) return json({ error: 'invalid_wav', message: 'Send WAV audio bytes.' }, 400);
      if (raw.byteLength > MAX_AUDIO_UPLOAD_BYTES) {
        return json({ error: 'too_large', message: 'Audio upload is larger than 20 MB.' }, 413);
      }
      const requested = String(request.headers.get('x-kiln-language') || 'auto').toLowerCase();
      const language = requested === 'auto' || /^[a-z]{2}$/.test(requested) ? requested : 'auto';
      const response = await fetch(`${base}/transcribe`, {
        method: 'POST',
        headers: { 'content-type': 'audio/wav', 'x-kiln-language': language, ...audioHeaders(env) },
        body: raw,
        signal: AbortSignal.timeout(AUDIO_TIMEOUT_MS),
      });
      return relayAudioJson(response);
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'bad_json', message: 'Request body must be JSON.' }, 400);
    }
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text) return json({ error: 'invalid_text', message: 'Text to speak is empty.' }, 400);
    if (text.length > 2000) {
      return json({ error: 'invalid_text', message: 'Text to speak is limited to 2000 characters.' }, 400);
    }
    const language = /^[a-z]{2}$/.test(String(body?.language || '')) ? body.language : 'en';
    const response = await fetch(`${base}/speak`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...audioHeaders(env) },
      body: JSON.stringify({ text, language }),
      signal: AbortSignal.timeout(AUDIO_TIMEOUT_MS),
    });
    if (!response.ok) return relayAudioJson(response);
    return new Response(await response.arrayBuffer(), {
      status: 200,
      headers: {
        'content-type': response.headers.get('content-type') || 'audio/wav',
        'cache-control': 'no-store',
        'x-kiln-voice': response.headers.get('x-kiln-voice') || '',
      },
    });
  } catch (error) {
    if (error?.name === 'TimeoutError') {
      return json({ error: 'audio_timeout', message: 'Speech service timed out.' }, 504);
    }
    return offline();
  }
}

async function chat(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const user = await accessUser(request, env);
  if (!user) return signInRequired();

  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const body = parsed.value;

  const rawMessages = Array.isArray(body?.messages) ? body.messages : [];
  if (!rawMessages.length) return json({ error: 'empty_conversation' }, 400);
  const characters = rawMessages.reduce((total, turn) => total + (typeof turn?.content === 'string' ? turn.content.length : 0), 0);
  if (characters > MAX_INPUT_CHARS) return json({ error: 'conversation_too_long' }, 413);
  if (!(await consumeDailyLimit(env, clientKey(request)))) {
    return rateLimited('Daily message limit reached for this network.');
  }

  const clean = sanitizeTurns(rawMessages);
  const latest = latestUserMessage(clean);
  if (!latest) return json({ error: 'empty_conversation' }, 400);

  const revised = pages ? pages.revise(clean) : null;
  const built = !revised && pages ? pages.match(latest.content) : null;
  const builtApp = !revised && !built && apps ? apps.match(latest.content) : null;

  let reply = null;
  if (revised) reply = pageReply(revised, latest.content);
  else if (built) reply = pageReply(built, latest.content);
  else if (builtApp) reply = appReply(builtApp, latest.content);

  if (reply) {
    return streamReply(reply, env);
  }

  const runtime = await checkRuntime(env);
  if (!runtime.ok) {
    return json(
      { error: runtime.error || 'model_unavailable', message: runtime.message || 'Kiln local model is unavailable.' },
      503,
    );
  }

  let config;
  try {
    config = resolveRuntimeConfig(env);
  } catch (error) {
    return json({ error: error.code || 'invalid_endpoint', message: error.message }, 503);
  }

  const budget = budgetFor(clean, env);
  const conversation = buildConversation(clean, {
    systemPrompt: buildSystemPrompt({ mode: selectedMode(body?.mode, latest.content), customInstructions: customInstructions(body) }),
    maxChars: contextCharsForBudget(budget.contextTokens),
  });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      try {
        send({
          meta: {
            mode: 'chat',
            score: 1,
            via: 'runtime',
            teacher: null,
            teacherModel: 'Kiln local model',
            model: config.model,
            runtime: { baseUrl: config.baseUrl, model: config.model },
            personality: PERSONALITY_VERSION,
            budget,
            page: null,
            app: false,
            why: null,
            deviceMemory: 0,
            thinking: null,
            composed: false,
            synthesis: null,
            citations: [],
            references: [],
            context: null,
          },
        });
        let sent = 0;
        for await (const chunk of streamRuntimeChat({
          messages: conversation,
          env,
          maxTokens: budget.maxTokens,
          temperature: budget.temperature,
          signal: request.signal,
        })) {
          if (chunk.type === 'text' && chunk.text) {
            sent += chunk.text.length;
            send({ text: chunk.text });
          } else if (chunk.type === 'usage' && chunk.usage) {
            send({ usage: chunk.usage });
          }
        }
        if (!sent) send({ text: 'The local model returned an empty reply. Try again.' });
        send({ done: true });
      } catch (error) {
        send({ error: error?.code || 'runtime_error', message: error?.message || 'The local model stopped.' });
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

function streamReply(reply, env) {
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
            teacher: null,
            teacherModel: 'Kiln page builder',
            template: reply.pageTemplate,
            skills: reply.buildSkills || null,
            buildFailure: reply.buildFailure || null,
            page: reply.page,
            app: Boolean(reply.app),
            plan: reply.plan,
            pageTemplate: reply.pageTemplate,
          },
        });
        for (const chunk of reply.chunks) {
          send({ text: chunk });
          await new Promise((resolve) => setTimeout(resolve, PACING_MS));
        }
        send({ done: true });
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

/** Owner-only resources. Deployed hosts are closed. */
async function ownerRequest(request, env) {
  const user = await accessUser(request, env);
  if (!user) return false;
  if (isOwner(request, user, env)) return true;
  return ownerClaimed(request, user, env);
}

function forbiddenResource() {
  return json({ error: 'forbidden', message: 'Training and model resources belong to the owner of this deployment.' }, 403);
}

const unavailable = () =>
  json({ error: 'shared_learning_unavailable', message: 'Shared learning is not configured on this deployment.' }, 503);

const schemaMissing = () =>
  json(
    {
      error: 'shared_learning_not_initialized',
      message: 'The shared-learning tables are missing. Run `npm run db:local` (or apply worker/schema.sql) and retry.',
    },
    503,
  );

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
  if (!user && !(await ownerRequest(request, env))) return json({ error: 'sign_in_required' }, 401);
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
  const result = await deletePair(env.DB, { id, sub: user?.sub, owner: Boolean(owner) });
  if (result.error === 'bad_id') return json({ error: result.error }, 400);
  if (result.error === 'not_found') return json({ error: result.error }, 404);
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
  const result = await moderatePair(env.DB, { id: body?.id, decision: body?.decision, reviewer: 'owner' });
  if (result.error === 'bad_decision' || result.error === 'bad_id') return json({ error: result.error }, 400);
  if (result.error === 'not_pending') return json({ error: result.error }, 409);
  return json({ ok: true, status: result.status });
}

/* ── Published sites ─────────────────────────────────────── */

function sitesUnavailable() {
  return json(
    { error: 'sites_unavailable', message: 'Publishing needs the D1 database: apply worker/schema.sql, then deploy again.' },
    503,
  );
}

async function sitesRoute(handler, request, env) {
  const user = await accessUser(request, env);
  if (!user) return signInRequired();
  if (!sitesAvailable(env)) return sitesUnavailable();
  try {
    return await handler(user, env);
  } catch (error) {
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

  if (pathname === '/health') return health(request, env);

  if (pathname === '/api/auth/me') return authMe(request, env);
  if (pathname === '/api/auth/google/start') return authStart(request, env);
  if (pathname === '/api/auth/google/callback') return authCallback(request, env);
  if (pathname === '/api/auth/logout') return authLogout(request, env);
  if (pathname === '/api/auth/claim') return authClaim(request, env);
  if (pathname === '/api/account/delete') return deleteAccount(request, env);
  if (pathname === '/api/status') {
    const owner = await ownerRequest(request, env);
    const runtime = await checkRuntime(env);
    const status = {
      local: true,
      runtime: {
        ok: runtime.ok,
        baseUrl: runtime.baseUrl || null,
        model: runtime.model || null,
        error: runtime.error || null,
        message: runtime.ok ? null : runtime.message,
      },
      research: researchAvailable(env, request),
      researchWeb: Boolean(sidecarBase(env, request)) || Boolean(researchSources(env).web),
      researchPapers: Boolean(sidecarBase(env, request)) || Boolean(researchSources(env).literature),
      templates: pages?.size || 0,
      apps: apps?.size || 0,
      model: {
        name: 'Kiln',
        base: 'Qwen3-14B-Base',
        baseLicense: 'Apache-2.0',
        personality: PERSONALITY_VERSION,
      },
    };
    if (owner) status.personality = KILN_PERSONALITY;
    return json(status);
  }
  if (pathname === '/api/fix' || pathname === '/api/research/answer' || pathname === '/api/preview/telemetry') {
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
  if (pathname === '/api/audio/status') return audioStatusRoute(request, env);
  if (pathname === '/api/audio/transcribe') return audioProxy(request, env, 'transcribe');
  if (pathname === '/api/audio/speak') return audioProxy(request, env, 'speak');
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

  if (pathname === '/robots.txt' || pathname === '/sitemap.xml') {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed();
    const origin = new URL(request.url).origin;
    return pathname === '/robots.txt' ? robots(origin) : sitemap(origin);
  }
  const sitePath = /^\/s\/([a-z0-9]{10,24})$/.exec(pathname);
  if (sitePath) {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed();
    return sitesDocument(request, env, sitePath[1]);
  }
  if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed();

  if ((method === 'GET' || method === 'HEAD') && env.ASSETS) {
    const page =
      pathname === '/' ? '/landing.html'
      : pathname === '/app' ? '/index.html'
      : pathname === '/home' || pathname === '/dashboard' || pathname === '/home.html' ? '/home.html'
      : pathname === '/settings' || pathname === '/settings.html' ? '/settings.html'
      : pathname === '/memories' || pathname === '/memories.html' ? '/memories.html'
      : pathname === '/privacy' || pathname === '/privacy.html' ? '/privacy.html'
      : pathname === '/terms' || pathname === '/terms.html' ? '/terms.html'
      : pathname === '/report' || pathname === '/report.html' ? '/report.html'
      : '';
    if (page) {
      const legal = page === '/privacy.html' || page === '/terms.html' || page === '/report.html';
      const gated = page !== '/landing.html' && page !== '/index.html' && !legal;
      if (gated && !(await accessUser(request, env))) {
        return new Response(null, { status: 302, headers: { location: '/app', 'cache-control': 'no-store' } });
      }
      const asset = new URL(request.url);
      asset.pathname = page;
      return env.ASSETS.fetch(new Request(asset.toString(), { method, headers: request.headers }));
    }
  }

  if (env.ASSETS) {
    const response = await env.ASSETS.fetch(request);
    if (response.status !== 404) return response;
  }
  return notFound(request, env);
}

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
      if (response.status >= 500) {
        await captureError({ request, env, ctx, error: new Error(`route answered ${response.status}`), status: response.status });
      }
      return response;
    } catch (error) {
      const { pathname } = new URL(request.url);
      await captureError({ request, env, ctx, error, status: 500 });
      return harden(pathname.startsWith('/api/') ? json({ error: 'internal' }, 500) : serverError(), request);
    }
  },
};
