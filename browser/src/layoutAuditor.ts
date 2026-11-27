import type { Page } from 'playwright';
import type { UIDefectCategory, UIDefectSeverity } from './uiTypes.js';

/**
 * Stage B: objective, in-page visual geometry and contrast auditing.
 *
 * Everything here is computed from the rendered DOM. No model guesses at a
 * layout bug: the report names the element, the measured geometry, and the
 * expected constraint so the repair prompt can act on facts.
 */

export interface LayoutDefectSeed {
  source: 'layout' | 'accessibility' | 'runtime' | 'network' | 'console';
  severity: UIDefectSeverity;
  category: UIDefectCategory;
  selector: string;
  aria_context: string;
  evidence: string;
  expected: string;
  suggested_fix: string;
}

export interface LayoutFacts {
  title: string;
  url: string;
  blank: boolean;
  frameworkOverlay: boolean;
  overflow: boolean;
  overflowElements: number;
  unstyled: boolean;
  visibleElements: number;
  interactiveControls: number;
  images: number;
  brokenImages: number;
  textNodes: number;
  contrastFailures: number;
}

export interface LayoutAuditResult {
  defects: LayoutDefectSeed[];
  facts: LayoutFacts;
}

interface InPageLimits {
  maxOverflow: number;
  maxClipping: number;
  maxOverlap: number;
  maxContrast: number;
  maxMedia: number;
  maxControls: number;
  maxText: number;
}

