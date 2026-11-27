import type {
  UIDefect,
  UIVisualCritique,
  UIVisualFinding,
  VisualCriticInput,
} from './uiTypes.js';

/**
 * Stage D: optional multimodal critique.
 *
 * Deterministic geometry catches broken layouts. A vision model is used only
 * when the operator explicitly configured one. Without it the report says
 * SKIPPED; it never invents a score or silently upgrades a failed page.
 */

export const VISUAL_AXES = [
  'visual_hierarchy',
  'spacing_and_alignment',
  'color_and_contrast',
  'responsive_craft',
  'aesthetic_originality',
  'interactive_polish',
] as const;

export interface VisionConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
}

export function visionConfig(env: Record<string, string | undefined> = process.env): VisionConfig | null {
  const model = env.KILN_VISION_MODEL;
  const apiKey =
    env.KILN_VISION_API_KEY ||
    (model && env.OPENAI_API_KEY ? env.OPENAI_API_KEY : undefined);
  if (!model || !apiKey) return null;
  return {
    baseUrl: env.KILN_VISION_BASE_URL || 'https://api.openai.com/v1',
    apiKey,
    model,
    timeoutMs: Number(env.KILN_VISION_TIMEOUT_MS) || 90_000,
  };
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

function compact(value: unknown, limit: number): string {
  try {
    return JSON.stringify(value).slice(0, limit);
  } catch {
    return '';
  }
}

function promptFor(input: VisualCriticInput): string {
  const deterministic = input.defects
    .slice(0, 24)
    .map((defect) => `- [${defect.severity}] ${defect.category} ${defect.viewport} ${defect.selector}: ${defect.evidence}`)
    .join('\n');
  return [
    'Audit these rendered screenshots against the design brief and deterministic findings.',
    'Score exactly these six axes from 1 to 10: visual_hierarchy, spacing_and_alignment, color_and_contrast, responsive_craft, aesthetic_originality, interactive_polish.',
    'Every score below 7 MUST have a finding with a visible region, the exact defect, and a concrete CSS/layout/component remediation. Vague advice such as "make it nicer" is invalid.',
    'Do not repeat a deterministic finding unless the screenshot shows it is still visible.',
    'Return JSON only: {"axes":{"visual_hierarchy":7,...},"findings":[{"axis":"...","score":6,"region":"...","defect":"...","remediation":"..."}]}',
    '',
    `Design brief:\n${compact(input.design, 5_000)}`,
    '',
    `Accessibility snapshot:\n${input.aria.slice(0, 5_000)}`,
    '',
    `Deterministic UI defects:\n${deterministic || 'none'}`,
  ].join('\n');
}

export async function critiqueScreens(
  input: VisualCriticInput,
  config: VisionConfig | null = visionConfig(),
): Promise<UIVisualCritique> {
  if (!input.screenshots.length) {
    return {
      status: 'SKIPPED',
      reason: 'no screenshots were captured',
      axes: {},
      average: null,
      findings: [],
    };
  }
  if (!config) {
    return {
      status: 'SKIPPED',
      reason:
        'no vision-capable model is configured (set KILN_VISION_MODEL and KILN_VISION_API_KEY); deterministic layout, contrast, interaction and design checks still ran',
      axes: {},
      average: null,
      findings: [],
    };
  }

  const content: Record<string, unknown>[] = [
    { type: 'text', text: promptFor(input) },
    ...input.screenshots.map((shot) => ({
      type: 'image_url',
      image_url: {
        url: `data:${shot.mime || 'image/png'};base64,${shot.buffer.toString('base64')}`,
        detail: 'high',
      },
    })),
  ];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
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
              'You are a strict design systems reviewer. Judge only what is visible. Prefer concrete, code-level remediation over taste language.',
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
  const raw = payload.choices?.[0]?.message?.content;
  const text = Array.isArray(raw)
    ? raw.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('')
    : raw;
  if (!text) throw new Error('vision model returned no content');

  const parsed = extractJson(text) as {
    axes?: Record<string, unknown>;
    findings?: { axis?: unknown; score?: unknown; region?: unknown; defect?: unknown; remediation?: unknown }[];
  };
  const axes: Record<string, number> = {};
  for (const axis of VISUAL_AXES) {
    const score = Number(parsed.axes?.[axis]);
    if (!Number.isFinite(score) || score < 1 || score > 10) {
      throw new Error(`vision model did not score ${axis} from 1 to 10`);
    }
    axes[axis] = Math.round(score * 10) / 10;
  }

  const findings: UIVisualFinding[] = [];
  for (const entry of Array.isArray(parsed.findings) ? parsed.findings : []) {
    const axis = String(entry.axis || '').trim();
    const score = Number(entry.score);
    const region = String(entry.region || '').trim();
    const defect = String(entry.defect || '').trim();
    const remediation = String(entry.remediation || '').trim();
    if (!VISUAL_AXES.includes(axis as (typeof VISUAL_AXES)[number])) continue;
    if (!Number.isFinite(score) || score >= 7) continue;
    if (region.length < 4 || defect.length < 12 || remediation.length < 20) {
      throw new Error(`vision critique for ${axis} is not grounded in a region, defect and concrete remediation`);
    }
    findings.push({ axis, score, region, defect, remediation });
  }

  for (const axis of VISUAL_AXES) {
    if (axes[axis] >= 7) continue;
    if (findings.some((finding) => finding.axis === axis)) continue;
    throw new Error(`vision critique scored ${axis} below 7 without a grounded finding`);
  }

  const average =
    Math.round(
      (VISUAL_AXES.reduce((total, axis) => total + axes[axis], 0) / VISUAL_AXES.length) * 10,
    ) / 10;

  return {
    status: 'PASSED',
    model: config.model,
    axes,
    average,
    findings,
  };
}

export function visualDefectsFromCritique(
  critique: UIVisualCritique,
  { viewport, route, artifactId }: { viewport: string; route: string; artifactId: string },
): UIDefect[] {
  return critique.findings.map((finding) => ({
    id: '',
    source: 'visual-critique' as const,
    severity: 'MAJOR' as const,
    category: finding.axis as UIDefect['category'],
    viewport,
    route,
    selector: finding.region,
    aria_context: finding.region,
    evidence: `${finding.axis} scored ${finding.score}/10: ${finding.defect}`,
    expected: 'the rendered UI reaches at least 7/10 on every design axis',
    suggested_fix: finding.remediation,
    artifact_id: artifactId,
  }));
}
