import http from 'node:http';
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { KilnMemory, enqueueFailure, libraryVersionsFromPackage } from './memory.js';
import { ResearchBrowser, ResearchUnavailableError, fetchCleanDocs, webSearch } from './internetResearch.js';
import {
  formatPaperCitation,
  resolveArticleAccess,
  searchResearchHits,
  searchResearchPapers,
} from './mcpResearch.js';
import { answerResearch, ResearchAnswerRequestError, ResearchTimeoutError } from './researchAnswer.js';
import { createNemotronTextCompleter } from './llm.js';
import { answerFallback, FallbackTimeoutError, FallbackUnavailableError } from './fallbackAnswer.js';
import { healthPayload } from './health.js';
import { QAToolSession, isQAToolName, validateQAToolArgs } from './qaTools.js';
import { runQAVerification } from './qaRunner.js';
import { runUIVerification, shutdownUIBrowser } from './uiRunner.js';
import { visionConfig } from './visualCritic.js';
import type { FixRequest, QADiagnostic } from './types.js';

/**
 * Private HTTP boundary for the browser layers. Bind it to loopback and put it
 * behind the app's reverse proxy in production. It is deliberately not part of
 * the Cloudflare Worker bundle: Workers cannot run Playwright or SQLite files.
 */

const JSON_LIMIT = 1_000_000;
const SESSION_IDLE_MS = 2 * 60_000;
const TELEMETRY_MAX_SESSIONS = 16;
const TELEMETRY_MAX_EVENTS = 240;
const TELEMETRY_MAX_BATCH = 25;
const TELEMETRY_EVENT_MAX_CHARS = 12_000;
const TELEMETRY_IDLE_MS = 10 * 60_000;
const DEFAULT_TELEMETRY_SESSION = 'workspace';

const memory = new KilnMemory();
const researchBrowser = new ResearchBrowser();
const researchCompleter = createNemotronTextCompleter();
const sessions = new Map<string, { session: QAToolSession; lastUsed: number }>();

// Preview events arrive from the browser pane in small batches. The service is
// a bounded transit buffer, not a second receiver: the agent drains it into the
// authoritative createPreviewTelemetry ring. A slow or absent agent therefore
// costs a fixed amount of memory instead of growing without limit.
interface TelemetryEntry {
  seq: number;
  event: Record<string, unknown>;
}
interface TelemetrySession {
  events: TelemetryEntry[];
  cursor: number;
  dropped: number;
  lastUsed: number;
}
const telemetrySessions = new Map<string, TelemetrySession>();

function allowedOrigins(): Set<string> {
  return new Set(
    (process.env.KILN_APP_ORIGINS || 'http://127.0.0.1:8787,http://localhost:8787')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
}

function previewOrigins(): Set<string> {
  return new Set(
    (process.env.KILN_PREVIEW_ORIGINS || 'http://127.0.0.1:8787,http://localhost:8787')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
}

function cors(request: IncomingMessage, response: ServerResponse): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  if (!allowedOrigins().has(origin)) return false;
  response.setHeader('access-control-allow-origin', origin);
  response.setHeader('vary', 'origin');
  response.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  response.setHeader('access-control-allow-headers', 'content-type,authorization');
  return true;
}

function authorized(request: IncomingMessage): boolean {
  const token = process.env.KILN_SERVICE_TOKEN;
  if (!token) return true;
  const header = request.headers.authorization || '';
  return header === `Bearer ${token}`;
}

function telemetrySessionId(value: unknown): string {
  const id = typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_TELEMETRY_SESSION;
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error('sessionId is invalid');
  return id;
}

function telemetrySession(id: string): TelemetrySession {
  const existing = telemetrySessions.get(id);
  if (existing) return existing;
  if (telemetrySessions.size >= TELEMETRY_MAX_SESSIONS) {
    let oldest: string | null = null;
    for (const [candidate, entry] of telemetrySessions) {
      if (oldest === null || entry.lastUsed < (telemetrySessions.get(oldest)?.lastUsed || 0)) {
        oldest = candidate;
      }
    }
    if (oldest) telemetrySessions.delete(oldest);
  }
  const created: TelemetrySession = { events: [], cursor: 0, dropped: 0, lastUsed: Date.now() };
  telemetrySessions.set(id, created);
  return created;
}

function appendTelemetry(session: TelemetrySession, events: unknown): number {
  if (!Array.isArray(events)) return 0;
  let accepted = 0;
  for (const value of events.slice(0, TELEMETRY_MAX_BATCH)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    let serialized: string;
    try {
      serialized = JSON.stringify(value);
    } catch {
      continue;
    }
    if (!serialized || serialized.length > TELEMETRY_EVENT_MAX_CHARS) continue;
    session.cursor += 1;
    session.events.push({ seq: session.cursor, event: value as Record<string, unknown> });
    while (session.events.length > TELEMETRY_MAX_EVENTS) {
      session.events.shift();
      session.dropped += 1;
    }
    accepted += 1;
  }
  session.lastUsed = Date.now();
  return accepted;
}

function send(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  response.end(payload);
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  let total = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.byteLength;
    if (total > JSON_LIMIT) throw new Error('request body too large');
    chunks.push(buffer);
  }
  if (!chunks.length) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('body must be an object');
  return parsed as Record<string, unknown>;
}

