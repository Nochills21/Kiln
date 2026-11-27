import type { Page } from 'playwright';
import { auditLayout, type LayoutDefectSeed } from './layoutAuditor.js';
import { visionConfig, type VisionConfig } from './visualCritic.js';
import type {
  UIDefect,
  UIDefectCategory,
  UIDefectSeverity,
  VisionDefect,
  VisionQAReport,
  VisionDefectSeverity,
} from './uiTypes.js';

/**
 * Deterministic geometry + multimodal vision QA.
 *
 * Geometry is always computed in the page before an image is captured. The
 * vision model then receives those facts and the active design specification,
 * so it reviews pixels rather than guessing about selectors.
 */

export const VISION_SCREENSHOT_TYPE = 'webp' as const;
export const VISION_SCREENSHOT_QUALITY = 82;
export const VISION_MAX_FULL_PAGE_HEIGHT = 4_000;
export const VISION_PASS_SCORE = 70;
export const MAX_VISION_SCREENSHOTS = 8;
export const VISION_VIEWPORTS = Object.freeze({
  desktop: Object.freeze({ id: 'desktop', width: 1440, height: 900 }),
  mobile: Object.freeze({ id: 'mobile', width: 390, height: 844 }),
});

const GEOMETRY_CATEGORIES = new Set([
  'horizontal-overflow',
  'broken-asset',
  'element-overlap',
  'text-clipping',
  'zero-size-control',
]);

export interface VisionScreenshot {
  viewport: string;
  route: string;
  label: string;
  width: number;
  height: number;
  buffer: Buffer;
  mime?: string;
  fullPage?: boolean;
}

export interface VisionQAInput {
  screenshots: VisionScreenshot[];
  design?: Record<string, unknown> | null;
  geometryFindings?: string[];
  geometryDefects?: LayoutDefectSeed[];
  route?: string;
}

export interface VisionRouteInput {
  route: string;
  screenshots: VisionScreenshot[];
  geometryFindings?: string[];
  geometryDefects?: LayoutDefectSeed[];
}

export interface VisionQAForRoutesInput {
  routes: VisionRouteInput[];
  design?: Record<string, unknown> | null;
}

export interface GeometryAudit {
  findings: string[];
  defects: LayoutDefectSeed[];
}

/** Format deterministic layout defects as stable, prompt-ready findings. */
export function geometryFindingsFromDefects(defects: LayoutDefectSeed[]): string[] {
  return defects
    .filter((defect) => GEOMETRY_CATEGORIES.has(defect.category))
    .map((defect) => {
      const selector = defect.selector ? ` at ${defect.selector}` : '';
      return `[${defect.severity}] ${defect.category}${selector}: ${defect.evidence}`;
    });
}

/** Run the injected in-page audit once for the current route/viewport. */
export const auditGeometry = auditDomGeometry;

export async function auditDomGeometry(page: Page): Promise<GeometryAudit> {
  const audit = await auditLayout(page);
  return {
    defects: audit.defects,
    findings: geometryFindingsFromDefects(audit.defects),
  };
}

/**
 * Freeze visual motion and wait for fonts/network before taking a screenshot.
 * The injected style is removed again by `unfreezeVisionPage`.
 */
export async function stabilizePageForVision(page: Page): Promise<void> {
  await page
    .evaluate(async () => {
      const fonts = document.fonts?.ready;
      if (fonts) {
        await Promise.race([
          fonts.catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 2_500)),
        ]);
      }
      const styleId = 'kiln-vision-freeze';
      if (!document.getElementById(styleId)) {
        const style = document.createElement('style');
        style.id = styleId;
        style.textContent =
          '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}';
        document.head.appendChild(style);
      }
    })
    .catch(() => {});

  await page
    .waitForLoadState('networkidle', { timeout: 5_000 })
    .catch(() => {});
}

/** Remove the temporary deterministic-screenshot stylesheet. */
export async function unfreezeVisionPage(page: Page): Promise<void> {
  await page
    .evaluate(() => {
      document.getElementById('kiln-vision-freeze')?.remove();
    })
    .catch(() => {});
}

function compact(value: unknown, limit: number): string {
  try {
    const text = JSON.stringify(value);
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
  } catch {
    return '';
  }
}

function extractJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error('vision model did not return JSON');
  }
}

function severityOf(value: unknown): VisionDefectSeverity | null {
  const normalized = String(value || '').toLowerCase();
  if (normalized === 'critical' || normalized === 'blocker') return 'critical';
  if (normalized === 'major') return 'major';
  if (normalized === 'minor') return 'minor';
  return null;
}

function viewportOf(value: unknown, fallback: string): 'desktop' | 'mobile' {
  const normalized = String(value || '').toLowerCase();
  if (normalized === 'desktop' || normalized === 'mobile') return normalized;
  return fallback === 'mobile' ? 'mobile' : 'desktop';
}

