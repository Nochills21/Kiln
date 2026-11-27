/**
 * TypeScript entry point for deterministic geometry + multimodal Vision QA.
 *
 * The Playwright implementation lives in `browser/src/visionQA.ts` because the
 * browser service compiles with its own `rootDir`. This facade keeps the
 * requested core path importable while there is exactly one runtime copy.
 */

export type VisionDefectSeverity = 'critical' | 'major' | 'minor';

export interface VisionDefect {
  severity: VisionDefectSeverity;
  viewport: 'desktop' | 'mobile';
  /** Route the defect was observed on. */
  route?: string;
  /** Human-readable region, e.g. "Top Navigation Bar", "Pricing Grid Card #2". */
  area: string;
  issue: string;
  suggestedFix: string;
}

export interface VisionQAReport {
  pass: boolean;
  /** 0-100 score against the active DesignArchitect specification. */
  visualScore: number;
  geometryFindings: string[];
  defects: VisionDefect[];
}

export {
  MAX_VISION_SCREENSHOTS,
  VISION_MAX_FULL_PAGE_HEIGHT,
  VISION_PASS_SCORE,
  VISION_SCREENSHOT_QUALITY,
  VISION_SCREENSHOT_TYPE,
  VISION_VIEWPORTS,
  auditDomGeometry,
  auditGeometry,
  geometryFindingsFromDefects,
  runVisionQA,
  runVisionQAForRoutes,
  stabilizePageForVision,
  unfreezeVisionPage,
  visionDefectsToUIDefects,
} from '../../../browser/src/visionQA.js';

export type {
  GeometryAudit,
  VisionQAForRoutesInput,
  VisionQAInput,
  VisionRouteInput,
  VisionScreenshot,
} from '../../../browser/src/visionQA.js';

