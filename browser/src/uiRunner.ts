import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { auditLayout, type LayoutDefectSeed } from './layoutAuditor.js';
import { probeInteractions } from './interactionProber.js';
import { serializeAccessibilityTree } from './qaRunner.js';
import {
  critiqueScreens,
  visionConfig,
  visualDefectsFromCritique,
  type VisionConfig,
} from './visualCritic.js';
import {
  MAX_VISION_SCREENSHOTS,
  VISION_MAX_FULL_PAGE_HEIGHT,
  VISION_SCREENSHOT_QUALITY,
  VISION_SCREENSHOT_TYPE,
  geometryFindingsFromDefects,
  runVisionQAForRoutes,
  stabilizePageForVision,
  unfreezeVisionPage,
  visionDefectsToUIDefects,
} from './visionQA.js';
import type {
  UIArtifact,
  UIDefect,
  UIDefectCounts,
  UIFacts,
  UIInteractionResult,
  UIQAReport,
  UIVerificationOptions,
  UIViewport,
  UIVisualCritique,
  VisionQAReport,
} from './uiTypes.js';

/**
 * Stage A + E: multi-viewport Playwright verification, report aggregation and
 * a bounded browser lifecycle. A missing Chromium is UNAVAILABLE; a broken page
 * is FAILED. Neither is ever reported as PASSED.
 */

const IDLE_MS = Number(process.env.KILN_UI_IDLE_MS) || 60_000;
const DEFAULT_TIMEOUT = Number(process.env.KILN_UI_TIMEOUT_MS) || 15_000;
const MAX_ARTIFACTS = 40;

const VIEWPORTS: Record<string, UIViewport> = {
  desktop: { id: 'desktop', width: 1440, height: 900, isMobile: false, hasTouch: false },
  tablet: { id: 'tablet', width: 820, height: 1180, isMobile: true, hasTouch: true },
  mobile: { id: 'mobile', width: 390, height: 844, isMobile: true, hasTouch: true },
};

let sharedBrowser: Browser | null = null;
let sharedLaunch: Promise<Browser> | null = null;
let activeRuns = 0;
let idleTimer: NodeJS.Timeout | null = null;

function launchOptions(headless: boolean): Parameters<typeof chromium.launch>[0] {
  return {
    channel: process.env.KILN_BROWSER_CHANNEL || 'chrome',
    headless,
    args: ['--disable-dev-shm-usage', '--no-first-run', '--disable-background-networking'],
  };
}

async function launchBrowser(headless: boolean): Promise<Browser> {
  const channel = process.env.KILN_BROWSER_CHANNEL || 'chrome';
  try {
    return await chromium.launch(launchOptions(headless));
  } catch (error) {
    try {
      return await chromium.launch({
        headless,
        args: ['--disable-dev-shm-usage', '--no-first-run', '--disable-background-networking'],
      });
    } catch {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `QA browser unavailable (${channel}). Install Chrome or run "npx playwright install chromium". ${detail}`,
      );
    }
  }
}

async function acquireBrowser(): Promise<Browser> {
  if (sharedBrowser?.isConnected()) return sharedBrowser;
  if (!sharedLaunch) {
    sharedLaunch = launchBrowser(true)
      .then((browser) => {
        sharedBrowser = browser;
        browser.on('disconnected', () => {
          sharedBrowser = null;
          sharedLaunch = null;
        });
        return browser;
      })
      .finally(() => {
        if (!sharedBrowser) sharedLaunch = null;
      });
  }
  return sharedLaunch;
}

function scheduleIdleClose(): void {
  if (idleTimer) clearTimeout(idleTimer);
  if (activeRuns > 0) return;
  idleTimer = setTimeout(() => {
    void shutdownUIBrowser();
  }, IDLE_MS);
  idleTimer.unref?.();
}

export async function shutdownUIBrowser(): Promise<void> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const browser = sharedBrowser;
  sharedBrowser = null;
  sharedLaunch = null;
  if (browser?.isConnected()) {
    await browser.close().catch(() => {});
  }
}

async function withBrowser<T>(
  headed: boolean,
  run: (browser: Browser) => Promise<T>,
): Promise<T> {
  if (headed) {
    const browser = await launchBrowser(false);
    try {
      return await run(browser);
    } finally {
      await browser.close().catch(() => {});
    }
  }
  activeRuns += 1;
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  try {
    return await run(await acquireBrowser());
  } finally {
    activeRuns -= 1;
    scheduleIdleClose();
  }
}

