import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type {
  A11yNode,
  A11ySnapshot,
  NetworkFailure,
  QADiagnostic,
  QAFailureReport,
} from './types.js';

/**
 * Layer 2: isolated Playwright verification.
 *
 * A QA browser is a fresh process/context with no storage state. Its request
 * router allows the preview origin only, so generated code cannot exfiltrate
 * data to the internet. Verification uses text and the DOM, never screenshots.
 */

const DEFAULT_TIMEOUT = 15_000;
const SETTLE_MS = 180;

export interface QAVerificationOptions {
  previewUrl: string;
  browser?: Browser;
  timeoutMs?: number;
  maxSnapshotChars?: number;
}

export interface QAReportBundle {
  report: QAFailureReport;
  page?: Page;
}

interface PageErrors {
  exceptions: { message: string; stack?: string }[];
  console: string[];
  network: NetworkFailure[];
  extra: QADiagnostic[];
}

function formatError(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) return { message: error.message, stack: error.stack };
  return { message: String(error) };
}

export async function launchQaBrowser(): Promise<Browser> {
  const channel = process.env.KILN_BROWSER_CHANNEL || 'chrome';
  try {
    return await chromium.launch({
      channel,
      headless: true,
      args: ['--disable-dev-shm-usage', '--no-first-run', '--disable-background-networking'],
    });
  } catch (error) {
    // A machine without Chrome can still use a Playwright-installed Chromium.
    try {
      return await chromium.launch({ headless: true });
    } catch {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `QA browser unavailable (${channel}). Install Chrome or run "npx playwright install chromium". ${detail}`,
      );
    }
  }
}

export function previewOrigin(previewUrl: string): string {
  const url = new URL(previewUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('QA previewUrl must be an http(s) URL');
  }
  return url.origin;
}

/** Only the preview origin may receive requests. data/blob are inert and allowed. */
export async function lockContextToPreview(
  context: BrowserContext,
  origin: string,
  onBlocked?: (url: string) => void,
): Promise<void> {
  await context.route('**/*', async (route) => {
    const requestUrl = route.request().url();
    if (requestUrl.startsWith('data:') || requestUrl.startsWith('blob:')) {
      await route.continue();
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(requestUrl);
    } catch {
      await route.abort('blockedbyclient');
      return;
    }
    if (parsed.origin === origin) {
      await route.continue();
      return;
    }
    onBlocked?.(parsed.toString());
    await route.abort('blockedbyclient');
  });
}

