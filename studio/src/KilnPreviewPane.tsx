import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import './KilnPreviewPane.css';

export interface KilnPreviewPayload {
  html?: string;
  url?: string;
  title?: string;
  fixEndpoint?: string;
  telemetryEndpoint?: string;
  telemetrySession?: string;
}

export interface KilnPreviewPaneProps extends KilnPreviewPayload {
  bridgeSource: string;
  onClose?: () => void;
}

type IssueType =
  | 'CONSOLE_ERROR'
  | 'CONSOLE_WARN'
  | 'RUNTIME_EXCEPTION'
  | 'NETWORK_ERROR'
  | 'ASSET_ERROR'
  | 'HYDRATION_MISMATCH'
  | 'LAYOUT_SHIFT'
  | 'ROUTE_CHANGE'
  | 'DOM_READY';

interface Issue {
  type: IssueType;
  message: string;
  stack?: string;
  route: string;
  url?: string;
  at: string;
  status?: number;
  method?: string;
  repeats?: number;
}

interface ElementSource {
  file: string;
  line: number;
  col: number;
}

interface SelectedElement {
  tag: string;
  role: string;
  name: string;
  text: string;
  selector: string;
  component?: string;
  route?: string;
  rect?: { x: number; y: number; width: number; height: number };
  styles?: Record<string, string>;
  source?: ElementSource | null;
  tagName?: string;
  id?: string | null;
  className?: string;
  textPreview?: string;
  boundingBox?: { x: number; y: number; width: number; height: number };
  computedStyles?: Record<string, string>;
  parentLayoutContext?: string;
  outerHtmlSnippet?: string;
}

interface LayoutHealth {
  overflow: boolean;
  blank: boolean;
  cls: number;
  viewportWidth: number;
}

type BridgeEventType =
  | IssueType
  | 'LAYOUT_HEALTH'
  | 'CLS_SPIKE'
  | 'INSPECTOR_STATE'
  | 'ELEMENT_SELECTED';

interface BridgeMessage {
  source: 'kiln-preview';
  type:
    | BridgeEventType
    | 'KILN_TELEMETRY_BATCH'
    | 'KILN_ELEMENT_SELECTED'
    | 'KILN_INSPECTOR_STATE'
    | 'KILN_BRIDGE_READY';
  id?: string;
  nonce?: string | null;
  events?: BridgeMessage[];
  route: string;
  url: string;
  at: string;
  payload?: {
    message?: string;
    stack?: string;
    status?: number;
    method?: string;
    root?: string;
    elements?: number;
    textLength?: number;
    repeats?: number;
    tag?: string;
    enabled?: boolean;
    cls?: number;
    value?: number;
    horizontalOverflow?: boolean;
    blank?: boolean;
    rootVisible?: boolean;
    viewport?: { width?: number; height?: number };
    viewportWidth?: number;
    route?: string;
    selector?: string;
    role?: string;
    name?: string;
    text?: string;
    component?: string;
    rect?: { x: number; y: number; width: number; height: number };
    styles?: Record<string, string>;
    source?: ElementSource | null;
    tagName?: string;
    id?: string | null;
    className?: string;
    textPreview?: string;
    boundingBox?: { x: number; y: number; width: number; height: number };
    computedStyles?: Record<string, string>;
    parentLayoutContext?: string;
    outerHtmlSnippet?: string;
    events?: BridgeMessage[];
  };
}

type Viewport = 'desktop' | 'tablet' | 'mobile';
type FixState = 'idle' | 'sending' | 'queued' | 'failed';

const VIEWPORTS: { id: Viewport; label: string; width: string }[] = [
  { id: 'desktop', label: 'Desktop 100%', width: '100%' },
  { id: 'tablet', label: 'Tablet 768px', width: '768px' },
  { id: 'mobile', label: 'Mobile 375px', width: '375px' },
];