function resolveViewports(input: UIVerificationOptions['viewports']): UIViewport[] {
  if (!input || !input.length) return [VIEWPORTS.desktop, VIEWPORTS.mobile];
  return input.map((entry) => {
    if (typeof entry === 'string') {
      const known = VIEWPORTS[entry];
      if (!known) throw new Error(`unknown viewport "${entry}"; use desktop, tablet or mobile`);
      return known;
    }
    if (
      !entry?.id ||
      !Number.isFinite(entry.width) ||
      !Number.isFinite(entry.height) ||
      entry.width < 240 ||
      entry.height < 240
    ) {
      throw new Error('custom viewports need id, width and height');
    }
    return {
      id: String(entry.id),
      width: Math.round(entry.width),
      height: Math.round(entry.height),
      isMobile: entry.isMobile === true,
      hasTouch: entry.hasTouch === true,
    };
  });
}

function resolveRoutes(preview: URL, routes: string[] | undefined): string[] {
  const list = routes?.length
    ? routes
    : [`${preview.pathname || '/'}${preview.search || ''}${preview.hash || ''}`];
  const seen = new Set<string>();
  const output: string[] = [];
  for (const route of list) {
    let resolved: URL;
    try {
      resolved = new URL(route, preview);
    } catch {
      throw new Error(`invalid route "${route}"`);
    }
    if (resolved.origin !== preview.origin) {
      throw new Error(`route "${route}" leaves the preview origin`);
    }
    const value = `${resolved.pathname}${resolved.search}${resolved.hash}` || '/';
    if (seen.has(value)) continue;
    seen.add(value);
    output.push(value);
  }
  return output.slice(0, 8);
}

interface PageIssues {
  exceptions: { message: string; stack?: string }[];
  console: { message: string; type: 'error' | 'warning' }[];
  network: { url: string; status: number; method: string; resourceType: string }[];
  blocked: string[];
}

function attachTelemetry(page: Page, origin: string, issues: PageIssues): void {
  page.on('pageerror', (error) => {
    issues.exceptions.push({
      message: error.message,
      stack: error.stack,
    });
  });
  page.on('console', (message) => {
    const type = message.type();
    if (type !== 'error' && type !== 'warning') return;
    issues.console.push({
      message: message.text().slice(0, 1_500),
      type,
    });
  });
  page.on('response', (response) => {
    if (response.status() < 400) return;
    let parsed: URL;
    try {
      parsed = new URL(response.url());
    } catch {
      return;
    }
    if (parsed.origin !== origin) return;
    const resourceType = response.request().resourceType();
    if (
      issues.network.some(
        (failure) =>
          failure.url === response.url() &&
          failure.status === response.status() &&
          failure.method === response.request().method(),
      )
    ) {
      return;
    }
    issues.network.push({
      url: response.url(),
      status: response.status(),
      method: response.request().method(),
      resourceType,
    });
  });
  page.on('requestfailed', (request) => {
    let parsed: URL;
    try {
      parsed = new URL(request.url());
    } catch {
      return;
    }
    if (parsed.origin !== origin) {
      issues.blocked.push(request.url());
      return;
    }
    if (issues.network.some((failure) => failure.url === request.url() && failure.status === 0)) {
      return;
    }
    issues.network.push({
      url: request.url(),
      status: 0,
      method: request.method(),
      resourceType: request.resourceType(),
    });
  });
}

async function lockToOrigin(context: BrowserContext, origin: string): Promise<void> {
  await context.route('**/*', async (route) => {
    const requestUrl = route.request().url();
    if (requestUrl.startsWith('data:') || requestUrl.startsWith('blob:')) {
      await route.continue();
      return;
    }
    try {
      if (new URL(requestUrl).origin === origin) {
        await route.continue();
        return;
      }
    } catch {
      // Fall through to the abort below.
    }
    await route.abort('blockedbyclient');
  });
}

