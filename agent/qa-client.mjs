/**
 * Client for the private Node browser service.
 *
 * The Worker never imports this file. The agent host uses it to run the QA
 * gate, expose qa_* tools to DeepSeek, and feed the teacher queue. All calls
 * stay on the configured loopback service.
 */

import { createPreviewTelemetry } from './brain/preview-telemetry.mjs';
import { defectsFromUIReport, gateUIDefects, normalizeUIDefects } from './brain/ui-defects.mjs';

const DEFAULT_BASE = 'http://127.0.0.1:8790';

function baseUrl(value) {
  return (value || process.env.KILN_BROWSER_URL || DEFAULT_BASE).replace(/\/+$/, '');
}

function token() {
  return process.env.KILN_SERVICE_TOKEN || '';
}

async function request(base, path, { method = 'POST', body, timeoutMs = 120_000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token() ? { authorization: `Bearer ${token()}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.message || data.error || `browser service returned ${response.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export function createBrowserServiceClient(options = {}) {
  const base = baseUrl(options.baseUrl);
  return {
    base,
    async health() {
      return request(base, '/health', { method: 'GET', timeoutMs: 5_000 });
    },
    async verifyPreview(previewUrl) {
      return request(base, '/api/qa/verify', { body: { previewUrl } });
    },
    async verifyUI({
      previewUrl,
      viewports,
      routes,
      interactionLimit,
      qualityThreshold,
      maxMajor,
      headed = false,
      design = null,
      timeoutMs = 180_000,
    } = {}) {
      return request(base, '/api/qa/ui', {
        body: {
          previewUrl,
          viewports,
          routes,
          interactionLimit,
          qualityThreshold,
          maxMajor,
          headed: headed === true,
          design,
        },
        timeoutMs,
      });
    },
    async runQaTool({ sessionId, previewUrl, tool, args }) {
      return request(base, '/api/qa/tool', {
        body: { sessionId, previewUrl, tool, args },
      });
    },
    async recallMemory({ signature, libraryVersions = {}, text = '', limit = 3 }) {
      const data = await request(base, '/api/memory/recall', {
        body: { signature, libraryVersions, text, limit },
      });
      return data.matches || [];
    },
    async queueFix({ error, route, brief }) {
      return request(base, '/api/fix', { body: { error, route, brief } });
    },
    async search(query, domainFilter) {
      return request(base, '/api/research/search', { body: { query, domainFilter } });
    },
    async fetchDocs(url) {
      return request(base, '/api/research/fetch', { body: { url } });
    },
    async readPreviewTelemetry({ sessionId = 'workspace', after = 0 } = {}) {
      const query = new URLSearchParams({ sessionId, after: String(after) });
      return request(base, `/api/preview/telemetry?${query.toString()}`, {
        method: 'GET',
        timeoutMs: 5_000,
      });
    },
  };
}

/**
 * Drain the browser pane's bounded transit buffer into the agent's real
 * telemetry receiver. Polling keeps the renderer independent of the agent:
 * events are batched on the page and fetched once per interval here, not once
 * per bridge message.
 */
export function createLivePreviewTelemetry({
  client,
  sessionId = 'workspace',
  receiver = createPreviewTelemetry(),
  intervalMs = 750,
} = {}) {
  if (!client) throw new Error('createLivePreviewTelemetry requires a browser service client');
  let cursor = 0;
  let stopped = false;
  let busy = false;
  let timer = null;

  const poll = async () => {
    if (stopped) return;
    if (busy) return;
    busy = true;
    try {
      const data = await client.readPreviewTelemetry({ sessionId, after: cursor });
      if (Array.isArray(data?.events)) receiver.recordAll(data.events);
      const next = Number(data?.cursor);
      if (Number.isFinite(next) && next > cursor) cursor = next;
    } catch {
      // A pane may outlive the service briefly. The next poll retries from the
      // same cursor, so a transport failure never duplicates or stops history.
    } finally {
      busy = false;
      if (!stopped) {
        timer = setTimeout(() => void poll(), intervalMs);
        timer.unref?.();
      }
    }
  };

  return {
    receiver,
    ready: poll(),
    refresh: poll,
    get cursor() {
      return cursor;
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

/**
 * QA gate for the orchestrator. A healthy report returns immediately and the
 * debugger is never called. A broken report is converted into diagnostics by
 * the orchestrator and enters the existing max-3 heal loop.
 */
export function createQAGate({ client, previewUrl }) {
  if (!client) throw new Error('createQAGate requires a browser service client');
  if (!previewUrl) throw new Error('createQAGate requires the active previewUrl');
  return async () => client.verifyPreview(previewUrl);
}

/**
 * UI QA gate. The browser service owns Playwright and returns the unified
 * report; the agent applies the completion rule locally so thresholds are not
 * dependent on the service version.
 */
export function createUIVerificationGate({ client } = {}) {
  if (!client) throw new Error('createUIVerificationGate requires a browser service client');
  return async ({ previewUrl, policy, design, perception } = {}) => {
    const ui = policy?.ui || {};
    const threshold = Number(ui.qualityThreshold) || 7;
    const maxMajor = Number.isInteger(ui.maxMajor) ? ui.maxMajor : 1;
    let report;
    try {
      report = await client.verifyUI({
        previewUrl,
        viewports: ui.viewports || [],
        routes: ui.routes || ['/'],
        interactionLimit: Number.isInteger(ui.interactionLimit) ? ui.interactionLimit : 6,
        qualityThreshold: threshold,
        maxMajor,
        headed: policy?.headed === true,
        design,
      });
    } catch (error) {
      report = {
        status: 'UNAVAILABLE',
        ok: false,
        unavailable: true,
        reasons: [error instanceof Error ? error.message : String(error)],
        defects: [],
        diagnostics: [
          {
            stage: 'ui',
            code: 'UI_QA_UNAVAILABLE',
            message: `Playwright UI QA could not run: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
      };
    }

    const defects = normalizeUIDefects(defectsFromUIReport(report));
    const score = Number.isFinite(report.score)
      ? Number(report.score)
      : Number.isFinite(report.visual?.average)
        ? Number(report.visual.average)
        : null;
    const gate = gateUIDefects(defects, {
      status: report.status || (report.ok ? 'PASSED' : 'FAILED'),
      score,
      threshold,
      maxMajor,
      reasons: Array.isArray(report.reasons) ? report.reasons : [],
    });
    return {
      ...report,
      defects,
      score: gate.score,
      status: gate.status,
      ok: gate.ok,
      gate,
      design: design?.archetype?.id || null,
      perceptionUi: perception?.ui || null,
      reasons: gate.reasons,
    };
  };
}

/**
 * Feed the teacher queue only after the second failure. The service forwards
 * to the DeepSeek patch webhook when configured, otherwise it queues the
 * failure for the background Nemotron worker.
 */
export function createFailureQueue({ client, route = '/', briefFallback = 'Preview failure' }) {
  if (!client) throw new Error('createFailureQueue requires a browser service client');
  return async ({ brief, diagnostics, attempt }) => {
    if (attempt < 1) return null;
    const first = diagnostics[0] || {};
    return client.queueFix({
      error: {
        type: first.code || 'QA_FAILED',
        message: first.message || 'The preview failed verification.',
        stack: first.stack || '',
        route,
        url: first.url || '',
        at: new Date().toISOString(),
      },
      route,
      brief: brief || briefFallback,
    });
  };
}
