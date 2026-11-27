/**
 * Click-to-Edit inspector client.
 *
 * The overlay lives in a shadow root so the generated app's resets, Tailwind
 * preflight or broad selectors cannot move or restyle the highlight. The host
 * itself is pointer-events:none; selection still uses the preview document's
 * capture-phase listeners, so the underlying app is never mutated.
 */

const SOURCE_ATTRIBUTE = 'data-kiln-source';
const MAX_SOURCE_DEPTH = 5;
const OVERLAY_ID = 'kiln-inspector-overlay';
const Z_INDEX = '2147483647';

const COMPUTED_KEYS = [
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

function finite(value, fallback = 0) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

function clean(value, limit = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function styleFor(win, element) {
  try {
    if (win && typeof win.getComputedStyle === 'function') return win.getComputedStyle(element);
  } catch {
    /* jsdom or a detached node */
  }
  return element.style || {};
}

function parentStyle(win, element) {
  const parent = element && element.parentElement;
  if (!parent) return 'no parent element';
  const style = styleFor(win, parent);
  const display = style.display || 'block';
  if (display.includes('flex')) {
    return [
      `display: ${display}`,
      `flex-direction: ${style.flexDirection || 'row'}`,
      `flex-wrap: ${style.flexWrap || 'nowrap'}`,
      `justify-content: ${style.justifyContent || 'normal'}`,
      `align-items: ${style.alignItems || 'normal'}`,
      `gap: ${style.gap || 'normal'}`,
    ].join('; ');
  }
  if (display.includes('grid')) {
    return [
      `display: ${display}`,
      `grid-template-columns: ${style.gridTemplateColumns || 'none'}`,
      `grid-template-rows: ${style.gridTemplateRows || 'none'}`,
      `gap: ${style.gap || 'normal'}`,
    ].join('; ');
  }
  return [
    `display: ${display}`,
    `position: ${style.position || 'static'}`,
    `padding: ${style.padding || '0px'}`,
    `gap: ${style.gap || 'normal'}`,
  ].join('; ');
}

export function parseKilnSource(value) {
  const match = String(value || '').match(/^(.*):(\d+):(\d+)$/);
  if (!match) return null;
  return {
    file: match[1].split('\\').join('/'),
    line: Math.max(1, Number(match[2]) || 1),
    col: Math.max(1, Number(match[3]) || 1),
  };
}

export function resolveKilnSource(element, maxDepth = MAX_SOURCE_DEPTH) {
  let node = element;
  let depth = 0;
  while (node && node.nodeType === 1 && depth <= maxDepth) {
    const value = node.getAttribute && node.getAttribute(SOURCE_ATTRIBUTE);
    if (value) return parseKilnSource(value);
    node = node.parentElement;
    depth += 1;
  }
  return null;
}

function classNameFor(element) {
  if (!element) return '';
  const value = element.getAttribute && element.getAttribute('class');
  if (value != null) return String(value);
  if (typeof element.className === 'string') return element.className;
  return '';
}

function sanitizeOuterHtml(element, limit = 500) {
  if (!element || typeof element.cloneNode !== 'function') return '';
  const clone = element.cloneNode(true);
  try {
    clone.querySelectorAll?.('script,style,iframe,object,embed').forEach((node) => node.remove());
    const nodes = [clone, ...(clone.querySelectorAll?.('*') || [])];
    for (const node of nodes) {
      for (const attribute of Array.from(node.attributes || [])) {
        const name = attribute.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc' || name === 'value') {
          node.removeAttribute(attribute.name);
        }
      }
    }
  } catch {
    /* a detached node can reject clone traversal */
  }
  const html = clone.outerHTML || clone.innerHTML || '';
  return html.replace(/\s+/g, ' ').trim().slice(0, limit);
}

export function buildElementSelection(element, { win = element?.ownerDocument?.defaultView } = {}) {
  if (!element || element.nodeType !== 1) return null;
  const doc = element.ownerDocument || (win && win.document);
  const view = win || (doc && doc.defaultView);
  const rect = typeof element.getBoundingClientRect === 'function'
    ? element.getBoundingClientRect()
    : { x: 0, y: 0, width: 0, height: 0 };
  const style = styleFor(view, element);
  const computedStyles = {};
  for (const key of COMPUTED_KEYS) {
    computedStyles[key] = clean(style[key] ?? '', 200);
  }
  const rawText =
    typeof element.innerText === 'string' && element.innerText
      ? element.innerText
      : element.textContent || '';
  const tagName = String(element.tagName || '').toLowerCase();
  return {
    source: resolveKilnSource(element, MAX_SOURCE_DEPTH),
    tagName,
    id: element.id ? String(element.id) : null,
    className: classNameFor(element),
    textPreview: clean(rawText, 120),
    boundingBox: {
      x: Math.round(finite(rect.x ?? rect.left)),
      y: Math.round(finite(rect.y ?? rect.top)),
      width: Math.round(finite(rect.width)),
      height: Math.round(finite(rect.height)),
    },
    computedStyles,
    parentLayoutContext: parentStyle(view, element),
    outerHtmlSnippet: sanitizeOuterHtml(element, 500),
    // Legacy fields consumed by the existing pane and telemetry receiver.
    tag: tagName,
    name: clean(
      element.getAttribute?.('aria-label') ||
        element.getAttribute?.('alt') ||
        element.getAttribute?.('title') ||
        rawText,
      200,
    ),
    text: clean(rawText, 300),
    selector: selectorFor(element),
    component: '',
    styles: computedStyles,
    computed: computedStyles,
    rect: {
      x: Math.round(finite(rect.x ?? rect.left)),
      y: Math.round(finite(rect.y ?? rect.top)),
      width: Math.round(finite(rect.width)),
      height: Math.round(finite(rect.height)),
    },
    box: {
      x: Math.round(finite(rect.x ?? rect.left)),
      y: Math.round(finite(rect.y ?? rect.top)),
      width: Math.round(finite(rect.width)),
      height: Math.round(finite(rect.height)),
    },
  };
}

export function selectorFor(element) {
  if (!element || element.nodeType !== 1) return '';
  if (element.id) return `#${String(element.id).replace(/[^a-zA-Z0-9_-]/g, '\\$&')}`;
  const parts = [];
  let node = element;
  while (node && node.nodeType === 1 && parts.length < 5) {
    const tag = String(node.tagName || '').toLowerCase();
    if (tag === 'body' || tag === 'html') {
      parts.unshift(tag);
      break;
    }
    const parent = node.parentElement;
    if (!parent) {
      parts.unshift(tag);
      break;
    }
    const siblings = Array.from(parent.children || []).filter((entry) => entry.tagName === node.tagName);
    parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(node) + 1})` : tag);
    node = parent;
  }
  return parts.join(' > ');
}

function ensureOverlay(win, doc) {
  let host = doc.getElementById(OVERLAY_ID);
  if (host) return host;
  host = doc.createElement('div');
  host.id = OVERLAY_ID;
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = [
    'all: initial',
    'position: fixed',
    'inset: 0',
    'width: 0',
    'height: 0',
    'pointer-events: none',
    `z-index: ${Z_INDEX}`,
  ].join(';');
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      .box { position: fixed; box-sizing: border-box; border: 2px solid #ff7a3d;
        background: rgba(255,122,61,.12); border-radius: 4px; pointer-events: none;
        display: none; }
      .pill { position: fixed; box-sizing: border-box; max-width: 70vw; overflow: hidden;
        text-overflow: ellipsis; white-space: nowrap; padding: 4px 7px; border-radius: 5px;
        background: #1a120d; color: #ffb35c; border: 1px solid rgba(255,122,61,.55);
        font: 11px/1.25 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        pointer-events: none; display: none; box-shadow: 0 8px 24px -12px #000; }
    </style>
    <div class="box" data-kiln-inspector-box></div>
    <div class="pill" data-kiln-inspector-pill></div>
  `;
  (doc.documentElement || doc.body).appendChild(host);
  return host;
}

