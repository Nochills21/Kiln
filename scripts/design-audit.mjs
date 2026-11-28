// Measure the studio's real pages in a browser instead of judging the source:
// horizontal overflow, unnamed controls, unlabeled images, tap targets, text
// contrast against the background actually painted behind it, and heading order.
//
//   node scripts/design-audit.mjs [base]     (default: the local dev server)
import { chromium } from 'playwright';

const BASE = process.argv[2] || process.env.KILN_BASE || 'http://127.0.0.1:8788';
const PAGES = ['/app', '/home', '/memories', '/settings', '/privacy', '/terms', '/report'];
const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
];

const browser = await chromium.launch();
const context = await browser.newContext();
const page = await context.newPage();

function audit() {
  const parse = (color) => {
    const match = /rgba?\(([^)]+)\)/.exec(color || '');
    if (!match) return null;
    const [r, g, b, a = 1] = match[1].split(',').map((part) => parseFloat(part));
    return { r, g, b, a };
  };
  const luminance = ({ r, g, b }) =>
    [r, g, b]
      .map((value) => value / 255)
      .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
      .reduce((total, value, index) => total + value * [0.2126, 0.7152, 0.0722][index], 0);
  const contrast = (a, b) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };
  const mix = (top, bottom) => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1,
  });
  const backgroundOf = (element) => {
    const layers = [];
    for (let node = element; node; node = node.parentElement) {
      const colour = parse(getComputedStyle(node).backgroundColor);
      if (colour && colour.a > 0) {
        layers.push(colour);
        if (colour.a >= 0.999) break;
      }
    }
    let canvas = { r: 255, g: 255, b: 255, a: 1 };
    for (const layer of layers.reverse()) canvas = mix(layer, canvas);
    return canvas;
  };
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.opacity !== '0';
  };
  const name = (element) =>
    (
      element.getAttribute('aria-label') ||
      element.getAttribute('title') ||
      element.textContent ||
      element.getAttribute('value') ||
      element.getAttribute('alt') ||
      ''
    ).trim();
  // A control is named by a wrapping label or a `for` label too, which is how
  // the studio labels its inputs; counting only textContent flags them wrongly.
  const labelled = (element) => {
    if (element.getAttribute('aria-labelledby') || name(element)) return true;
    if (element.id && document.querySelector(`label[for="${CSS.escape(element.id)}"]`)) return true;
    return Boolean(element.closest('label'));
  };

  const report = { overflow: 0, unnamed: [], noAlt: [], smallTargets: [], lowContrast: [], headings: [] };

  const scroll = document.documentElement;
  report.overflow = Math.max(0, scroll.scrollWidth - scroll.clientWidth);

  for (const element of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, [role=button], [tabindex]:not([tabindex="-1"])')) {
    // Nothing inside a hidden subtree is exposed, so the sign-in gate's heading
    // and controls do not count once the studio is open.
    if (!visible(element) || element.closest('[hidden]')) continue;
    if (!labelled(element)) {
      report.unnamed.push(`${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}`);
    }
    const rect = element.getBoundingClientRect();
    // WCAG 2.2 exempts links set inside a sentence; those follow the text flow.
    // A link counts as inline prose when its parent carries more text than the
    // link itself, rather than when it happens to sit in a paragraph tag.
    const own = element.textContent.trim().length;
    const context = (element.parentElement?.textContent || '').trim().length;
    const inlineLink =
      element.tagName === 'A' &&
      /^(inline|contents)$/.test(getComputedStyle(element).display) &&
      context > own + 10;
    if (!inlineLink && Math.min(rect.width, rect.height) < 24) {
      report.smallTargets.push(
        `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${typeof element.className === 'string' && element.className ? `.${element.className.split(' ')[0]}` : ''} ${Math.round(rect.width)}×${Math.round(rect.height)}`,
      );
    }
  }

  for (const image of document.querySelectorAll('img')) {
    if (visible(image) && !image.hasAttribute('alt')) report.noAlt.push(image.getAttribute('src') || '(inline)');
  }

  for (const element of document.querySelectorAll('p, span, li, a, h1, h2, h3, h4, button, label, small, strong, code, td, th, div')) {
    if (!visible(element)) continue;
    const ownText = [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim());
    if (!ownText) continue;
    const style = getComputedStyle(element);
    const foreground = parse(style.color);
    if (!foreground || foreground.a === 0) continue;
    const background = backgroundOf(element);
    const size = parseFloat(style.fontSize);
    const bold = parseInt(style.fontWeight, 10) >= 700;
    const large = size >= 24 || (bold && size >= 18.66);
    const ratio = contrast(foreground.a < 1 ? mix(foreground, background) : foreground, background);
    const minimum = large ? 3 : 4.5;
    if (ratio < minimum) {
      report.lowContrast.push(
        `${element.tagName.toLowerCase()}${element.className && typeof element.className === 'string' ? `.${element.className.split(' ')[0]}` : ''} ${ratio.toFixed(2)}<${minimum} "${name(element).slice(0, 42)}"`,
      );
    }
  }

  // Only headings that are actually rendered count: the signed-out gate lays
  // its document over the studio, so both live in the DOM at once.
  const levels = [...document.querySelectorAll('h1, h2, h3, h4')]
    .filter((heading) => !heading.closest('[hidden]') && visible(heading))
    .map((heading) => Number(heading.tagName[1]));
  const h1Count = levels.filter((level) => level === 1).length;
  if (h1Count !== 1) report.headings.push(`${h1Count} h1 elements`);
  let previous = levels[0] || 0;
  for (const level of levels.slice(1)) {
    if (level - previous > 1) report.headings.push(`h${previous} jumps to h${level}`);
    previous = level;
  }

  return report;
}

let problems = 0;
for (const viewport of VIEWPORTS) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  for (const path of PAGES) {
    // Not `networkidle`: the studio keeps a service worker and status polling
    // alive, so the network never goes quiet and the wait would time out.
    await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
    await page.waitForTimeout(600);
    const report = await page.evaluate(audit);
    const found = [
      report.overflow ? `overflow ${report.overflow}px` : '',
      ...report.unnamed.map((item) => `unnamed ${item}`),
      ...report.noAlt.map((item) => `no alt ${item}`),
      ...report.smallTargets.map((item) => `small ${item}`),
      ...report.lowContrast.map((item) => `contrast ${item}`),
      ...report.headings.map((item) => `headings ${item}`),
    ].filter(Boolean);
    problems += found.length;
    console.log(`${viewport.name.padEnd(8)} ${path.padEnd(11)} ${found.length ? '' : 'clean'}`);
    for (const item of [...new Set(found)].slice(0, 12)) console.log(`  · ${item}`);
  }
}

console.log(`\n${problems} finding(s)`);
await browser.close();