function requirePreviewUrl(value: unknown): string {
  if (typeof value !== 'string') throw new Error('previewUrl is required');
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('previewUrl is invalid');
  }
  if (!previewOrigins().has(parsed.origin)) {
    throw new Error('previewUrl origin is not in KILN_PREVIEW_ORIGINS');
  }
  return parsed.toString();
}

function diagnosticsFromFix(error: Record<string, unknown>): QADiagnostic[] {
  return [
    {
      stage: 'runtime',
      code: String(error.type || 'RUNTIME_EXCEPTION'),
      message: String(error.message || 'preview error'),
      stack: error.stack ? String(error.stack) : undefined,
      url: error.url ? String(error.url) : undefined,
      status: typeof error.status === 'number' ? error.status : undefined,
    },
  ];
}

async function forwardFix(payload: FixRequest): Promise<boolean> {
  const webhook = process.env.KILN_FIX_WEBHOOK;
  if (!webhook) return false;
  try {
    const response = await fetch(webhook, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(process.env.KILN_FIX_WEBHOOK_TOKEN
          ? { authorization: `Bearer ${process.env.KILN_FIX_WEBHOOK_TOKEN}` }
          : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url || '/', `http://${request.headers.host || '127.0.0.1'}`);
  if (request.method === 'OPTIONS') {
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === 'GET' && url.pathname === '/health') {
    send(
      response,
      200,
      healthPayload({
        memory: memory.count(),
        previewOrigins: [...previewOrigins()],
      }),
    );
    return;
  }
  if (request.method === 'GET' && url.pathname === '/health/ui') {
    send(response, 200, {
      service: 'kiln-ui-qa',
      browser: process.env.KILN_BROWSER_CHANNEL || 'chrome',
      headed: process.env.KILN_QA_HEADED === '1',
      visualCritic: Boolean(visionConfig()),
      artifactDir: process.env.KILN_UI_ARTIFACT_DIR || null,
      viewports: ['desktop', 'tablet', 'mobile'],
    });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/api/preview/telemetry') {
    if (!authorized(request)) {
      send(response, 401, { error: 'unauthorized' });
      return;
    }
    let id: string;
    try {
      id = telemetrySessionId(url.searchParams.get('sessionId'));
    } catch (error) {
      send(response, 400, { error: 'bad_session', message: error instanceof Error ? error.message : String(error) });
      return;
    }
    const after = Math.max(0, Math.trunc(Number(url.searchParams.get('after')) || 0));
    const session = telemetrySessions.get(id);
    const events = session
      ? session.events.filter((entry) => entry.seq > after).map((entry) => entry.event)
      : [];
    send(response, 200, {
      sessionId: id,
      cursor: session?.cursor || 0,
      dropped: session?.dropped || 0,
      events,
    });
    return;
  }

  if (request.method !== 'POST') {
    send(response, 405, { error: 'method_not_allowed' });
    return;
  }
  if (!authorized(request)) {
    send(response, 401, { error: 'unauthorized' });
    return;
  }

  let body: Record<string, unknown>;
  try {
    body = await readJson(request);
  } catch (error) {
    send(response, 400, { error: 'bad_json', message: error instanceof Error ? error.message : String(error) });
    return;
  }

  if (url.pathname === '/api/preview/telemetry') {
    let id: string;
    try {
      id = telemetrySessionId(body.sessionId);
    } catch (error) {
      send(response, 400, { error: 'bad_session', message: error instanceof Error ? error.message : String(error) });
      return;
    }
    const session = telemetrySession(id);
    const accepted = appendTelemetry(session, body.events);
    send(response, 202, {
      ok: true,
      sessionId: id,
      accepted,
      cursor: session.cursor,
      dropped: session.dropped,
    });
    return;
  }

  if (url.pathname === '/api/fix') {
    const error = body.error;
    if (!error || typeof error !== 'object' || Array.isArray(error)) {
      send(response, 400, { error: 'error_payload_required' });
      return;
    }
    const fix: FixRequest = {
      error: error as FixRequest['error'],
      route: String(body.route || (error as Record<string, unknown>).route || '/'),
      brief: typeof body.brief === 'string' ? body.brief.slice(0, 4_000) : undefined,
      projectId: typeof body.projectId === 'string' ? body.projectId.slice(0, 200) : undefined,
    };
    const queued = enqueueFailure({
      brief: fix.brief || 'Preview runtime failure',
      route: fix.route,
      diagnostics: diagnosticsFromFix(error as Record<string, unknown>),
      libraryVersions: libraryVersionsFromPackage(),
      stack: (error as Record<string, unknown>).stack
        ? String((error as Record<string, unknown>).stack)
        : undefined,
      error: fix.error,
    });
    const forwarded = await forwardFix(fix);
    send(response, 202, { queued: true, id: queued.id, forwarded });
    return;
  }

  if (url.pathname === '/api/qa/verify') {
    const previewUrl = requirePreviewUrl(body.previewUrl);
    const report = await runQAVerification({ previewUrl });
    send(response, 200, report);
    return;
  }

  if (url.pathname === '/api/qa/ui') {
    try {
      const previewUrl = requirePreviewUrl(body.previewUrl);
      const viewports: Array<
        string | { id: string; width: number; height: number; isMobile: boolean; hasTouch: boolean }
      > | undefined = Array.isArray(body.viewports)
        ? body.viewports.slice(0, 4).map((entry) => {
            if (typeof entry === 'string') return entry;
            if (!entry || typeof entry !== 'object') throw new Error('invalid viewport');
            const value = entry as Record<string, unknown>;
            return {
              id: String(value.id || ''),
              width: Number(value.width),
              height: Number(value.height),
              isMobile: value.isMobile === true,
              hasTouch: value.hasTouch === true,
            };
          })
        : undefined;
      const routes = Array.isArray(body.routes)
        ? body.routes.filter((entry): entry is string => typeof entry === 'string').slice(0, 8)
        : undefined;
      const report = await runUIVerification({
        previewUrl,
        viewports,
        routes,
        interactionLimit: Number.isInteger(body.interactionLimit)
          ? Number(body.interactionLimit)
          : 6,
        qualityThreshold: Number.isFinite(Number(body.qualityThreshold))
          ? Number(body.qualityThreshold)
          : 7,
        maxMajor: Number.isInteger(body.maxMajor) ? Number(body.maxMajor) : 1,
        headed: body.headed === true || process.env.KILN_QA_HEADED === '1',
        design:
          body.design && typeof body.design === 'object' && !Array.isArray(body.design)
            ? (body.design as Record<string, unknown>)
            : null,
      });
      send(response, 200, report);
    } catch (error) {
      send(response, 400, {
        error: 'ui_qa_request_invalid',
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (url.pathname === '/api/qa/tool') {
    const tool = String(body.tool || '');
    if (!isQAToolName(tool)) {
      send(response, 400, { error: 'unknown_qa_tool' });
      return;
    }
    const args = validateQAToolArgs(tool, body.args);
    let sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
    let entry = sessionId ? sessions.get(sessionId) : undefined;
    if (!entry) {
      if (tool !== 'qa_open_route') {
        send(response, 400, { error: 'session_required', message: 'Call qa_open_route first.' });
        return;
      }
      const previewUrl = requirePreviewUrl(body.previewUrl);
      sessionId = crypto.randomUUID();
      entry = { session: new QAToolSession(previewUrl), lastUsed: Date.now() };
      sessions.set(sessionId, entry);
    }
    entry.lastUsed = Date.now();
    const result = await entry.session.execute(tool, args);
    send(response, 200, { sessionId, ...result });
    return;
  }

  if (url.pathname === '/api/fallback/answer') {
    try {
      const answer = await answerFallback(String(body.query || ''), body.evidence);
      send(response, 200, answer);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof FallbackTimeoutError) {
        send(response, 504, { error: 'fallback_timeout', message });
      } else if (error instanceof FallbackUnavailableError) {
        send(response, 503, { error: 'fallback_unavailable', message });
      } else {
        console.error('[kiln-browser] fallback answer failed', error);
        send(response, 500, { error: 'fallback_failed', message: 'The local fallback could not answer.' });
      }
    }
    return;
  }

  if (url.pathname === '/api/research/answer') {
    try {
      const answer = await answerResearch(
        String(body.query || ''),
        {
          search: (query, options) => webSearch(query, options),
          searchPapers: process.env.KILN_RESEARCH_MCP_URL
            ? (query, options) => searchResearchHits(query, options?.limit ?? 2)
            : undefined,
          resolveAccess: process.env.KILN_RESEARCH_MCP_URL
            ? (record) => resolveArticleAccess(record)
            : undefined,
          formatCitation: process.env.KILN_RESEARCH_MCP_URL
            ? (record, style) => formatPaperCitation(record, style)
            : undefined,
          fetchDocs: (url, options) => fetchCleanDocs(url, options),
          complete: researchCompleter || undefined,
        },
        {
          maxResults: Number(body.maxResults) || undefined,
          maxDocs: body.maxDocs === undefined ? undefined : Number(body.maxDocs),
          // Opt-in: an outside model writes a research answer only when the
          // caller asks for it. The Worker never does (light research).
          allowTeacher: body.allowTeacher === true,
        },
      );
      send(response, 200, answer);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof ResearchTimeoutError) {
        send(response, 504, {
          error: 'research_timeout',
          message: 'Web research took too long to finish. Try a narrower question or retry.',
        });
      } else if (error instanceof ResearchUnavailableError) {
        send(response, 503, { error: 'research_unavailable', message });
      } else if (error instanceof ResearchAnswerRequestError) {
        send(response, 400, { error: 'bad_research_query', message });
      } else {
        console.error('[kiln-browser] research answer failed', error);
        send(response, 500, { error: 'research_failed', message: 'Research could not be completed.' });
      }
    }
    return;
  }

  if (url.pathname === '/api/research/search') {
    try {
      const results = await webSearch(String(body.query || ''), {
        domainFilter: typeof body.domainFilter === 'string' ? body.domainFilter : undefined,
        limit: Number(body.limit) || 5,
      });
      send(response, 200, { results });
    } catch (error) {
      // A provider that is blocked or misconfigured is unavailable, not a
      // crash, and the reason is the only useful part of the reply.
      send(response, error instanceof ResearchUnavailableError ? 503 : 500, {
        error: 'research_unavailable',
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (url.pathname === '/api/research/papers') {
    try {
      const results = await searchResearchPapers(
        String(body.query || ''),
        Number(body.limit) || 5,
      );
      send(response, 200, { results, source: 'cyresearch' });
    } catch (error) {
      send(response, 503, {
        error: 'research_unavailable',
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (url.pathname === '/api/research/fetch') {
    const doc = await fetchCleanDocs(String(body.url || ''), { maxTokens: Number(body.maxTokens) || 4_000 });
    send(response, 200, doc);
    return;
  }

  if (url.pathname === '/api/research/browse') {
    const result = await researchBrowser.browse(
      String(body.url || ''),
      Array.isArray(body.steps) ? body.steps.slice(0, 8) : [],
    );
    send(response, 200, result);
    return;
  }

  if (url.pathname === '/api/memory/recall') {
    const matches = memory.recall({
      signature: String(body.signature || ''),
      libraryVersions:
        body.libraryVersions && typeof body.libraryVersions === 'object'
          ? (body.libraryVersions as Record<string, string>)
          : {},
      text: typeof body.text === 'string' ? body.text.slice(0, 4_000) : '',
      limit: Number(body.limit) || 3,
    });
    send(response, 200, { matches });
    return;
  }

  send(response, 404, { error: 'not_found' });
}

const server = http.createServer((request, response) => {
  if (shuttingDown) {
    send(response, 503, { error: 'shutting_down' });
    return;
  }
  if (!cors(request, response)) {
    send(response, 403, { error: 'origin_not_allowed' });
    return;
  }
  const task = route(request, response).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[kiln-browser]', error);
    if (!response.headersSent) send(response, 500, { error: 'internal_error', message });
    else response.end();
  });
  track(task);
});

const cleanup = setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of sessions) {
    if (now - entry.lastUsed < SESSION_IDLE_MS) continue;
    sessions.delete(id);
    void entry.session.close();
  }
  for (const [id, entry] of telemetrySessions) {
    if (now - entry.lastUsed >= TELEMETRY_IDLE_MS) telemetrySessions.delete(id);
  }
}, 30_000);
cleanup.unref();

let shuttingDown = false;
let shutdownPromise: Promise<void> | null = null;
const inFlight = new Set<Promise<unknown>>();

function track(task: Promise<unknown>): void {
  inFlight.add(task);
  void task.finally(() => inFlight.delete(task));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

async function shutdown(): Promise<void> {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    shuttingDown = true;
    clearInterval(cleanup);

    // Stop accepting new work, but let an active verification finish before the
    // browser and HTTP socket are torn down. The cap keeps a stuck run bounded.
    const closed = new Promise<void>((resolve) => {
      server.close(() => resolve());
    }).catch(() => {});
    server.closeIdleConnections?.();
    await Promise.race([Promise.allSettled([...inFlight]), wait(10_000)]);

    await Promise.all([...sessions.values()].map((entry) => entry.session.close()));
    sessions.clear();
    telemetrySessions.clear();
    await researchBrowser.close();
    await shutdownUIBrowser();
    memory.close();
    const closedGracefully = await Promise.race([closed.then(() => true), wait(2_000).then(() => false)]);
    if (!closedGracefully) {
      server.closeAllConnections?.();
      await Promise.race([closed, wait(500)]);
    }
  })();
  return shutdownPromise;
}

function handleSignal(): void {
  void shutdown()
    .then(() => process.exit(0))
    .catch((error) => {
      console.error('[kiln-browser] shutdown failed', error);
      process.exit(1);
    });
}

process.on('SIGINT', handleSignal);
process.on('SIGTERM', handleSignal);

const configuredPort = process.env.KILN_BROWSER_PORT;
// Port 0 asks the OS for an atomic ephemeral port; this is useful for isolated tests.
const port = configuredPort === '0' ? 0 : Number(configuredPort) || 8790;
const host = process.env.KILN_BROWSER_HOST || '127.0.0.1';
server.listen(port, host, () => {
  console.log(`[kiln-browser] listening on http://${host}:${port}`);
});

export { server, shutdown };
