import fs from 'node:fs';

/**
 * Bounded live-preview telemetry.
 *
 * The bridge can produce a console.error storm from a single useEffect loop.
 * This receiver keeps a deduplicated, capped ring instead of an unbounded log,
 * and renders a small digest for prompts. Raw stacks stay in the event records
 * for a targeted repair, never in the working-memory digest.
 */

const DEFAULT_MAX_EVENTS = 120;
const DEFAULT_MAX_KEY_REPEATS = 50;
const DEFAULT_MAX_CHARS = 1_800;
const RATE_WINDOW_MS = 1_000;
const RATE_LIMIT = 80;

const EVENT_TYPES = new Set([
  'RUNTIME_EXCEPTION',
  'CONSOLE_ERROR',
  'CONSOLE_WARN',
  'NETWORK_ERROR',
  'ASSET_ERROR',
  'HYDRATION_MISMATCH',
  'ROUTE_CHANGE',
  'DOM_READY',
  'LAYOUT_HEALTH',
  'CLS_SPIKE',
  'INSPECTOR_STATE',
  'ELEMENT_SELECTED',
]);

const STYLE_KEYS = [
  'display',
  'position',
  'flexDirection',
  'gridTemplateColumns',
  'padding',
  'margin',
  'gap',
  'width',
  'height',
  'fontSize',
  'fontWeight',
  'color',
  'backgroundColor',
  'borderRadius',
  'zIndex',
];