// Rendering a preview must never wait on telemetry. Bridge events accumulate
// in a tiny queue and leave in batches; excess events are dropped rather than
// turning a console-error storm into a network storm.
const TELEMETRY_BATCH_MAX = 20;
const TELEMETRY_PENDING_MAX = 40;
const TELEMETRY_FLUSH_MS = 250;
const DEFAULT_TELEMETRY_SESSION = 'workspace';
const MAX_SEEN_EVENTS = 200;

function createBridgeNonce(): string {
  const bytes = new Uint8Array(24);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}

function injectBridge(html: string, bridgeSource: string, nonce?: string): string {
  if (!html || html.includes('__kiln_preview_bridge') || html.includes('data-kiln-preview-bridge')) {
    return html;
  }
  const config = nonce
    ? `<script data-kiln-bridge-nonce="true">window.__KILN_BRIDGE_NONCE=${JSON.stringify(nonce)};</script>`
    : '';
  const script = `${config}<script data-kiln-preview-bridge="true">${bridgeSource.replace(/<\/script/gi, '<\\/script')}</script>`;
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, () => `${script}</head>`);
  return `${script}${html}`;
}

function defaultFixEndpoint(): string {
  const configured =
    typeof window !== 'undefined' ? (window as Window & { KILN_BROWSER_URL?: string }).KILN_BROWSER_URL : '';
  if (configured) return `${configured.replace(/\/+$/, '')}/api/fix`;
  // The Worker proxies this to the private browser service, so the service
  // never has to be exposed to the page or the public internet.
  return '/api/fix';
}

function defaultTelemetryEndpoint(): string {
  const configured =
    typeof window !== 'undefined' ? (window as Window & { KILN_BROWSER_URL?: string }).KILN_BROWSER_URL : '';
  if (configured) return `${configured.replace(/\/+$/, '')}/api/preview/telemetry`;
  // Same-origin production path: the Worker forwards to the private service.
  return '/api/preview/telemetry';
}

function issueMessage(type: IssueType, payload: BridgeMessage['payload']): string {
  if (payload?.message) return payload.message;
  if (type === 'CONSOLE_WARN') return 'A console warning was emitted.';
  if (type === 'CONSOLE_ERROR') return 'A console error was emitted.';
  if (type === 'NETWORK_ERROR') return 'A local request failed.';
  if (type === 'ASSET_ERROR') return 'A preview asset failed to load.';
  if (type === 'HYDRATION_MISMATCH') return 'The client render does not match the server markup.';
  if (type === 'LAYOUT_SHIFT') return 'The preview reported a significant layout shift.';
  return 'The preview reported an issue.';
}