/**
 * Install the overlay and its capture listeners.
 *
 * @param {Window} win
 * @param {{onSelect?: (payload: object) => void, onHover?: (payload: object|null) => void,
 *   onToggle?: (enabled: boolean) => void, maxSourceDepth?: number,
 *   sourceAttribute?: string, doc?: Document}} [options]
 */
export function installPreviewInspector(win, options = {}) {
  const doc = options.doc || win?.document;
  if (!win || !doc) throw new Error('installPreviewInspector requires a window and document');
  const host = ensureOverlay(win, doc);
  const shadow = host.shadowRoot;
  const box = shadow.querySelector('[data-kiln-inspector-box]');
  const pill = shadow.querySelector('[data-kiln-inspector-pill]');
  let enabled = false;
  let hovered = null;
  let scheduled = false;
  let lastEvent = null;

  function paint(target) {
    if (!enabled || !target || target.nodeType !== 1) {
      box.style.display = 'none';
      pill.style.display = 'none';
      return;
    }
    const rect = target.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.width = `${Math.max(0, rect.width)}px`;
    box.style.height = `${Math.max(0, rect.height)}px`;
    const source = resolveKilnSource(target, options.maxSourceDepth || MAX_SOURCE_DEPTH);
    const label = `<${String(target.tagName || '').toLowerCase()}>${source ? ` ${source.file}:${source.line}` : ' · no source map'}`;
    pill.textContent = label;
    pill.style.display = 'block';
    const top = rect.bottom + 6;
    const left = Math.min(Math.max(4, rect.left), Math.max(4, win.innerWidth - 260));
    pill.style.left = `${left}px`;
    pill.style.top = `${Math.min(top, Math.max(4, win.innerHeight - 28))}px`;
  }

  function onMouseMove(event) {
    if (!enabled) return;
    lastEvent = event;
    if (scheduled) return;
    scheduled = true;
    const run = () => {
      scheduled = false;
      const target = lastEvent?.target;
      if (!target || target === host || target.nodeType !== 1) return;
      if (target === hovered) return;
      hovered = target;
      paint(target);
      if (typeof options.onHover === 'function') options.onHover(buildElementSelection(target, { win }));
    };
    if (typeof win.requestAnimationFrame === 'function') win.requestAnimationFrame(run);
    else win.setTimeout(run, 16);
  }

  function onClick(event) {
    if (!enabled) return;
    const target = event.target;
    if (!target || target === host || target.nodeType !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const payload = buildElementSelection(target, { win });
    if (typeof options.onSelect === 'function') options.onSelect(payload);
    controller.setEnabled(false);
  }

  function onKeyUp(event) {
    if (event.key !== 'Escape' || !enabled) return;
    event.preventDefault();
    controller.setEnabled(false);
  }

  const controller = {
    get enabled() {
      return enabled;
    },
    get overlay() {
      return host;
    },
    setEnabled(value) {
      enabled = value === true;
      if (enabled) {
        ensureOverlay(win, doc);
        doc.documentElement.style.cursor = 'crosshair';
      } else {
        hovered = null;
        doc.documentElement.style.cursor = '';
        if (box) box.style.display = 'none';
        if (pill) pill.style.display = 'none';
      }
      if (typeof options.onToggle === 'function') options.onToggle(enabled);
    },
    toggle() {
      controller.setEnabled(!enabled);
    },
    destroy() {
      win.removeEventListener('mousemove', onMouseMove, true);
      win.removeEventListener('click', onClick, true);
      win.removeEventListener('keyup', onKeyUp, true);
      doc.documentElement.style.cursor = '';
      host.remove();
    },
  };

  win.addEventListener('mousemove', onMouseMove, true);
  win.addEventListener('click', onClick, true);
  win.addEventListener('keyup', onKeyUp, true);
  return controller;
}

export default installPreviewInspector;