function defectFromRaw(
  raw: Record<string, unknown>,
  fallbackViewport: string,
  route: string,
): VisionDefect | null {
  const severity = severityOf(raw.severity);
  if (!severity) return null;
  const area = String(raw.area || '').trim();
  const issue = String(raw.issue || '').trim();
  const suggestedFix = String(raw.suggestedFix || raw.suggested_fix || '').trim();
  if (!area || !issue || !suggestedFix) return null;
  return {
    severity,
    viewport: viewportOf(raw.viewport, fallbackViewport),
    route,
    area: area.slice(0, 160),
    issue: issue.slice(0, 700),
    suggestedFix: suggestedFix.slice(0, 700),
  };
}

function geometryDefectsToVision(
  defects: LayoutDefectSeed[],
  fallbackViewport: string,
  route: string,
): VisionDefect[] {
  return defects
    .filter((defect) => GEOMETRY_CATEGORIES.has(defect.category))
    .map((defect) => ({
      severity:
        defect.severity === 'BLOCKER' ? 'critical' : defect.severity === 'MAJOR' ? 'major' : 'minor',
      viewport: viewportOf(fallbackViewport, fallbackViewport),
      route,
      area: defect.selector || defect.aria_context || 'Page geometry',
      issue: `${defect.category}: ${defect.evidence}`,
      suggestedFix: defect.suggested_fix,
    }));
}

/**
 * Combine deterministic findings with the model response. The caller can pass
 * a config explicitly (tests) or let the environment provide one.
 */