async function settle(page: Page, timeoutMs: number): Promise<void> {
  await page.waitForFunction(
    () => {
      const root =
        document.querySelector('#root, #app, #__next, [data-root]') || document.body;
      if (!root) return false;
      if (document.readyState !== 'complete' && document.readyState !== 'interactive') return false;
      const text = (root.textContent || '').replace(/\s+/g, '').length;
      return (
        text > 0 ||
        Boolean(root.querySelector('img,svg,canvas,video,input,button,[role="button"]')) ||
        Boolean(
          document.querySelector(
            'vite-error-overlay, [data-nextjs-dialog], #vite-error-overlay, .webpack-dev-server-client-overlay',
          ),
        )
      );
    },
    { timeout: Math.min(timeoutMs, 8_000), polling: 80 },
  ).catch(() => {});

  await page
    .evaluate(async () => {
      const fonts = document.fonts?.ready;
      if (fonts) {
        await Promise.race([
          fonts.catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 2_500)),
        ]);
      }
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const animations = document.getAnimations?.() || [];
      if (animations.length) {
        await Promise.race([
          Promise.all(animations.map((animation) => animation.finished.catch(() => {}))),
          new Promise((resolve) => setTimeout(resolve, 1_200)),
        ]);
      }
    })
    .catch(() => {});

  await page.waitForLoadState('networkidle', { timeout: Math.min(5_000, timeoutMs) }).catch(() => {});
}

async function ariaSnapshot(page: Page): Promise<string> {
  try {
    const snapshot = await page.locator('body').ariaSnapshot();
    if (snapshot.trim()) return snapshot.slice(0, 8_000);
  } catch {
    // Fall through to the compact accessibility tree used by the older QA path.
  }
  try {
    const fallback = await serializeAccessibilityTree(page, { maxNodes: 100, maxChars: 6_000 });
    return fallback.text.slice(0, 8_000);
  } catch {
    return '- document: unavailable';
  }
}

function safeName(value: string): string {
  return value
    .replace(/^\/+|\/+$/g, '')
    .replace(/[^a-z0-9_-]+/gi, '-')
    .slice(0, 50) || 'root';
}

async function captureScreenshots(
  page: Page,
  {
    route,
    viewport,
    dir,
    artifacts,
    buffers,
  }: {
    route: string;
    viewport: UIViewport;
    dir: string;
    artifacts: UIArtifact[];
    buffers: {
      viewport: string;
      route: string;
      width: number;
      height: number;
      buffer: Buffer;
      label: string;
      mime: string;
      fullPage: boolean;
    }[];
  },
): Promise<UIArtifact | null> {
  if (artifacts.length >= MAX_ARTIFACTS) return null;
  const prefix = `${safeName(viewport.id)}-${safeName(route)}`;
  const file = path.join(dir, `${prefix}.${VISION_SCREENSHOT_TYPE}`);
  let buffer: Buffer;
  try {
    await stabilizePageForVision(page);
    buffer = await page.screenshot({
      animations: 'disabled',
      caret: 'hide',
      fullPage: false,
      type: VISION_SCREENSHOT_TYPE,
      quality: VISION_SCREENSHOT_QUALITY,
      timeout: 8_000,
    });
    fs.writeFileSync(file, buffer);
  } catch {
    await unfreezeVisionPage(page);
    return null;
  }
  const mime = `image/${VISION_SCREENSHOT_TYPE}`;
  const artifact: UIArtifact = {
    id: `shot:${viewport.id}:${route}:fold`,
    kind: 'screenshot',
    label: `${viewport.id} ${route} above the fold`,
    route,
    viewport: viewport.id,
    path: file,
    bytes: buffer.byteLength,
    width: viewport.width,
    height: viewport.height,
    fullPage: false,
  };
  artifacts.push(artifact);
  buffers.push({
    viewport: viewport.id,
    route,
    width: viewport.width,
    height: viewport.height,
    buffer,
    label: artifact.label,
    mime,
    fullPage: false,
  });

  try {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    if (height > viewport.height + 20) {
      const captureHeight = Math.min(height, VISION_MAX_FULL_PAGE_HEIGHT);
      const full =
        height <= VISION_MAX_FULL_PAGE_HEIGHT
          ? await page.screenshot({
              animations: 'disabled',
              caret: 'hide',
              fullPage: true,
              type: VISION_SCREENSHOT_TYPE,
              quality: VISION_SCREENSHOT_QUALITY,
              timeout: 10_000,
            })
          : await page.screenshot({
              animations: 'disabled',
              caret: 'hide',
              // Playwright needs fullPage with clip to capture beyond the
              // viewport; the clip is what enforces the 4000px token cap.
              fullPage: true,
              clip: { x: 0, y: 0, width: viewport.width, height: captureHeight },
              type: VISION_SCREENSHOT_TYPE,
              quality: VISION_SCREENSHOT_QUALITY,
              timeout: 10_000,
            });
      const fullFile = path.join(dir, `${prefix}-full.${VISION_SCREENSHOT_TYPE}`);
      fs.writeFileSync(fullFile, full);
      const fullArtifact: UIArtifact = {
        id: `shot:${viewport.id}:${route}:full`,
        kind: 'screenshot',
        label: `${viewport.id} ${route} full page`,
        route,
        viewport: viewport.id,
        path: fullFile,
        bytes: full.byteLength,
        width: viewport.width,
        height: captureHeight,
        fullPage: true,
      };
      artifacts.push(fullArtifact);
      buffers.push({
        viewport: viewport.id,
        route,
        width: viewport.width,
        height: captureHeight,
        buffer: full,
        label: fullArtifact.label,
        mime,
        fullPage: true,
      });
    }
  } catch {
    // A full-page shot is optional evidence; the viewport shot is enough.
  } finally {
    await unfreezeVisionPage(page);
  }
  return artifact;
}