function localUrl(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

function attachListeners(page: Page, origin: string, errors: PageErrors): void {
  page.on('pageerror', (error) => errors.exceptions.push(formatError(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.console.push(message.text() || 'console.error');
  });
  page.on('response', (response) => {
    if (response.status() < 400 || !localUrl(response.url(), origin)) return;
    errors.network.push({
      url: response.url(),
      status: response.status(),
      method: response.request().method(),
    });
  });
  page.on('requestfailed', (request) => {
    if (!localUrl(request.url(), origin)) return;
    errors.network.push({
      url: request.url(),
      status: 0,
      method: request.method(),
    });
  });
}

function resetErrors(errors: PageErrors): void {
  errors.exceptions.length = 0;
  errors.console.length = 0;
  errors.network.length = 0;
  errors.extra.length = 0;
}

function diagnosticsFrom(errors: PageErrors, blank: boolean, navigationError?: string): QADiagnostic[] {
  const diagnostics: QADiagnostic[] = [];
  for (const exception of errors.exceptions) {
    diagnostics.push({
      stage: 'runtime',
      code: 'RUNTIME_EXCEPTION',
      message: exception.message,
      stack: exception.stack,
    });
  }
  for (const message of errors.console) {
    diagnostics.push({ stage: 'console', code: 'CONSOLE_ERROR', message });
  }
  const seen = new Set<string>();
  for (const failure of errors.network) {
    const key = `${failure.method} ${failure.url} ${failure.status}`;
    if (seen.has(key)) continue;
    seen.add(key);
    diagnostics.push({
      stage: 'network',
      code: 'NETWORK_ERROR',
      message: `${failure.method} ${failure.url} returned ${failure.status || 'a network failure'}`,
      url: failure.url,
      status: failure.status,
    });
  }
  if (blank) {
    diagnostics.push({
      stage: 'blank',
      code: 'BLANK_SCREEN',
      message: 'The page mounted no visible content with a non-zero bounding box.',
    });
  }
  diagnostics.push(...errors.extra);
  if (navigationError) {
    diagnostics.push({ stage: 'navigation', code: 'NAVIGATION_FAILED', message: navigationError });
  }
  return diagnostics;
}

async function blankScreen(page: Page): Promise<boolean> {
  try {
    const result = await page.evaluate(() => {
      const explicit = ['#root', '#app', '#__next', '[data-root]']
        .map((selector) => document.querySelector(selector))
        .find(Boolean) as HTMLElement | null;
      const root = explicit || document.body;
      if (!root) {
        return { rootFound: false, visibleElements: 0, textLength: 0, media: 0 };
      }
      const visible = (element: Element): boolean => {
        const style = getComputedStyle(element);
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          style.visibility === 'collapse' ||
          Number(style.opacity) === 0
        ) {
          return false;
        }
        const rect = element.getBoundingClientRect();
        return rect.width > 1 && rect.height > 1;
      };
      const all = [root, ...root.querySelectorAll('*')];
      const visibleElements = all.filter(visible);
      const textLength = (root.textContent || '').replace(/\s+/g, ' ').trim().length;
      const media = visibleElements.filter((element) =>
        ['IMG', 'SVG', 'CANVAS', 'VIDEO', 'INPUT', 'BUTTON'].includes(element.tagName),
      ).length;
      return {
        rootFound: Boolean(explicit) || document.body.children.length > 0,
        visibleElements: visibleElements.length,
        textLength,
        media,
      };
    });
    return (
      !result.rootFound ||
      (result.textLength === 0 && result.media === 0 && result.visibleElements <= 1)
    );
  } catch {
    return true;
  }
}

/**
 * Deterministic accessibility text with stable refs. Refs are written onto the
 * DOM as data-kiln-ref so qa_click / qa_fill can address exactly what the model
 * saw. No image or screenshot data crosses this boundary.
 */
export async function serializeAccessibilityTree(
  page: Page,
  { maxNodes = 140, maxChars = 7_000 }: { maxNodes?: number; maxChars?: number } = {},
): Promise<A11ySnapshot> {
  try {
    return await page.evaluate(
      ({ maxNodes: nodeLimit, maxChars: charLimit }) => {
        const interactiveTags = new Set([
          'BUTTON',
          'A',
          'INPUT',
          'TEXTAREA',
          'SELECT',
          'OPTION',
          'SUMMARY',
          'DETAILS',
        ]);
        const landmarks: Record<string, string> = {
          NAV: 'navigation',
          MAIN: 'main',
          HEADER: 'banner',
          FOOTER: 'contentinfo',
          ASIDE: 'complementary',
          FORM: 'form',
          SECTION: 'region',
          ARTICLE: 'article',
          UL: 'list',
          OL: 'list',
          LI: 'listitem',
          TABLE: 'table',
          TR: 'row',
          TD: 'cell',
          TH: 'columnheader',
          H1: 'heading',
          H2: 'heading',
          H3: 'heading',
          H4: 'heading',
          H5: 'heading',
          H6: 'heading',
          IMG: 'img',
        };

        const visible = (element: Element): boolean => {
          const style = getComputedStyle(element);
          if (
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            style.visibility === 'collapse' ||
            Number(style.opacity) === 0
          ) {
            return false;
          }
          const rect = element.getBoundingClientRect();
          return rect.width > 1 && rect.height > 1;
        };

        const clean = (value: string, limit = 90): string =>
          value.replace(/\s+/g, ' ').replace(/["\n\r\t]/g, "'").trim().slice(0, limit);

        const roleFor = (element: Element): string => {
          const explicit = element.getAttribute('role');
          if (explicit) return explicit.trim().toLowerCase();
          const tag = element.tagName;
          if (tag === 'A') return element.hasAttribute('href') ? 'link' : '';
          if (tag === 'INPUT') {
            const type = ((element as HTMLInputElement).type || 'text').toLowerCase();
            if (type === 'hidden') return '';
            if (type === 'checkbox') return 'checkbox';
            if (type === 'radio') return 'radio';
            if (type === 'range') return 'slider';
            if (type === 'submit' || type === 'button' || type === 'reset') return 'button';
            return 'textbox';
          }
          if (tag === 'TEXTAREA') return 'textbox';
          if (tag === 'SELECT') return 'combobox';
          if (tag === 'BUTTON') return 'button';
          return landmarks[tag] || '';
        };

        const nameFor = (element: Element): string => {
          const aria = element.getAttribute('aria-label');
          if (aria) return clean(aria);
          const labelledBy = element.getAttribute('aria-labelledby');
          if (labelledBy) {
            const text = labelledBy
              .split(/\s+/)
              .map((id) => document.getElementById(id)?.textContent || '')
              .join(' ');
            if (text.trim()) return clean(text);
          }
          if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
            const placeholder = element.getAttribute('placeholder');
            if (placeholder) return clean(placeholder);
            const id = element.id;
            if (id) {
              const label = document.querySelector(`label[for="${CSS.escape(id)}"]`);
              if (label?.textContent?.trim()) return clean(label.textContent);
            }
            const wrapping = element.closest('label');
            if (wrapping?.textContent?.trim()) return clean(wrapping.textContent);
            if (element.getAttribute('title')) return clean(element.getAttribute('title') || '');
            if (element instanceof HTMLInputElement && element.value) return clean(element.value);
          }
          const alt = element.getAttribute('alt');
          if (alt) return clean(alt);
          if (element.getAttribute('title')) return clean(element.getAttribute('title') || '');
          const tag = element.tagName;
          if (interactiveTags.has(tag) || tag.startsWith('H')) {
            return clean(element.textContent || '');
          }
          return '';
        };

        for (const old of document.querySelectorAll('[data-kiln-ref]')) {
          old.removeAttribute('data-kiln-ref');
        }

        const nodes: { ref: string; role: string; name: string; tag: string }[] = [];
        let eligible = 0;
        for (const element of document.querySelectorAll('body *')) {
          if (!visible(element)) continue;
          const role = roleFor(element);
          if (!role) continue;
          const name = nameFor(element);
          if (!name && !['main', 'navigation', 'banner', 'contentinfo', 'region', 'form'].includes(role)) {
            continue;
          }
          eligible += 1;
          if (nodes.length >= nodeLimit) continue;
          const ref = `e${nodes.length + 1}`;
          element.setAttribute('data-kiln-ref', ref);
          nodes.push({ ref, role, name: name || role, tag: element.tagName.toLowerCase() });
        }

        const lines: string[] = [];
        for (const node of nodes) {
          const line = `[ref=${node.ref}] ${node.role} "${node.name}"`;
          if (lines.join('\n').length + line.length > charLimit) break;
          lines.push(line);
        }
        const text = lines.join('\n');
        return {
          text,
          nodes,
          truncated: eligible > nodes.length || text.length >= charLimit,
          count: eligible,
        };
      },
      { maxNodes, maxChars },
    );
  } catch {
    return { text: '', nodes: [], truncated: false, count: 0 };
  }
}

export async function collectReport(
  page: Page,
  origin: string,
  errors: PageErrors,
  startedAt: number,
  navigationError?: string,
): Promise<QAFailureReport> {
  const blank = await blankScreen(page);
  const snapshot = await serializeAccessibilityTree(page);
  const diagnostics = diagnosticsFrom(errors, blank, navigationError);
  const title = await page.title().catch(() => '');
  return {
    ok: diagnostics.length === 0,
    url: page.url(),
    title,
    checkedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    diagnostics,
    consoleErrors: [...errors.console],
    networkErrors: [...errors.network],
    blank,
    snapshot,
  };
}

export async function runQAVerification({
  previewUrl,
  browser: provided,
  timeoutMs = DEFAULT_TIMEOUT,
}: QAVerificationOptions): Promise<QAFailureReport> {
  const origin = previewOrigin(previewUrl);
  const started = Date.now();
  const browser = provided || (await launchQaBrowser());
  const ownsBrowser = !provided;
  const context = await browser.newContext({
    serviceWorkers: 'block',
    acceptDownloads: false,
    javaScriptEnabled: true,
    viewport: { width: 1280, height: 800 },
  });
  const errors: PageErrors = { exceptions: [], console: [], network: [], extra: [] };
  await lockContextToPreview(context, origin, (url) => {
    if (errors.extra.some((diagnostic) => diagnostic.code === 'EXTERNAL_REQUEST_BLOCKED' && diagnostic.url === url)) {
      return;
    }
    errors.extra.push({
      stage: 'network',
      code: 'EXTERNAL_REQUEST_BLOCKED',
      message: `Blocked request outside the preview origin: ${url}`,
      url,
    });
  });
  const page = await context.newPage();
  attachListeners(page, origin, errors);

  let navigationError: string | undefined;
  try {
    await page.goto(previewUrl, { waitUntil: 'networkidle', timeout: timeoutMs });
    await page.waitForTimeout(SETTLE_MS);
  } catch (error) {
    navigationError = formatError(error).message;
  }

  const report = await collectReport(page, origin, errors, started, navigationError);
  await context.close().catch(() => {});
  if (ownsBrowser) await browser.close().catch(() => {});
  return report;
}

/**
 * Stateful QA session for multi-step smoke tests. Each session has its own
 * browser/context and the same localhost-only network guard.
 */
export class QASession {
  private readonly base: URL;
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private errors: PageErrors = { exceptions: [], console: [], network: [], extra: [] };
  private startedAt = Date.now();

  constructor(private readonly previewUrl: string) {
    this.base = new URL(previewUrl);
    previewOrigin(previewUrl);
  }

  private async ensure(): Promise<Page> {
    if (this.page) return this.page;
    this.browser = await launchQaBrowser();
    this.context = await this.browser.newContext({
      serviceWorkers: 'block',
      acceptDownloads: false,
      viewport: { width: 1280, height: 800 },
    });
    await lockContextToPreview(this.context, this.base.origin, (url) => {
      if (this.errors.extra.some((diagnostic) => diagnostic.code === 'EXTERNAL_REQUEST_BLOCKED' && diagnostic.url === url)) {
        return;
      }
      this.errors.extra.push({
        stage: 'network',
        code: 'EXTERNAL_REQUEST_BLOCKED',
        message: `Blocked request outside the preview origin: ${url}`,
        url,
      });
    });
    this.page = await this.context.newPage();
    attachListeners(this.page, this.base.origin, this.errors);
    return this.page;
  }

  private reset(): void {
    resetErrors(this.errors);
    this.startedAt = Date.now();
  }

  private async settle(): Promise<void> {
    const page = await this.ensure();
    await page.waitForTimeout(SETTLE_MS);
    await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
  }

  async snapshot(): Promise<A11ySnapshot> {
    return serializeAccessibilityTree(await this.ensure());
  }

  async report(navigationError?: string): Promise<QAFailureReport> {
    const page = await this.ensure();
    return collectReport(page, this.base.origin, this.errors, this.startedAt, navigationError);
  }

  async openRoute(path: string): Promise<QAFailureReport> {
    const page = await this.ensure();
    const target = /^https?:\/\//i.test(path) ? new URL(path) : new URL(path || '/', this.base);
    if (target.origin !== this.base.origin) {
      this.reset();
      return this.report('qa_open_route may only navigate inside the preview origin');
    }
    this.reset();
    let navigationError: string | undefined;
    try {
      await page.goto(target.toString(), { waitUntil: 'networkidle', timeout: DEFAULT_TIMEOUT });
      await page.waitForTimeout(SETTLE_MS);
    } catch (error) {
      navigationError = formatError(error).message;
    }
    return this.report(navigationError);
  }

  async click(ref: string): Promise<QAFailureReport> {
    const page = await this.ensure();
    this.reset();
    if (!/^e\d+$/.test(ref)) return this.report('invalid element ref');
    const locator = page.locator(`[data-kiln-ref="${ref}"]`);
    if ((await locator.count()) === 0) return this.report(`element ${ref} is no longer on the page`);
    try {
      await locator.first().click({ timeout: 5_000 });
      await this.settle();
    } catch (error) {
      return this.report(formatError(error).message);
    }
    return this.report();
  }

  async fill(ref: string, value: string): Promise<QAFailureReport> {
    const page = await this.ensure();
    this.reset();
    if (!/^e\d+$/.test(ref)) return this.report('invalid element ref');
    const locator = page.locator(`[data-kiln-ref="${ref}"]`);
    if ((await locator.count()) === 0) return this.report(`element ${ref} is no longer on the page`);
    try {
      await locator.first().fill(value, { timeout: 5_000 });
      await this.settle();
    } catch (error) {
      return this.report(formatError(error).message);
    }
    return this.report();
  }

  async assertText(expected: string): Promise<QAFailureReport> {
    const page = await this.ensure();
    this.reset();
    const body = await page.locator('body').innerText().catch(() => '');
    const normalize = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();
    if (!normalize(body).includes(normalize(expected))) {
      this.errors.extra.push({
        stage: 'assertion',
        code: 'ASSERTION_FAILED',
        message: `Visible text did not contain: ${expected}`,
      });
    }
    return this.report();
  }

  async close(): Promise<void> {
    await this.context?.close().catch(() => {});
    await this.browser?.close().catch(() => {});
    this.context = null;
    this.browser = null;
    this.page = null;
  }
}