export function KilnPreviewPane({
  html,
  url,
  title = 'Live preview',
  fixEndpoint,
  telemetryEndpoint,
  telemetrySession = DEFAULT_TELEMETRY_SESSION,
  bridgeSource,
  onClose,
}: KilnPreviewPaneProps) {
  const [route, setRoute] = useState('/');
  const [routeInput, setRouteInput] = useState('/');
  const [viewport, setViewport] = useState<Viewport>('desktop');
  const [issues, setIssues] = useState<Issue[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [frameKey, setFrameKey] = useState(0);
  const [fixState, setFixState] = useState<FixState>('idle');
  const [fixMessage, setFixMessage] = useState('');
  const [selected, setSelected] = useState<SelectedElement | null>(null);
  const [inspectOn, setInspectOn] = useState(false);
  const [layoutHealth, setLayoutHealth] = useState<LayoutHealth | null>(null);
  const [attachmentMessage, setAttachmentMessage] = useState('');
  const [bridgeNonce] = useState(createBridgeNonce);
  const seenEvents = useRef(new Set<string>());
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const loadingTimer = useRef<number | undefined>(undefined);
  const telemetryQueue = useRef<BridgeMessage[]>([]);
  const telemetryTimer = useRef<number | undefined>(undefined);
  const telemetryInFlight = useRef(false);

  const srcDoc = useMemo(
    () => (html ? injectBridge(html, bridgeSource, bridgeNonce) : undefined),
    [html, bridgeSource, bridgeNonce],
  );
  const telemetryUrl = telemetryEndpoint || defaultTelemetryEndpoint();
  // Generated code is untrusted: never grant allow-same-origin. The bridge
  // maps history changes onto the hash so routing still works in this opaque frame.
  const frameSandbox = 'allow-scripts allow-forms allow-modals allow-popups';
  const width = VIEWPORTS.find((entry) => entry.id === viewport)?.width || '100%';
  const errorCount = issues.filter((issue) => issue.type !== 'CONSOLE_WARN').length;
  const latestError = issues.find((issue) => issue.type !== 'CONSOLE_WARN') || issues[0];

  const flushTelemetry = useCallback(
    function flushTelemetry() {
      telemetryTimer.current = undefined;
      if (telemetryInFlight.current || telemetryQueue.current.length === 0) return;
      const batch = telemetryQueue.current.splice(0, TELEMETRY_BATCH_MAX);
      telemetryInFlight.current = true;
      void fetch(telemetryUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: telemetrySession, events: batch }),
      })
        .catch(() => null)
        .then(() => {
          telemetryInFlight.current = false;
          if (telemetryQueue.current.length > 0) {
            telemetryTimer.current = window.setTimeout(flushTelemetry, TELEMETRY_FLUSH_MS);
          }
        });
    },
    [telemetrySession, telemetryUrl],
  );

  const enqueueTelemetry = useCallback(
    (event: BridgeMessage) => {
      const queue = telemetryQueue.current;
      if (queue.length >= TELEMETRY_PENDING_MAX) queue.shift();
      queue.push(event);
      if (telemetryTimer.current !== undefined) return;
      telemetryTimer.current = window.setTimeout(
        flushTelemetry,
        queue.length >= TELEMETRY_BATCH_MAX ? 0 : TELEMETRY_FLUSH_MS,
      );
    },
    [flushTelemetry],
  );

  useEffect(() => {
    document.body.classList.add('kiln-preview-open');
    return () => document.body.classList.remove('kiln-preview-open');
  }, []);

  useEffect(() => {
    setLoading(true);
    setIssues([]);
    setDrawerOpen(false);
    setFixState('idle');
    setFixMessage('');
    setRoute('/');
    setRouteInput('/');
    setSelected(null);
    setInspectOn(false);
    setLayoutHealth(null);
    setAttachmentMessage('');
    seenEvents.current.clear();
    telemetryQueue.current.length = 0;
    window.clearTimeout(telemetryTimer.current);
    telemetryTimer.current = undefined;
    window.clearTimeout(loadingTimer.current);
    loadingTimer.current = window.setTimeout(() => setLoading(false), 8000);
    return () => window.clearTimeout(loadingTimer.current);
  }, [srcDoc, url]);

  useEffect(() => {
    const handleEvent = (data: BridgeMessage) => {
      if (!data) return;
      if (data.id) {
        if (seenEvents.current.has(data.id)) return;
        seenEvents.current.add(data.id);
        if (seenEvents.current.size > MAX_SEEN_EVENTS) {
          const first = seenEvents.current.values().next().value;
          if (first) seenEvents.current.delete(first);
        }
      }
      if (data.type === 'KILN_TELEMETRY_BATCH') {
        for (const event of data.events || data.payload?.events || []) handleEvent(event);
        return;
      }
      if (data.type === 'KILN_BRIDGE_READY') return;
      if (data.route) {
        setRoute(data.route);
        const active = document.activeElement;
        if (!(active instanceof HTMLInputElement) || active.getAttribute('aria-label') !== 'Preview route') {
          setRouteInput(data.route);
        }
      }
      if (data.type === 'DOM_READY') {
        setLoading(false);
        window.clearTimeout(loadingTimer.current);
        return;
      }
      if (data.type === 'LAYOUT_HEALTH') {
        const health = data.payload || {};
        setLayoutHealth({
          overflow: health.horizontalOverflow === true,
          blank: health.blank === true || health.rootVisible === false,
          cls: Number(health.cls) || 0,
          viewportWidth: Number(health.viewport?.width || health.viewportWidth) || 0,
        });
        if (health.horizontalOverflow === true) {
          setIssues((previous) => {
            const message = 'The live preview overflows horizontally at this viewport.';
            if (previous.some((entry) => entry.message === message)) return previous;
            return [
              {
                type: 'LAYOUT_SHIFT' as const,
                message,
                route: data.route || '/',
                at: data.at || new Date().toISOString(),
              },
              ...previous,
            ].slice(0, 25);
          });
        }
        return;
      }
      if (data.type === 'CLS_SPIKE') {
        const cls = Number(data.payload?.cls ?? data.payload?.value) || 0;
        setLayoutHealth((previous) =>
          previous
            ? { ...previous, cls }
            : { overflow: false, blank: false, cls, viewportWidth: 0 },
        );
        return;
      }
      if (data.type === 'INSPECTOR_STATE' || data.type === 'KILN_INSPECTOR_STATE') {
        setInspectOn(data.payload?.enabled === true);
        return;
      }
      if (data.type === 'ELEMENT_SELECTED' || data.type === 'KILN_ELEMENT_SELECTED') {
        const payload = data.payload || {};
        const context: SelectedElement = {
          tag: String(payload.tag || payload.tagName || ''),
          role: String(payload.role || ''),
          name: String(payload.name || ''),
          text: String(payload.text || payload.textPreview || ''),
          selector: String(payload.selector || ''),
          component: payload.component ? String(payload.component) : undefined,
          route: data.route,
          rect: payload.rect || payload.boundingBox,
          styles: payload.styles || payload.computedStyles,
          source: payload.source || null,
          tagName: payload.tagName || payload.tag,
          id: payload.id ?? null,
          className: payload.className || '',
          textPreview: payload.textPreview || payload.text || '',
          boundingBox: payload.boundingBox || payload.rect,
          computedStyles: payload.computedStyles || payload.styles,
          parentLayoutContext: payload.parentLayoutContext || '',
          outerHtmlSnippet: payload.outerHtmlSnippet || '',
        };
        setSelected(context);
        setInspectOn(false);
        setAttachmentMessage('');
        window.dispatchEvent(new CustomEvent('kiln:element-selected', { detail: context }));
        return;
      }
      if (
        data.type !== 'CONSOLE_ERROR' &&
        data.type !== 'CONSOLE_WARN' &&
        data.type !== 'RUNTIME_EXCEPTION' &&
        data.type !== 'NETWORK_ERROR' &&
        data.type !== 'ASSET_ERROR' &&
        data.type !== 'HYDRATION_MISMATCH' &&
        data.type !== 'LAYOUT_SHIFT'
      ) {
        return;
      }
      enqueueTelemetry(data);
      const issue: Issue = {
        type: data.type,
        message: issueMessage(data.type, data.payload),
        stack: data.payload?.stack,
        route: data.route || '/',
        url: data.url,
        at: data.at || new Date().toISOString(),
        status: data.payload?.status,
        method: data.payload?.method,
        repeats: data.payload?.repeats,
      };
      setIssues((previous) => {
        const existing = previous.find(
          (entry) => entry.type === issue.type && entry.message === issue.message,
        );
        if (existing) {
          return previous.map((entry) =>
            entry === existing
              ? { ...entry, repeats: Math.max(entry.repeats || 1, issue.repeats || 1) }
              : entry,
          );
        }
        return [issue, ...previous].slice(0, 40);
      });
      if (data.type === 'RUNTIME_EXCEPTION' || data.type === 'HYDRATION_MISMATCH') setDrawerOpen(true);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as BridgeMessage;
      if (!data || data.source !== 'kiln-preview') return;
      // Protocol messages must carry this pane's nonce. Legacy telemetry from
      // a standalone bridge is accepted only when it has no nonce at all.
      const protocol =
        data.type === 'KILN_TELEMETRY_BATCH' ||
        data.type === 'KILN_ELEMENT_SELECTED' ||
        data.type === 'KILN_INSPECTOR_STATE' ||
        data.type === 'KILN_BRIDGE_READY';
      if (protocol && data.nonce !== bridgeNonce) return;
      if (data.nonce && data.nonce !== bridgeNonce) return;
      handleEvent(data);
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearTimeout(telemetryTimer.current);
      telemetryTimer.current = undefined;
      if (telemetryQueue.current.length === 0) return;
      const batch = telemetryQueue.current.splice(0, TELEMETRY_BATCH_MAX);
      const body = JSON.stringify({ sessionId: telemetrySession, events: batch });
      navigator.sendBeacon?.(telemetryUrl, new Blob([body], { type: 'application/json' }));
    };
  }, [bridgeNonce, enqueueTelemetry, telemetrySession, telemetryUrl]);

  const command = useCallback(
    (
      type:
        | 'back'
        | 'forward'
        | 'reload'
        | 'navigate'
        | 'ping'
        | 'inspect'
        | 'layout'
        | 'KILN_BRIDGE_INIT'
        | 'KILN_INSPECTOR_TOGGLE',
      path?: string,
      enabled?: boolean,
    ) => {
      iframeRef.current?.contentWindow?.postMessage(
        { source: 'kiln-preview-parent', type, path, enabled, nonce: bridgeNonce },
        '*',
      );
    },
    [bridgeNonce],
  );

  const sendBridgeInit = useCallback(() => {
    command('KILN_BRIDGE_INIT');
    window.setTimeout(() => command('KILN_BRIDGE_INIT'), 120);
  }, [command]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'c') {
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
          return;
        }
        event.preventDefault();
        const next = !inspectOn;
        setInspectOn(next);
        command('KILN_INSPECTOR_TOGGLE', undefined, next);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [command, inspectOn]);

  const toggleInspect = () => {
    const next = !inspectOn;
    setInspectOn(next);
    command('KILN_INSPECTOR_TOGGLE', undefined, next);
  };

  const reload = () => {
    setLoading(true);
    setFrameKey((key) => key + 1);
    command('reload');
    window.clearTimeout(loadingTimer.current);
    loadingTimer.current = window.setTimeout(() => setLoading(false), 5000);
  };

  const navigate = (event: FormEvent) => {
    event.preventDefault();
    let next = routeInput.trim() || '/';
    if (!next.startsWith('/')) next = `/${next}`;
    setRouteInput(next);
    command('navigate', next);
    setLoading(true);
    window.setTimeout(() => setLoading(false), 600);
  };

  const openNewTab = () => {
    if (url) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (!srcDoc) return;
    const blob = new Blob([srcDoc], { type: 'text/html' });
    const objectUrl = URL.createObjectURL(blob);
    const opened = window.open(objectUrl, '_blank', 'noopener,noreferrer');
    if (!opened) {
      URL.revokeObjectURL(objectUrl);
      setFixMessage('The browser blocked the new tab.');
      return;
    }
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  };

  const attachSelectionToPrompt = async () => {
    if (!selected) return;
    const source = selected.source;
    const where = source ? `${source.file}:${source.line}:${source.col}` : selected.selector || 'unknown source';
    const lines = [
      `Selected preview element: <${selected.tagName || selected.tag}> at ${where}`,
      selected.selector ? `Selector: ${selected.selector}` : '',
      selected.textPreview || selected.text ? `Text: ${selected.textPreview || selected.text}` : '',
      selected.parentLayoutContext ? `Parent layout: ${selected.parentLayoutContext}` : '',
      selected.outerHtmlSnippet ? `HTML: ${selected.outerHtmlSnippet}` : '',
    ].filter(Boolean);
    const attachment = lines.join('\n');
    window.dispatchEvent(
      new CustomEvent('kiln:prompt-attachment', {
        detail: { kind: 'element', selection: selected, source, text: attachment },
      }),
    );
    try {
      await navigator.clipboard?.writeText(attachment);
      setAttachmentMessage('Attached to the prompt composer.');
    } catch {
      setAttachmentMessage('Element context sent to the composer.');
    }
  };

  const fixWithKiln = async () => {
    if (!latestError || fixState === 'sending') return;
    setFixState('sending');
    setFixMessage('Sending the error to the patch loop…');
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(fixEndpoint || defaultFixEndpoint(), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          error: {
            type: latestError.type,
            message: latestError.message,
            stack: latestError.stack,
            route: latestError.route,
            url: latestError.url || url,
            at: latestError.at,
            status: latestError.status,
            method: latestError.method,
          },
          route: latestError.route || route,
          title,
        }),
        signal: controller.signal,
      });
      const result = (await response.json().catch(() => ({}))) as { id?: string; forwarded?: boolean; message?: string };
      if (!response.ok) throw new Error(result.message || `Fix request failed (${response.status})`);
      setFixState('queued');
      setFixMessage(
        result.forwarded
          ? 'Fix request sent to the patch loop.'
          : `Fix queued${result.id ? ` · ${result.id}` : ''}.`,
      );
    } catch (error) {
      setFixState('failed');
      setFixMessage(error instanceof Error ? error.message : 'Could not reach the browser service.');
    } finally {
      window.clearTimeout(timer);
    }
  };

  return (
    <section className="kiln-preview-pane" aria-label="Live preview" data-testid="kiln-preview-pane">
      <header className="kiln-preview-chrome">
        <div className="kiln-preview-nav">
          <button type="button" className="kiln-preview-icon" aria-label="Back" title="Back" onClick={() => command('back')}>
            ←
          </button>
          <button
            type="button"
            className="kiln-preview-icon"
            aria-label="Forward"
            title="Forward"
            onClick={() => command('forward')}
          >
            →
          </button>
          <button type="button" className="kiln-preview-icon" aria-label="Reload preview" title="Reload" onClick={reload}>
            ⟳
          </button>
        </div>
        <form className="kiln-preview-route" onSubmit={navigate}>
          <span className="kiln-preview-origin" aria-hidden="true">
            {url ? new URL(url).host : 'local'}
          </span>
          <input
            aria-label="Preview route"
            value={routeInput}
            onChange={(event) => setRouteInput(event.target.value)}
            spellCheck={false}
          />
        </form>
        <div className="kiln-preview-actions">
          <button
            type="button"
            className={`kiln-preview-icon${inspectOn ? ' is-active' : ''}`}
            aria-label={inspectOn ? 'Stop selecting an element' : 'Select an element in the preview'}
            aria-pressed={inspectOn}
            title="Inspect element"
            onClick={toggleInspect}
          >
            ⊹
          </button>
          <button type="button" className="kiln-preview-icon" aria-label="Open preview in a new tab" title="Open in new tab" onClick={openNewTab}>
            ↗
          </button>
          <div className="kiln-preview-viewports" role="group" aria-label="Preview viewport">
            {VIEWPORTS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`kiln-preview-viewport${viewport === entry.id ? ' is-active' : ''}`}
                aria-label={entry.label}
                aria-pressed={viewport === entry.id}
                title={entry.label}
                onClick={() => setViewport(entry.id)}
              >
                {entry.id === 'desktop' ? '100%' : entry.id === 'tablet' ? '768' : '375'}
              </button>
            ))}
          </div>
          <button type="button" className="kiln-preview-icon" aria-label="Close preview" title="Close" onClick={onClose}>
            ✕
          </button>
        </div>
      </header>

      <div className="kiln-preview-title">
        <span className="kiln-preview-dot" aria-hidden="true" />
        <span>{title}</span>
        <span className="kiln-preview-route-label">{route}</span>
        {layoutHealth && (
          <span
            className={`kiln-preview-health${layoutHealth.overflow || layoutHealth.blank ? ' is-bad' : ''}`}
            title={`viewport ${layoutHealth.viewportWidth}px · CLS ${layoutHealth.cls.toFixed(3)}`}
          >
            {layoutHealth.overflow ? 'overflow' : layoutHealth.blank ? 'blank' : 'layout ok'}
          </span>
        )}
      </div>

      <div className="kiln-preview-stage">
        <div className="kiln-preview-frame-wrap" style={{ width }}>
          <iframe
            key={frameKey}
            ref={iframeRef}
            title={title}
            srcDoc={srcDoc}
            src={srcDoc ? undefined : url}
            sandbox={frameSandbox}
            onLoad={() => {
              sendBridgeInit();
              window.setTimeout(() => setLoading(false), 400);
            }}
          />
          {loading && (
            <div className="kiln-preview-loading" role="status">
              <span className="kiln-preview-spinner" aria-hidden="true" />
              Rebuilding preview…
            </div>
          )}
        </div>

        {selected && (
          <aside className="kiln-preview-selected" aria-label="Selected preview element">
            <div>
              <p className="kiln-preview-kicker">Selected element</p>
              <p className="kiln-preview-selected-name">
                {selected.tag}
                {selected.role ? ` · ${selected.role}` : ''}
                {selected.name ? ` · ${selected.name}` : ''}
              </p>
              <code>
                {selected.source
                  ? `${selected.source.file}:${selected.source.line}:${selected.source.col}`
                  : selected.selector}
              </code>
              {(selected.source || selected.selector) && (
                <code>{selected.selector}</code>
              )}
              {selected.parentLayoutContext && (
                <p className="kiln-preview-selected-context">{selected.parentLayoutContext}</p>
              )}
              <div className="kiln-preview-selected-actions">
                <button type="button" className="kiln-preview-attach" onClick={attachSelectionToPrompt}>
                  Attach to prompt
                </button>
                {attachmentMessage && (
                  <span className="kiln-preview-attach-note" role="status">
                    {attachmentMessage}
                  </span>
                )}
              </div>
            </div>
            <button type="button" className="kiln-preview-icon" aria-label="Clear selected element" onClick={() => setSelected(null)}>
              ✕
            </button>
          </aside>
        )}

        {issues.length > 0 && (
          <button
            type="button"
            className={`kiln-preview-badge${errorCount ? ' has-errors' : ''}`}
            onClick={() => setDrawerOpen((open) => !open)}
            aria-expanded={drawerOpen}
          >
            <span aria-hidden="true">⚠</span>
            {errorCount ? `${errorCount} preview issue${errorCount === 1 ? '' : 's'}` : 'Preview warnings'}
          </button>
        )}

        {drawerOpen && issues.length > 0 && (
          <aside className="kiln-preview-drawer" aria-label="Preview issues">
            <div className="kiln-preview-drawer-head">
              <div>
                <p className="kiln-preview-kicker">Preview telemetry</p>
                <h2>Issues in this build</h2>
              </div>
              <button type="button" className="kiln-preview-icon" aria-label="Close issue drawer" onClick={() => setDrawerOpen(false)}>
                ✕
              </button>
            </div>
            <ul className="kiln-preview-issues">
              {issues.map((issue, index) => (
                <li key={`${issue.at}-${index}`}>
                  <div className="kiln-preview-issue-head">
                    <span className="kiln-preview-issue-type">{issue.type.replaceAll('_', ' ').toLowerCase()}</span>
                    {issue.repeats && issue.repeats > 1 ? (
                      <span className="kiln-preview-issue-repeats">×{issue.repeats}</span>
                    ) : null}
                    <span className="kiln-preview-issue-route">{issue.route}</span>
                  </div>
                  <p>{issue.message}</p>
                  {issue.stack && (
                    <details>
                      <summary>Stack trace</summary>
                      <pre>{issue.stack}</pre>
                    </details>
                  )}
                </li>
              ))}
            </ul>
            <div className="kiln-preview-fix">
              <button
                type="button"
                className="kiln-preview-fix-btn"
                onClick={fixWithKiln}
                disabled={fixState === 'sending' || !latestError}
              >
                {fixState === 'sending' ? 'Sending…' : 'Fix with Kiln'}
              </button>
              {fixMessage && (
                <p className={`kiln-preview-fix-note is-${fixState}`} role="status">
                  {fixMessage}
                </p>
              )}
              <p className="kiln-preview-fix-hint">
                Sends the exact error and current route to the patch loop. The QA browser never touches the public internet.
              </p>
            </div>
          </aside>
        )}
      </div>
    </section>
  );
}