function defectFromSeed(
  seed: LayoutDefectSeed,
  { route, viewport, index }: { route: string; viewport: string; index: number },
): UIDefect {
  return {
    id: `ui-${viewport}-${safeName(route)}-${index + 1}`,
    source: seed.source,
    severity: seed.severity,
    category: seed.category,
    viewport,
    route,
    selector: seed.selector,
    aria_context: seed.aria_context,
    evidence: seed.evidence,
    expected: seed.expected,
    suggested_fix: seed.suggested_fix,
    artifact_id: '',
  };
}

function countsFor(defects: UIDefect[]): UIDefectCounts {
  return {
    BLOCKER: defects.filter((defect) => defect.severity === 'BLOCKER').length,
    MAJOR: defects.filter((defect) => defect.severity === 'MAJOR').length,
    MINOR: defects.filter((defect) => defect.severity === 'MINOR').length,
  };
}

function dedupe(defects: UIDefect[]): UIDefect[] {
  const seen = new Set<string>();
  const output: UIDefect[] = [];
  for (const defect of defects) {
    const key = `${defect.category}|${defect.viewport}|${defect.route}|${defect.selector}|${defect.evidence}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push({ ...defect, id: defect.id || `ui-${output.length + 1}` });
  }
  return output;
}

async function runAxe(page: Page): Promise<LayoutDefectSeed[]> {
  const dynamicImport = new Function('specifier', 'return import(specifier)') as (
    specifier: string,
  ) => Promise<Record<string, unknown>>;
  let module: Record<string, unknown>;
  try {
    module = await dynamicImport('@axe-core/playwright');
  } catch {
    return [];
  }
  const exported = module.default;
  const builder =
    (typeof exported === 'function' ? exported : undefined) ||
    (typeof exported === 'object' && exported
      ? (exported as Record<string, unknown>).default || (exported as Record<string, unknown>).AxeBuilder
      : undefined) ||
    module.AxeBuilder;
  if (typeof builder !== 'function') return [];
  try {
    const axe = new (builder as new (options: { page: Page }) => {
      withTags(tags: string[]): {
        analyze(): Promise<{
          violations?: {
            id: string;
            impact?: string;
            help: string;
            description: string;
            nodes: { target: string[]; failureSummary?: string }[];
          }[];
        }>;
      };
    })({ page });
    const result = await axe
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    const defects: LayoutDefectSeed[] = [];
    for (const violation of result.violations || []) {
      for (const node of violation.nodes.slice(0, 4)) {
        defects.push({
          source: 'accessibility',
          severity:
            violation.impact === 'critical' || violation.impact === 'serious' ? 'MAJOR' : 'MINOR',
          category: 'accessibility',
          selector: node.target.join(' '),
          aria_context: violation.id,
          evidence: `${violation.help}: ${(node.failureSummary || violation.description).slice(0, 300)}`,
          expected: 'WCAG A/AA automated checks pass',
          suggested_fix:
            'Fix the named accessible name/role/contrast/landmark rule; rerun the UI QA gate after the semantic change.',
        });
      }
      if (defects.length >= 24) break;
    }
    return defects;
  } catch {
    return [];
  }
}

function addTelemetryDefects(issues: PageIssues): LayoutDefectSeed[] {
  const defects: LayoutDefectSeed[] = [];
  const seenConsole = new Set<string>();
  for (const exception of issues.exceptions.slice(0, 8)) {
    defects.push({
      source: 'runtime',
      severity: 'BLOCKER',
      category: 'runtime-crash',
      selector: '',
      aria_context: 'page runtime',
      evidence: `${exception.message}${exception.stack ? ` | ${exception.stack.split('\n')[1]?.trim() || ''}` : ''}`.slice(0, 700),
      expected: 'the page loads without an uncaught exception',
      suggested_fix:
        'Fix the throwing code path; guard optional data and render an explicit error state instead of crashing the root.',
    });
  }
  for (const entry of issues.console.slice(0, 12)) {
    if (entry.type === 'warning') continue;
    const key = entry.message.slice(0, 300);
    if (seenConsole.has(key)) continue;
    seenConsole.add(key);
    const hydration = /hydrat|did not match|server rendered html|text content does not match/i.test(entry.message);
    defects.push({
      source: 'console',
      severity: 'MAJOR',
      category: hydration ? 'hydration' : 'console-error',
      selector: '',
      aria_context: hydration ? 'hydration boundary' : 'browser console',
      evidence: entry.message.slice(0, 600),
      expected: hydration
        ? 'server and client render the same initial markup'
        : 'the page runs without console.error output',
      suggested_fix: hydration
        ? 'Make the first client render deterministic: move Date/Math.random/browser-only reads into effects and align server/client conditions.'
        : 'Trace the console.error to its source and fix the cause rather than suppressing the message.',
    });
  }
  for (const failure of issues.network.slice(0, 12)) {
    const asset = ['image', 'stylesheet', 'script', 'font', 'media'].includes(failure.resourceType);
    defects.push({
      source: 'network',
      severity: 'MAJOR',
      category: asset ? 'broken-asset' : 'network-failure',
      selector: '',
      aria_context: `${failure.resourceType || 'request'} ${failure.method}`,
      evidence: `${failure.method} ${failure.url} returned ${failure.status || 'a network failure'}`,
      expected: 'every app, API and asset request succeeds',
      suggested_fix: asset
        ? 'Use a local checked asset or inline SVG; do not ship a URL that 404s or blocks hotlinking.'
        : 'Fix the endpoint, method or error handling, and render a user-visible error state for expected failures.',
    });
  }
  for (const blocked of [...new Set(issues.blocked)].slice(0, 8)) {
    defects.push({
      source: 'network',
      severity: 'MAJOR',
      category: 'network-failure',
      selector: '',
      aria_context: 'cross-origin request',
      evidence: `QA blocked a request outside the preview origin: ${blocked.slice(0, 300)}`,
      expected: 'the app runs without reachable third-party requests',
      suggested_fix:
        'Remove the external dependency or proxy it through the app server; generated previews may not depend on unreviewed origins.',
    });
  }
  return defects;
}

function correlateArtifact(defects: UIDefect[], artifact: UIArtifact | null): UIDefect[] {
  if (!artifact) return defects;
  return defects.map((defect) => (defect.artifact_id ? defect : { ...defect, artifact_id: artifact.id }));
}

function gateReasons({
  counts,
  score,
  threshold,
  maxMajor,
}: {
  counts: UIDefectCounts;
  score: number | null;
  threshold: number;
  maxMajor: number;
}): string[] {
  const reasons: string[] = [];
  if (counts.BLOCKER > 0) reasons.push(`${counts.BLOCKER} BLOCKER UI defect(s)`);
  if (counts.MAJOR > maxMajor) reasons.push(`${counts.MAJOR} MAJOR UI defects exceed the limit of ${maxMajor}`);
  if (score !== null && score < threshold) {
    reasons.push(`visual critique average ${score.toFixed(1)} is below the ${threshold.toFixed(1)} threshold`);
  }
  return reasons;
}

function unavailableReport(
  options: UIVerificationOptions,
  error: unknown,
  started: number,
  routes: string[],
  viewports: UIViewport[],
): UIQAReport {
  const message = error instanceof Error ? error.message : String(error);
  return {
    ok: false,
    status: 'UNAVAILABLE',
    unavailable: true,
    url: options.previewUrl,
    checkedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    routes,
    viewports,
    defects: [],
    counts: { BLOCKER: 0, MAJOR: 0, MINOR: 0 },
    facts: [],
    interactions: [],
    interactionSummary: { attempted: 0, responded: 0, dead: 0, errors: 0, skipped: 0 },
    visual: {
      status: 'SKIPPED',
      reason: 'browser was unavailable',
      axes: {},
      average: null,
      findings: [],
    },
    score: null,
    artifacts: [],
    snapshots: {},
    diagnostics: [{ stage: 'browser', code: 'UI_QA_UNAVAILABLE', message }],
    reasons: [message],
  };
}

export async function runUIVerification(options: UIVerificationOptions): Promise<UIQAReport> {
  const started = Date.now();
  const preview = new URL(options.previewUrl);
  if (preview.protocol !== 'http:' && preview.protocol !== 'https:') {
    throw new Error('previewUrl must be http(s)');
  }
  const routes = resolveRoutes(preview, options.routes);
  const viewports = resolveViewports(options.viewports);
  const timeoutMs = Math.max(5_000, Number(options.timeoutMs) || DEFAULT_TIMEOUT);
  const threshold = Math.min(10, Math.max(1, Number(options.qualityThreshold) || 7));
  const maxMajor = Number.isInteger(options.maxMajor) ? Number(options.maxMajor) : 1;
  const interactionLimit = Math.max(0, Math.min(8, Number(options.interactionLimit) || 6));
  const dir = path.resolve(
    options.artifactsDir ||
      process.env.KILN_UI_ARTIFACT_DIR ||
      path.join(process.cwd(), '.kiln', 'ui-artifacts'),
    `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`,
  );
  fs.mkdirSync(dir, { recursive: true });

  const defects: UIDefect[] = [];
  const facts: UIFacts[] = [];
  const interactions: UIInteractionResult[] = [];
  const artifacts: UIArtifact[] = [];
  const snapshots: Record<string, string> = {};
  const diagnostics: UIQAReport['diagnostics'] = [];
  const screenshotBuffers: {
    viewport: string;
    route: string;
    width: number;
    height: number;
    buffer: Buffer;
    label: string;
    mime: string;
    fullPage: boolean;
  }[] = [];
  const geometrySeeds: { route: string; viewport: string; seed: LayoutDefectSeed }[] = [];
  const geometryFindings: string[] = [];
  let browserVersion = '';

  try {
    return await withBrowser(options.headed === true, async (browser) => {
      browserVersion = `${browser.browserType().name()} ${browser.version()}`;
      for (const route of routes) {
        for (const viewport of viewports) {
          const context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height },
            isMobile: viewport.isMobile,
            hasTouch: viewport.hasTouch,
            deviceScaleFactor: 1,
            locale: 'en-US',
            timezoneId: 'UTC',
            reducedMotion: 'reduce',
          });
          const issues: PageIssues = { exceptions: [], console: [], network: [], blocked: [] };
          try {
            await lockToOrigin(context, preview.origin);
            const page = await context.newPage();
            page.setDefaultTimeout(timeoutMs);
            page.setDefaultNavigationTimeout(timeoutMs);
            attachTelemetry(page, preview.origin, issues);

            const target = new URL(route, preview).toString();
            let response;
            let navigationError = '';
            try {
              response = await page.goto(target, {
                waitUntil: 'domcontentloaded',
                timeout: timeoutMs,
              });
            } catch (error) {
              navigationError = error instanceof Error ? error.message : String(error);
            }
            if (response && response.status() >= 400) {
              navigationError = `preview returned HTTP ${response.status()} for ${target}`;
            }

            if (navigationError) {
              const seed: LayoutDefectSeed = {
                source: 'layout',
                severity: 'BLOCKER',
                category: 'navigation-failure',
                selector: '',
                aria_context: 'document navigation',
                evidence: navigationError.slice(0, 500),
                expected: 'the preview route returns a rendered document',
                suggested_fix:
                  'Start the preview server, fix the route, and return a rendered page instead of a network error or 4xx/5xx response.',
              };
              defects.push(
                defectFromSeed(seed, { route, viewport: viewport.id, index: defects.length }),
              );
              diagnostics.push({
                stage: 'navigation',
                code: 'UI_NAVIGATION_FAILED',
                message: navigationError,
                url: target,
                status: response?.status(),
              });
              snapshots[`${viewport.id}|${route}`] = '';
              facts.push({
                route,
                viewport: viewport.id,
                title: '',
                url: target,
                blank: false,
                overflow: false,
                unstyled: false,
                visibleElements: 0,
                interactiveControls: 0,
                images: 0,
                brokenImages: 0,
                ariaChars: 0,
                ariaSummary: '',
              });
              continue;
            }

            await settle(page, timeoutMs);
            const aria = await ariaSnapshot(page);
            snapshots[`${viewport.id}|${route}`] = aria;

            const audit = await auditLayout(page);
            const routeGeometry = geometryFindingsFromDefects(audit.defects);
            for (const seed of audit.defects) {
              if (routeGeometry.some((finding) => finding.includes(seed.evidence))) {
                geometrySeeds.push({ route, viewport: viewport.id, seed });
              }
            }
            geometryFindings.push(
              ...routeGeometry.map((finding) => `${route} ${viewport.id}: ${finding}`),
            );
            const axe = await runAxe(page);
            const artifact = await captureScreenshots(page, {
              route,
              viewport,
              dir,
              artifacts,
              buffers: screenshotBuffers,
            });

            const rawSeeds: LayoutDefectSeed[] = [
              ...audit.defects,
              ...axe,
              ...addTelemetryDefects(issues),
            ];
            const viewportDefects = dedupe(
              rawSeeds.map((seed, index) =>
                defectFromSeed(seed, { route, viewport: viewport.id, index }),
              ),
            );
            defects.push(...correlateArtifact(viewportDefects, artifact));

            const probe = await probeInteractions({
              page,
              route,
              viewport: viewport.id,
              limit: interactionLimit,
              issues: {
                exceptions: issues.exceptions.length,
                consoleErrors: issues.console.filter((entry) => entry.type === 'error').length,
                network: issues.network.length,
              },
              onNetworkFailure: (failure) => {
                diagnostics.push({
                  stage: 'network',
                  code: 'UI_INTERACTION_NETWORK',
                  message: `${failure.url} returned ${failure.status}`,
                  url: failure.url,
                  status: failure.status,
                });
              },
            });
            interactions.push(...probe.results);
            defects.push(...correlateArtifact(probe.defects, artifact));

            facts.push({
              route,
              viewport: viewport.id,
              title: audit.facts.title,
              url: page.url(),
              blank: audit.facts.blank,
              overflow: audit.facts.overflow,
              unstyled: audit.facts.unstyled,
              visibleElements: audit.facts.visibleElements,
              interactiveControls: audit.facts.interactiveControls,
              images: audit.facts.images,
              brokenImages: audit.facts.brokenImages,
              ariaChars: aria.length,
              ariaSummary: aria.slice(0, 600),
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            diagnostics.push({ stage: 'ui', code: 'UI_VIEWPORT_FAILED', message });
            defects.push({
              id: '',
              source: 'layout',
              severity: 'BLOCKER',
              category: 'navigation-failure',
              viewport: viewport.id,
              route,
              selector: '',
              aria_context: 'viewport run',
              evidence: message.slice(0, 500),
              expected: 'every route/viewport run completes',
              suggested_fix: 'Fix the page error that prevents verification from completing this viewport.',
              artifact_id: '',
            });
          } finally {
            await context.close().catch(() => {});
          }
        }
      }

      let visual: UIVisualCritique = {
        status: 'SKIPPED',
        reason: 'no screenshots were captured',
        axes: {},
        average: null,
        findings: [],
      };
      let visionReport: VisionQAReport | null = null;
      const criticScreens = screenshotBuffers.slice(0, 2);
      if (criticScreens.length) {
        const design = options.design || null;
        const aria = snapshots[`desktop|${routes[0]}`] || snapshots[`${viewports[0].id}|${routes[0]}`] || '';
        const config = visionConfig();
        const visionRoutes = routes
          .map((route) => ({
            route,
            screenshots: screenshotBuffers
              .filter((shot) => shot.route === route)
              .slice(0, MAX_VISION_SCREENSHOTS)
              .map((shot) => ({
                viewport: shot.viewport,
                route: shot.route,
                label: shot.label,
                width: shot.width,
                height: shot.height,
                buffer: shot.buffer,
                mime: shot.mime,
                fullPage: shot.fullPage,
              })),
            geometryFindings: geometryFindings.filter((finding) => finding.startsWith(`${route} `)),
            geometryDefects: geometrySeeds
              .filter((entry) => entry.route === route)
              .map((entry) => entry.seed),
          }))
          .filter((entry) => entry.screenshots.length > 0);
        try {
          if (!options.visualCritic && config && visionRoutes.some((entry) => entry.screenshots.length)) {
            visionReport = await runVisionQAForRoutes(
              { routes: visionRoutes, design },
              config,
            );
            visual = {
              status: visionReport.pass ? 'PASSED' : 'FAILED',
              reason: visionReport.pass
                ? undefined
                : `vision score ${visionReport.visualScore}/100 with ${visionReport.defects.length} visual defect(s)`,
              model: config.model,
              axes: { visual_quality: visionReport.visualScore / 10 },
              average: visionReport.visualScore / 10,
              findings: [],
            };
            const byRouteViewport = new Map(
              artifacts.map((artifact) => [`${artifact.route}|${artifact.viewport}`, artifact]),
            );
            for (const defect of visionReport.defects) {
              const route = defect.route || routes[0];
              defects.push(
                ...visionDefectsToUIDefects(
                  { ...visionReport, defects: [defect] },
                  {
                    route,
                    artifactId: byRouteViewport.get(`${route}|${defect.viewport}`)?.id || '',
                  },
                ),
              );
            }
          } else {
            visual = options.visualCritic
              ? await options.visualCritic({
                  screenshots: criticScreens,
                  design,
                  aria,
                  defects,
                })
              : await critiqueScreens(
                  { screenshots: criticScreens, design, aria, defects },
                  config,
                );
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          visual = {
            status: 'FAILED',
            reason: message,
            axes: {},
            average: null,
            findings: [],
          };
          diagnostics.push({ stage: 'visual', code: 'VISUAL_CRITIQUE_FAILED', message });
        }
      }

      if (visual.status !== 'SKIPPED' && visual.findings.length) {
        const byViewport = new Map(artifacts.map((artifact) => [artifact.viewport, artifact]));
        for (const finding of visual.findings) {
          const artifact = byViewport.get(finding.axis.includes('responsive') ? 'mobile' : 'desktop');
          defects.push(
            ...visualDefectsFromCritique(
              { ...visual, findings: [finding] },
              {
                viewport: finding.axis.includes('responsive') ? 'mobile' : 'desktop',
                route: routes[0],
                artifactId: artifact?.id || '',
              },
            ),
          );
        }
      }

      const finalDefects = dedupe(defects);
      const counts = countsFor(finalDefects);
      const score = visual.average;
      const reasons = gateReasons({ counts, score, threshold, maxMajor });
      const status: UIQAReport['status'] = reasons.length ? 'FAILED' : 'PASSED';
      for (const defect of finalDefects) {
        diagnostics.push({
          stage: 'ui',
          code: defect.category.toUpperCase().replace(/-+/g, '_'),
          message: `${defect.viewport} ${defect.category}: ${defect.evidence}`,
          status: undefined,
        });
      }

      return {
        ok: status === 'PASSED',
        status,
        url: options.previewUrl,
        checkedAt: new Date().toISOString(),
        durationMs: Date.now() - started,
        routes,
        viewports,
        defects: finalDefects,
        counts,
        facts,
        interactions,
        interactionSummary: {
          attempted: interactions.length,
          responded: interactions.filter((entry) => entry.outcome === 'responded').length,
          dead: interactions.filter((entry) => entry.outcome === 'dead').length,
          errors: interactions.filter((entry) => entry.outcome === 'error').length,
          skipped: interactions.filter((entry) => entry.outcome === 'skipped').length,
        },
        visual,
        ...(visionReport ? { vision: visionReport } : {}),
        score,
        artifacts,
        snapshots,
        diagnostics,
        reasons:
          reasons.length || visual.status === 'FAILED'
            ? [
                ...reasons,
                ...(visual.status === 'FAILED' ? [`visual critique failed: ${visual.reason}`] : []),
              ]
            : [],
        browser: browserVersion,
      };
    });
  } catch (error) {
    return unavailableReport(options, error, started, routes, viewports);
  }
}