export async function runVisionQA(
  input: VisionQAInput,
  config: VisionConfig | null = visionConfig(),
  fetchImpl: typeof fetch = fetch,
): Promise<VisionQAReport> {
  const geometryDefects = input.geometryDefects || [];
  const geometryFindings = input.geometryFindings?.length
    ? input.geometryFindings
    : geometryFindingsFromDefects(geometryDefects);
  const fallbackViewport = input.screenshots[0]?.viewport || 'desktop';
  const route = input.route || input.screenshots[0]?.route || '/';

  if (!input.screenshots.length) {
    return {
      pass: false,
      visualScore: 0,
      geometryFindings,
      defects: [
        {
          severity: 'critical',
          viewport: viewportOf(fallbackViewport, fallbackViewport),
          route,
          area: 'Screenshot capture',
          issue: 'no viewport screenshots were captured, so the page cannot be reviewed visually',
          suggestedFix: 'Fix the preview or browser capture path and rerun vision QA.',
        },
      ],
    };
  }

  if (!config) {
    // No visual judgement happened, so this report can never pass. The UI
    // runner keeps the critique SKIPPED and relies on deterministic checks.
    return {
      pass: false,
      visualScore: 0,
      geometryFindings,
      defects: geometryDefectsToVision(geometryDefects, fallbackViewport, route),
    };
  }

  const prompt = [
    'You are the strict Vision Auditor for a generated web app.',
    'Review the screenshots against the active DesignArchitect specification. Judge only what is visible.',
    'The deterministic geometry findings are authoritative facts. Confirm their visual impact, but do not invent geometry that is not visible.',
    'Find layout collisions, horizontal overflow, broken or empty media, clipped text, hierarchy problems, spacing/alignment errors, typography-scale violations, palette violations, and missing responsive craft.',
    'Every defect must name a visible region, describe one concrete visual problem, and give an actionable CSS/JSX fix. Do not return vague advice.',
    'Return JSON only, with no markdown, in exactly this shape:',
    '{"pass":true|false,"visualScore":0-100,"geometryFindings":[],"defects":[{"severity":"critical|major|minor","viewport":"desktop|mobile","area":"visible region","issue":"concrete defect","suggestedFix":"actionable fix"}]}',
    '',
    `Route under review: ${route}`,
    '',
    `Active DesignArchitect specification:\n${compact(input.design || {}, 6_000)}`,
    '',
    `Deterministic geometry findings:\n${geometryFindings.length ? geometryFindings.join('\n') : 'none'}`,
  ].join('\n');

  const content: Record<string, unknown>[] = [{ type: 'text', text: prompt }];
  for (const shot of input.screenshots.slice(0, MAX_VISION_SCREENSHOTS)) {
    content.push({
      type: 'text',
      text: `Screenshot: ${shot.route} — ${shot.label} (${shot.viewport}, ${shot.width}x${shot.height}${shot.fullPage ? ', full page' : ', above the fold'})`,
    });
    content.push({
      type: 'image_url',
      image_url: {
        url: `data:${shot.mime || 'image/webp'};base64,${shot.buffer.toString('base64')}`,
        detail: 'high',
      },
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(`${config.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.1,
        max_tokens: 1_800,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You are a strict design systems auditor. Return only grounded, code-level findings.',
          },
          { role: 'user', content },
        ],
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`vision model call failed (${response.status}): ${detail}`);
  }

  const payload = (await response.json()) as {
    choices?: { message?: { content?: string | { type?: string; text?: string }[] } }[];
  };
  const rawContent = payload.choices?.[0]?.message?.content;
  const text = Array.isArray(rawContent)
    ? rawContent.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('')
    : rawContent;
  if (!text) throw new Error('vision model returned no content');

  const parsed = extractJson(text) as {
    pass?: unknown;
    visualScore?: unknown;
    defects?: { severity?: unknown; viewport?: unknown; area?: unknown; issue?: unknown; suggestedFix?: unknown; suggested_fix?: unknown }[];
  };
  const score = Number(parsed.visualScore);
  if (!Number.isFinite(score) || score < 0 || score > 100) {
    throw new Error('vision model did not return a visualScore from 0 to 100');
  }

  if (parsed.defects !== undefined && !Array.isArray(parsed.defects)) {
    throw new Error('vision model returned defects that are not an array');
  }
  const rawDefects = Array.isArray(parsed.defects) ? parsed.defects : [];
  const defects: VisionDefect[] = [];
  for (const raw of rawDefects) {
    if (!raw || typeof raw !== 'object') continue;
    const defect = defectFromRaw(raw as Record<string, unknown>, fallbackViewport, route);
    if (defect) defects.push(defect);
  }
  if (defects.length !== rawDefects.length) {
    throw new Error('vision model returned a defect without severity, area, issue or suggestedFix');
  }

  const visualScore = Math.round(score);
  const blockingVisual = defects.some(
    (defect) => defect.severity === 'critical' || defect.severity === 'major',
  );
  const blockingGeometry =
    geometryDefects.some(
      (defect) => defect.severity === 'BLOCKER' || defect.severity === 'MAJOR',
    ) || geometryFindings.some((finding) => /^\[(BLOCKER|MAJOR)\]/.test(finding));
  const modelPass = typeof parsed.pass === 'boolean' ? parsed.pass : true;
  return {
    pass: modelPass && visualScore >= VISION_PASS_SCORE && !blockingVisual && !blockingGeometry,
    visualScore,
    geometryFindings,
    defects,
  };
}

/**
 * Run one review per route so every route is sampled independently. The global
 * screenshot cap never hides later routes, and each defect carries its route.
 */
export async function runVisionQAForRoutes(
  input: VisionQAForRoutesInput,
  config: VisionConfig | null = visionConfig(),
  fetchImpl: typeof fetch = fetch,
): Promise<VisionQAReport> {
  if (!input.routes.length) return runVisionQA({ screenshots: [] }, config, fetchImpl);
  const reports: VisionQAReport[] = [];
  for (const entry of input.routes) {
    reports.push(
      await runVisionQA(
        {
          screenshots: entry.screenshots,
          design: input.design || null,
          geometryFindings: entry.geometryFindings || [],
          geometryDefects: entry.geometryDefects || [],
          route: entry.route,
        },
        config,
        fetchImpl,
      ),
    );
  }
  return {
    pass: reports.every((report) => report.pass),
    // The weakest route decides the aggregate score so one bad route cannot be
    // hidden by a strong average across the rest.
    visualScore: Math.round(Math.min(...reports.map((report) => report.visualScore))),
    geometryFindings: reports.flatMap((report) => report.geometryFindings),
    defects: reports.flatMap((report) => report.defects),
  };
}

function categoryForIssue(defect: VisionDefect): UIDefectCategory {
  const issue = `${defect.area} ${defect.issue}`.toLowerCase();
  if (/overflow|off.?screen|wider than/.test(issue)) return 'horizontal-overflow';
  if (/overlap|collid|cover/.test(issue)) return 'element-overlap';
  if (/clip|truncat|cut off/.test(issue)) return 'text-clipping';
  if (/broken|empty (?:image|svg)|missing image|failed to load/.test(issue)) return 'broken-asset';
  if (/contrast|unreadable|low.?contrast/.test(issue)) return 'contrast';
  if (/spacing|alignment|margin|padding|gap/.test(issue)) return 'spacing-and-alignment';
  if (/hierarchy|typography|font|heading/.test(issue)) return 'visual-hierarchy';
  if (/responsive|mobile|desktop|breakpoint/.test(issue)) return 'responsive-craft';
  return 'visual-quality';
}

/** Convert strict vision defects into the shared UI defect contract. */
export function visionDefectsToUIDefects(
  report: VisionQAReport,
  { route, artifactId = '' }: { route: string; artifactId?: string },
): UIDefect[] {
  return report.defects.map((defect, index) => ({
    id: `vision-${defect.viewport}-${index + 1}`,
    source: 'visual-critique',
    severity: (
      defect.severity === 'critical'
        ? 'BLOCKER'
        : defect.severity === 'major'
          ? 'MAJOR'
          : 'MINOR'
    ) as UIDefectSeverity,
    category: categoryForIssue(defect),
    viewport: defect.viewport,
    route: defect.route || route,
    selector: defect.area,
    aria_context: defect.area,
    evidence: `${defect.area}: ${defect.issue}`,
    expected: 'the rendered UI matches the active DesignArchitect specification',
    suggested_fix: defect.suggestedFix,
    artifact_id: artifactId,
  }));
}