function clean(value, limit = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function finite(value, fallback = 0) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

function keyFor(event) {
  return [event.type, event.route, event.status || '', event.method || '', clean(event.message, 180)].join('|');
}

export function normalizeSelectedElement(value) {
  if (!value || typeof value !== 'object') return null;
  const box = value.box || value.boundingBox || value.rect || {};
  const computed =
    (value.computed && typeof value.computed === 'object' ? value.computed : null) ||
    (value.styles && typeof value.styles === 'object' ? value.styles : {});
  const source = value.source && typeof value.source === 'object' ? value.source : null;
  const selection = {
    tag: clean(value.tag || value.tagName || '', 40).toLowerCase(),
    role: clean(value.role || '', 60),
    name: clean(value.name || value.accessibleName || '', 200),
    text: clean(value.text || value.textSnippet || value.textPreview || '', 300),
    textPreview: clean(value.textPreview || value.text || value.textSnippet || '', 120),
    selector: clean(value.selector || '', 300),
    component: clean(value.component || value.componentHint || '', 200),
    route: clean(value.route || '/', 200),
    id: value.id ? clean(value.id, 120) : null,
    className: clean(value.className || '', 300),
    source: source
      ? {
          file: clean(source.file || '', 300),
          line: Math.max(1, Math.trunc(finite(source.line, 1))),
          col: Math.max(1, Math.trunc(finite(source.col, 1))),
        }
      : null,
    parentLayoutContext: clean(value.parentLayoutContext || '', 500),
    outerHtmlSnippet: clean(value.outerHtmlSnippet || '', 500),
    box: {
      x: Math.round(finite(box.x)),
      y: Math.round(finite(box.y)),
      width: Math.round(finite(box.width)),
      height: Math.round(finite(box.height)),
    },
    computed: Object.fromEntries(
      STYLE_KEYS.map((key) => [key, clean(computed[key] ?? value.computedStyles?.[key] ?? '', 100)]),
    ),
  };
  if (!selection.tag && !selection.selector) return null;
  return selection;
}

export function normalizePreviewEvent(value = {}) {
  const payload = value.payload && typeof value.payload === 'object' ? value.payload : {};
  const type = String(value.type || payload.type || 'CONSOLE_ERROR').toUpperCase();
  const normalized = {
    source: 'kiln-preview',
    type: EVENT_TYPES.has(type) ? type : 'CONSOLE_ERROR',
    at: clean(value.at || payload.at || new Date().toISOString(), 40),
    route: clean(value.route || payload.route || '/', 200),
    url: clean(value.url || payload.url || '', 500),
    message: clean(payload.message ?? value.message ?? '', 600),
    stack: clean(payload.stack ?? value.stack ?? '', 2_000),
    snippet: clean(payload.snippet ?? value.snippet ?? '', 300),
    status: Number.isFinite(Number(payload.status ?? value.status))
      ? Number(payload.status ?? value.status)
      : null,
    method: clean(payload.method || value.method || '', 12),
    durationMs: Number.isFinite(Number(payload.durationMs ?? value.durationMs))
      ? Number(payload.durationMs ?? value.durationMs)
      : null,
    resourceType: clean(payload.resourceType || value.resourceType || '', 40),
    repeat: Math.max(1, Math.trunc(finite(payload.repeats ?? payload.repeat ?? value.repeat, 1))),
    payload,
  };
  if (normalized.type === 'ELEMENT_SELECTED') {
    normalized.selection = normalizeSelectedElement(payload.selection || payload);
  }
  if (normalized.type === 'LAYOUT_HEALTH') {
    normalized.layout = {
      viewport: {
        width: Math.round(finite(payload.viewport?.width)),
        height: Math.round(finite(payload.viewport?.height)),
      },
      horizontalOverflow: Boolean(payload.horizontalOverflow),
      rootVisible: payload.rootVisible !== false,
      textLength: Math.round(finite(payload.textLength)),
    };
  }
  if (normalized.type === 'CLS_SPIKE') {
    normalized.cls = Math.round(finite(payload.value ?? payload.cls, 0) * 1000) / 1000;
  }
  return normalized;
}

export function createPreviewTelemetry({
  maxEvents = DEFAULT_MAX_EVENTS,
  maxKeyRepeats = DEFAULT_MAX_KEY_REPEATS,
  maxChars = DEFAULT_MAX_CHARS,
  now = () => Date.now(),
} = {}) {
  const records = [];
  const byKey = new Map();
  let selection = null;
  let route = '/';
  let viewport = { width: 0, height: 0 };
  let layout = null;
  let cls = 0;
  let dropped = 0;
  let rateWindow = { started: 0, count: 0 };

  function evict() {
    while (records.length > maxEvents) {
      const removed = records.shift();
      if (removed) {
        const key = keyFor(removed);
        if (byKey.get(key) === removed) byKey.delete(key);
      }
      dropped += 1;
    }
  }

  const receiver = {
    get size() {
      return records.length;
    },
    get dropped() {
      return dropped;
    },
    get selection() {
      return selection;
    },
    get layout() {
      return layout ? { ...layout, viewport: { ...layout.viewport } } : null;
    },
    record(value) {
      const event = normalizePreviewEvent(value);
      const current = now();
      if (current - rateWindow.started > RATE_WINDOW_MS) rateWindow = { started: current, count: 0 };
      rateWindow.count += 1;
      if (rateWindow.count > RATE_LIMIT) {
        dropped += 1;
        return null;
      }

      if (event.route) route = event.route;
      if (event.type === 'ELEMENT_SELECTED') {
        if (event.selection) selection = { ...event.selection, route: event.route };
        return event;
      }
      if (event.type === 'LAYOUT_HEALTH' && event.layout) {
        layout = event.layout;
        viewport = { ...event.layout.viewport };
        return event;
      }
      if (event.type === 'CLS_SPIKE') {
        cls = Math.max(cls, event.cls || 0);
        return event;
      }
      if (
        event.type === 'ROUTE_CHANGE' ||
        event.type === 'DOM_READY' ||
        event.type === 'INSPECTOR_STATE'
      ) {
        return event;
      }

      const key = keyFor(event);
      const existing = byKey.get(key);
      if (existing) {
        existing.count = Math.min(maxKeyRepeats, existing.count + event.repeat);
        existing.at = event.at;
        existing.message = event.message;
        return existing;
      }
      const record = { ...event, count: event.repeat, firstAt: event.at };
      byKey.set(key, record);
      records.push(record);
      evict();
      return record;
    },
    recordAll(events = []) {
      for (const event of Array.isArray(events) ? events : []) receiver.record(event);
      return receiver;
    },
    summary() {
      const counts = { errors: 0, warnings: 0, assets: 0, network: 0 };
      for (const event of records) {
        if (event.type === 'CONSOLE_WARN') counts.warnings += event.count;
        else if (event.type === 'ASSET_ERROR') {
          counts.assets += event.count;
          counts.errors += event.count;
        } else if (event.type === 'NETWORK_ERROR') {
          counts.network += event.count;
          counts.errors += event.count;
        } else if (
          event.type !== 'ROUTE_CHANGE' &&
          event.type !== 'DOM_READY' &&
          event.type !== 'INSPECTOR_STATE'
        ) {
          counts.errors += event.count;
        }
      }
      return {
        status: counts.errors ? 'error' : counts.warnings ? 'warning' : 'clean',
        route,
        viewport: { ...viewport },
        layout: layout ? { ...layout, viewport: { ...layout.viewport } } : null,
        cls,
        selection,
        counts,
        dropped,
        events: records.length,
      };
    },
    events({ type } = {}) {
      return records
        .filter((event) => !type || event.type === type)
        .map((event) => ({ ...event, payload: { ...event.payload } }));
    },
    digest({ max = maxChars } = {}) {
      const summary = receiver.summary();
      const ranked = [...records]
        .sort((left, right) => {
          const severity = { RUNTIME_EXCEPTION: 5, HYDRATION_MISMATCH: 4, ASSET_ERROR: 3, NETWORK_ERROR: 2, CONSOLE_ERROR: 2, CONSOLE_WARN: 1 };
          return (severity[right.type] || 0) - (severity[left.type] || 0) || right.count - left.count;
        })
        .slice(0, 5);
      const lines = [
        `Preview status: ${summary.status}${summary.dropped ? ` (${summary.dropped} events dropped by the bounded buffer)` : ''}`,
        `Route: ${summary.route}${summary.viewport.width ? ` · viewport ${summary.viewport.width}×${summary.viewport.height}` : ''}`,
      ];
      if (summary.layout) {
        lines.push(
          `Layout: ${summary.layout.horizontalOverflow ? 'horizontal overflow' : 'no horizontal overflow'} · root ${
            summary.layout.rootVisible ? 'visible' : 'blank'
          }`,
        );
      }
      if (summary.cls >= 0.1) lines.push(`Layout shift: cumulative score ${summary.cls.toFixed(3)}`);
      if (ranked.length) {
        lines.push('Top issues:');
        for (const event of ranked) {
          const where = event.route && event.route !== '/' ? ` at ${event.route}` : '';
          lines.push(`- ${event.type}${event.count > 1 ? ` ×${event.count}` : ''}${where}: ${clean(event.message, 220)}`);
        }
      } else {
        lines.push('Top issues: none');
      }
      if (summary.selection) {
        const picked = summary.selection;
        lines.push(
          `Selected: <${picked.tag || 'element'}>${picked.component ? ` (${picked.component})` : ''} ${picked.selector || ''}${
            picked.source ? ` · source ${picked.source.file}:${picked.source.line}:${picked.source.col}` : ''
          }${picked.name ? ` · name "${picked.name}"` : ''}${
            picked.text ? ` · text "${clean(picked.text, 120)}"` : ''
          }`,
        );
        lines.push(
          `Selected box: ${picked.box.width}×${picked.box.height} at ${picked.box.x},${picked.box.y}; display=${picked.computed.display}; color=${picked.computed.color}; background=${picked.computed.backgroundColor}; font-size=${picked.computed.fontSize}`,
        );
        if (picked.parentLayoutContext) lines.push(`Parent layout: ${picked.parentLayoutContext}`);
      }
      const text = lines.join('\n');
      if (text.length <= max) return text;
      return `${text.slice(0, Math.max(0, max - 42)).replace(/\s+\S*$/, '')}\n… [telemetry digest truncated]`;
    },
    clear() {
      records.length = 0;
      byKey.clear();
      selection = null;
      layout = null;
      cls = 0;
      dropped = 0;
      route = '/';
      viewport = { width: 0, height: 0 };
      rateWindow = { started: 0, count: 0 };
      return receiver;
    },
  };

  return receiver;
}

/** Parse a JSON array or JSONL telemetry file without trusting its contents. */
export function readPreviewTelemetryFile(file, receiver = createPreviewTelemetry()) {
  const text = fs.readFileSync(file, 'utf8');
  const trimmed = text.trim();
  if (!trimmed) return receiver;
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    receiver.recordAll(parsed);
    return receiver;
  }
  for (const line of trimmed.split('\n')) {
    if (!line.trim()) continue;
    try {
      receiver.record(JSON.parse(line));
    } catch {
      receiver.record({
        type: 'CONSOLE_WARN',
        message: `Ignored an unreadable telemetry line (${line.length} chars)`,
        payload: { message: 'Unreadable telemetry line' },
      });
    }
  }
  return receiver;
}

/** The selected-element context perception reads. */
export function selectionFromTelemetry(receiver) {
  return receiver?.selection ? normalizeSelectedElement(receiver.selection) : null;
}

/** Bounded prompt section for the planner/builder. */
export function previewTelemetryPrompt(receiver, { maxChars = 2_000 } = {}) {
  if (!receiver || !receiver.size) return '';
  return `Live preview telemetry:\n${receiver.digest({ max: maxChars })}`.slice(0, maxChars);
}