function auditInPage(limits: InPageLimits): {
  defects: LayoutDefectSeed[];
  facts: LayoutFacts;
} {
  const defects: LayoutDefectSeed[] = [];
  const seen = new Set<string>();

  const clean = (value: string, limit = 140): string =>
    value.replace(/\s+/g, ' ').replace(/["\n\r\t]/g, "'").trim().slice(0, limit);

  const cssPath = (element: Element): string => {
    if (element.id) return `#${CSS.escape(element.id)}`;
    const parts: string[] = [];
    let node: Element | null = element;
    while (node && node.nodeType === Node.ELEMENT_NODE && parts.length < 5) {
      const tag = node.tagName.toLowerCase();
      if (tag === 'body' || tag === 'html') {
        parts.unshift(tag);
        break;
      }
      const parent: Element | null = node.parentElement;
      if (!parent) {
        parts.unshift(tag);
        break;
      }
      const siblings = Array.from(parent.children).filter(
        (entry: Element) => entry.tagName === node!.tagName,
      );
      parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(node) + 1})` : tag);
      node = parent;
    }
    return parts.join(' > ');
  };

  const styleOf = (element: Element): CSSStyleDeclaration => getComputedStyle(element);

  const visible = (element: Element): boolean => {
    const style = styleOf(element);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse' ||
      Number(style.opacity) === 0
    ) {
      return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0.5 && rect.height > 0.5;
  };

  const ariaName = (element: Element): string => {
    const aria = element.getAttribute('aria-label');
    if (aria) return clean(aria, 80);
    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) {
      const label = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent || '')
        .join(' ');
      if (label.trim()) return clean(label, 80);
    }
    const title = element.getAttribute('title');
    if (title) return clean(title, 80);
    const alt = element.getAttribute('alt');
    if (alt) return clean(alt, 80);
    return clean(element.textContent || '', 80);
  };

  const contextFor = (element: Element): string => {
    const role = element.getAttribute('role') || element.tagName.toLowerCase();
    const name = ariaName(element);
    return name ? `${role} "${name}"` : role;
  };

  const add = (
    seed: Omit<LayoutDefectSeed, 'source' | 'selector' | 'aria_context'> & {
      source?: LayoutDefectSeed['source'];
      selector?: string;
      aria_context?: string;
    },
  ): void => {
    const key = `${seed.category}|${seed.selector || ''}|${seed.evidence}`;
    if (seen.has(key) || defects.length >= 120) return;
    seen.add(key);
    defects.push({
      source: seed.source || 'layout',
      severity: seed.severity,
      category: seed.category,
      selector: seed.selector || '',
      aria_context: seed.aria_context || '',
      evidence: seed.evidence,
      expected: seed.expected,
      suggested_fix: seed.suggested_fix,
    });
  };

  const addForElement = (
    element: Element,
    seed: {
      severity: UIDefectSeverity;
      category: UIDefectCategory;
      evidence: string;
      expected: string;
      suggested_fix: string;
    },
  ): void => {
    add({ ...seed, selector: cssPath(element), aria_context: contextFor(element) });
  };

  const root =
    (document.querySelector('#root, #app, #__next, [data-root]') as HTMLElement | null) ||
    document.body;
  const allVisible = root
    ? [root, ...Array.from(root.querySelectorAll('*'))].filter(visible)
    : [];
  const bodyText = clean(root?.textContent || '', 200_000);
  const mediaCount = allVisible.filter((element) =>
    ['IMG', 'SVG', 'CANVAS', 'VIDEO', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA'].includes(element.tagName),
  ).length;

  const overlay = Array.from(
    document.querySelectorAll(
      'vite-error-overlay, .vite-error-overlay, #vite-error-overlay, [data-nextjs-dialog], nextjs-portal, .webpack-dev-server-client-overlay, .react-error-overlay',
    ),
  ).find((element) => visible(element));
  const frameworkOverlay = Boolean(overlay);
  if (overlay) {
    addForElement(overlay, {
      severity: 'BLOCKER',
      category: 'framework-overlay',
      evidence: `framework error overlay is visible (${clean(overlay.textContent || 'unknown', 160)})`,
      expected: 'the app renders without a bundler, HMR, or framework error overlay',
      suggested_fix: 'Fix the compile/runtime error shown by the overlay before styling the page.',
    });
  }

  const blank = !bodyText && mediaCount === 0;
  if (blank) {
    add({
      severity: 'BLOCKER',
      category: 'blank-render',
      selector: root ? cssPath(root) : 'body',
      aria_context: 'page root',
      evidence: 'the root mounted no visible text or media with non-zero geometry',
      expected: 'the root contains visible application content after load',
      suggested_fix:
        'Check the mount call, the root element id, and any render-time exception; then render a visible loading or empty state.',
    });
  }

  // ---- horizontal overflow -------------------------------------------------
  // Mobile emulation may expand innerWidth to fit fixed content while the
  // visual/layout viewport remains 390px. Compare against both so a fixed
  // 600px child is still detected as mobile overflow.
  const viewportWidth =
    Math.round(window.visualViewport?.width || 0) ||
    document.documentElement.clientWidth ||
    window.innerWidth;
  const scrollWidth = Math.max(
    document.documentElement.scrollWidth,
    document.body?.scrollWidth || 0,
    document.scrollingElement?.scrollWidth || 0,
  );
  const overflow = scrollWidth > viewportWidth + 1;
  const overflowElements: Element[] = [];
  if (overflow) {
    for (const element of [document.body, ...Array.from(document.body.querySelectorAll('*'))]) {
      if (!element || !visible(element)) continue;
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (rect.right > viewportWidth + 1 || rect.left < -1) {
        const style = styleOf(element);
        if (style.position === 'fixed' && Number(style.opacity) === 0) continue;
        overflowElements.push(element);
        if (overflowElements.length >= limits.maxOverflow) break;
      }
    }
  }
  for (const element of overflowElements) {
    const rect = element.getBoundingClientRect();
    addForElement(element, {
      severity: 'MAJOR',
      category: 'horizontal-overflow',
      evidence: `document scrollWidth ${scrollWidth}px exceeds viewport ${viewportWidth}px; element is ${Math.round(
        rect.width,
      )}px wide and spans x=${Math.round(rect.left)}..${Math.round(rect.right)}`,
      expected: `all content fits within the ${viewportWidth}px viewport without horizontal scrolling`,
      suggested_fix:
        'Constrain the element with max-width: 100%, allow flex/grid children to shrink (min-width: 0), and remove fixed widths that exceed the viewport.',
    });
  }

  // ---- clipped text --------------------------------------------------------
  let clipping = 0;
  for (const element of allVisible) {
    if (clipping >= limits.maxClipping) break;
    const tag = element.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'SCRIPT', 'STYLE'].includes(tag)) continue;
    const directText = Array.from(element.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent || '')
      .join(' ')
      .trim();
    if (directText.length < 2) continue;
    const style = styleOf(element);
    const clipsX = ['hidden', 'clip'].includes(style.overflowX);
    const clipsY = ['hidden', 'clip'].includes(style.overflowY);
    if (!clipsX && !clipsY) continue;
    const ellipsis = style.textOverflow === 'ellipsis';
    const xClipped = clipsX && element.scrollWidth > element.clientWidth + 4 && !ellipsis;
    const yClipped = clipsY && element.scrollHeight > element.clientHeight + 4;
    if (!xClipped && !yClipped) continue;
    clipping += 1;
    addForElement(element, {
      severity: 'MAJOR',
      category: 'text-clipping',
      evidence: `${xClipped ? `scrollWidth ${element.scrollWidth} > clientWidth ${element.clientWidth}` : ''}${
        xClipped && yClipped ? '; ' : ''
      }${yClipped ? `scrollHeight ${element.scrollHeight} > clientHeight ${element.clientHeight}` : ''} while overflow is clipped`,
      expected: 'text is fully readable, or an intentional single-line ellipsis is used',
      suggested_fix:
        'Remove the fixed height/width or hidden overflow, or use text-overflow: ellipsis with white-space: nowrap for intentional truncation.',
    });
  }

  // ---- overlapping controls and sibling text ------------------------------
  const inViewport = (rect: DOMRect): boolean =>
    rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < viewportWidth;

  const overlayIntentional = (element: Element): boolean => {
    if (element.closest('[role="dialog"], [aria-modal="true"], .modal, .popover, .dropdown, [data-radix-popper-content-wrapper]')) {
      return true;
    }
    const style = styleOf(element);
    if (style.pointerEvents === 'none') return true;
    return style.position === 'fixed' || style.position === 'sticky';
  };

  const intersects = (a: DOMRect, b: DOMRect): boolean =>
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

  const controls = Array.from(
    document.querySelectorAll(
      'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="tab"], [role="menuitem"]',
    ),
  )
    .filter((element) => visible(element) && inViewport(element.getBoundingClientRect()))
    .slice(0, limits.maxControls);

  let overlaps = 0;
  for (let i = 0; i < controls.length && overlaps < limits.maxOverlap; i += 1) {
    for (let j = i + 1; j < controls.length && overlaps < limits.maxOverlap; j += 1) {
      const a = controls[i];
      const b = controls[j];
      if (a.contains(b) || b.contains(a)) continue;
      if (overlayIntentional(a) || overlayIntentional(b)) continue;
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      if (!intersects(ra, rb)) continue;
      const width = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const height = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      const intersection = width * height;
      const smaller = Math.min(ra.width * ra.height, rb.width * rb.height);
      // More than 15% of the smaller control is covered: enough to steal taps.
      if (smaller <= 0 || intersection <= smaller * 0.15) continue;
      overlaps += 1;
      add({
        severity: 'MAJOR',
        category: 'element-overlap',
        selector: cssPath(b),
        aria_context: `${contextFor(a)} and ${contextFor(b)}`,
        evidence: `interactive controls overlap ${Math.round(width)}x${Math.round(height)}px`,
        expected: 'interactive controls have separate, non-overlapping click targets',
        suggested_fix:
          'Fix the parent flex/grid layout or the negative margin/absolute offset; give each control its own grid row or column and enough gap.',
      });
    }
  }

  const textBlocks = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6, p, li, label, blockquote'))
    .filter((element) => visible(element) && inViewport(element.getBoundingClientRect()))
    .slice(0, limits.maxText);
  for (let i = 0; i < textBlocks.length && overlaps < limits.maxOverlap; i += 1) {
    for (let j = i + 1; j < textBlocks.length && overlaps < limits.maxOverlap; j += 1) {
      const a = textBlocks[i];
      const b = textBlocks[j];
      if (a.parentElement !== b.parentElement) continue;
      if (overlayIntentional(a) || overlayIntentional(b)) continue;
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      if (!intersects(ra, rb)) continue;
      const width = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const height = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      const intersection = width * height;
      const smaller = Math.min(ra.width * ra.height, rb.width * rb.height);
      // More than 15% of the smaller control is covered: enough to steal taps.
      if (smaller <= 0 || intersection <= smaller * 0.15) continue;
      overlaps += 1;
      add({
        severity: 'MAJOR',
        category: 'element-overlap',
        selector: cssPath(b),
        aria_context: `${contextFor(a)} and ${contextFor(b)}`,
        evidence: `sibling text blocks overlap ${Math.round(width)}x${Math.round(height)}px`,
        expected: 'sibling text blocks flow without colliding',
        suggested_fix:
          'Remove the absolute/negative-margin positioning and let the parent flex/grid container allocate space between the blocks.',
      });
    }
  }

  // ---- broken media and degenerate controls --------------------------------
  let brokenImages = 0;
  let mediaDefects = 0;
  for (const image of Array.from(document.querySelectorAll('img'))) {
    if (mediaDefects >= limits.maxMedia) break;
    if (image.complete && image.naturalWidth === 0) {
      brokenImages += 1;
      mediaDefects += 1;
      addForElement(image, {
        severity: 'MAJOR',
        category: 'broken-asset',
        evidence: `image is complete with naturalWidth 0 (src="${clean(image.getAttribute('src') || '', 120)}")`,
        expected: 'the image loads, or an inline/deterministic replacement is used',
        suggested_fix:
          'Replace the unverified URL with a checked local asset or inline SVG; never hotlink an unchecked remote image.',
      });
    }
  }
  for (const svg of Array.from(document.querySelectorAll('svg'))) {
    if (mediaDefects >= limits.maxMedia) break;
    const rect = svg.getBoundingClientRect();
    const empty = !svg.children.length && !(svg.textContent || '').trim();
    const degenerate = rect.width === 0 || rect.height === 0;
    // An empty SVG is broken whether it is visibly sized or collapsed to 0x0.
    if (!empty || (!visible(svg) && !degenerate)) continue;
    mediaDefects += 1;
    addForElement(svg, {
      severity: 'MINOR',
      category: 'broken-asset',
      evidence: degenerate
        ? `empty SVG has a degenerate ${Math.round(rect.width)}x${Math.round(rect.height)} bounding box`
        : 'visible SVG has no child geometry and renders empty',
      expected: 'icons contain real path/shape geometry',
      suggested_fix: 'Use a complete icon from the project icon set, or remove the empty SVG.',
    });
  }
  for (const control of controls) {
    if (mediaDefects >= limits.maxMedia) break;
    if (control.tagName === 'INPUT' && (control as HTMLInputElement).type === 'hidden') continue;
    const rect = control.getBoundingClientRect();
    if (rect.width < 16 || rect.height < 16) {
      mediaDefects += 1;
      addForElement(control, {
        severity: 'MAJOR',
        category: 'zero-size-control',
        evidence: `visible control is ${Math.round(rect.width)}x${Math.round(rect.height)}px`,
        expected: 'interactive controls are at least 16x16px and visibly clickable',
        suggested_fix: 'Give the control explicit padding or min-width/min-height so its hit area is usable.',
      });
    } else if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= viewportWidth || rect.top >= window.innerHeight) {
      mediaDefects += 1;
      addForElement(control, {
        severity: 'MAJOR',
        category: 'zero-size-control',
        evidence: `control is pushed completely outside the viewport at x=${Math.round(rect.left)}, y=${Math.round(rect.top)}`,
        expected: 'interactive controls remain inside the visible viewport',
        suggested_fix: 'Fix the absolute/transform offset or the overflow container that pushes the control off-screen.',
      });
    }
  }

  // ---- WCAG contrast -------------------------------------------------------
  interface Color {
    r: number;
    g: number;
    b: number;
    a: number;
  }
  const parseColor = (value: string): Color | null => {
    const match = value.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
    if (!match) return null;
    return {
      r: Number(match[1]),
      g: Number(match[2]),
      b: Number(match[3]),
      a: match[4] === undefined ? 1 : Number(match[4]),
    };
  };
  const blend = (top: Color, bottom: Color): Color => {
    const alpha = Math.max(0, Math.min(1, top.a));
    return {
      r: top.r * alpha + bottom.r * (1 - alpha),
      g: top.g * alpha + bottom.g * (1 - alpha),
      b: top.b * alpha + bottom.b * (1 - alpha),
      a: 1,
    };
  };
  const background = (element: Element): Color => {
    const chain: Element[] = [];
    let node: Element | null = element;
    while (node) {
      chain.unshift(node);
      node = node.parentElement;
    }
    let color: Color = { r: 255, g: 255, b: 255, a: 1 };
    for (const entry of chain) {
      const parsed = parseColor(styleOf(entry).backgroundColor);
      if (parsed && parsed.a > 0) color = blend(parsed, color);
    }
    return color;
  };
  const luminance = (color: Color): number => {
    const channel = (value: number): number => {
      const normalized = value / 255;
      return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
  };
  const ratio = (a: Color, b: Color): number => {
    const l1 = luminance(a);
    const l2 = luminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(parent.tagName)) {
        return NodeFilter.FILTER_REJECT;
      }
      return (node.textContent || '').trim().length > 1
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT;
    },
  });
  const contrastParents = new Set<Element>();
  let textNodes = 0;
  let contrastFailures = 0;
  while (walker.nextNode()) {
    textNodes += 1;
    const parent = walker.currentNode.parentElement;
    if (!parent || contrastParents.has(parent)) continue;
    contrastParents.add(parent);
    if (contrastParents.size > limits.maxContrast) break;
    if (!visible(parent)) continue;
    const style = styleOf(parent);
    if (Number(style.opacity) < 0.1) continue;
    const fg = parseColor(style.color);
    if (!fg || fg.a === 0) continue;
    const bg = background(parent);
    const effective = blend(fg, bg);
    const measured = ratio(effective, bg);
    const fontSize = Number.parseFloat(style.fontSize) || 16;
    const weight = Number.parseInt(style.fontWeight, 10) || 400;
    const large = fontSize >= 24 || (fontSize >= 18.66 && weight >= 700);
    const required = large ? 3 : 4.5;
    if (measured + 0.01 >= required) continue;
    contrastFailures += 1;
    const snippet = clean(parent.textContent || '', 70);
    addForElement(parent, {
      severity: 'MAJOR',
      category: 'contrast',
      evidence: `contrast ${measured.toFixed(2)}:1 is below ${required}:1 for ${large ? 'large' : 'normal'} text ("${snippet}")`,
      expected: `text reaches at least ${required}:1 against its resolved background`,
      suggested_fix:
        'Use the design brief text token with sufficient contrast, or darken/lighten the surface token; do not override the pair with arbitrary hex values.',
    });
  }

  // ---- stylesheet sanity ---------------------------------------------------
  const styleSheets = Array.from(document.styleSheets);
  const styleTags = document.querySelectorAll('style, link[rel="stylesheet"]').length;
  const unstyled =
    styleSheets.length === 0 &&
    styleTags === 0 &&
    allVisible.length > 2 &&
    !document.querySelector('[style]');
  if (unstyled) {
    add({
      severity: 'MAJOR',
      category: 'unstyled-document',
      selector: 'html',
      aria_context: 'document styles',
      evidence: `${allVisible.length} visible elements are rendered with browser-default styles and no stylesheet is present`,
      expected: 'the project stylesheet or utility CSS entry is loaded',
      suggested_fix:
        'Import the CSS entry from the app root and verify the Tailwind/PostCSS pipeline outputs a stylesheet.',
    });
  }

  return {
    defects,
    facts: {
      title: clean(document.title, 120),
      url: location.href,
      blank,
      frameworkOverlay,
      overflow,
      overflowElements: overflowElements.length,
      unstyled,
      visibleElements: allVisible.length,
      interactiveControls: controls.length,
      images: document.querySelectorAll('img').length,
      brokenImages,
      textNodes,
      contrastFailures,
    },
  };
}

export async function auditLayout(page: Page): Promise<LayoutAuditResult> {
  return page.evaluate(auditInPage, {
    maxOverflow: 8,
    maxClipping: 10,
    maxOverlap: 10,
    maxContrast: 240,
    maxMedia: 12,
    maxControls: 140,
    maxText: 90,
  }) as Promise<LayoutAuditResult>;
}
