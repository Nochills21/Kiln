/** Shared contracts for deterministic UI verification. Node-only. */

export type UIDefectSource =
  | 'design-linter'
  | 'runtime'
  | 'console'
  | 'network'
  | 'layout'
  | 'accessibility'
  | 'interaction'
  | 'visual-critique';

export type UIDefectSeverity = 'BLOCKER' | 'MAJOR' | 'MINOR';

export type UIDefectCategory =
  | 'runtime-crash'
  | 'console-error'
  | 'hydration'
  | 'blank-render'
  | 'framework-overlay'
  | 'horizontal-overflow'
  | 'text-clipping'
  | 'element-overlap'
  | 'broken-asset'
  | 'network-failure'
  | 'zero-size-control'
  | 'contrast'
  | 'unstyled-document'
  | 'accessibility'
  | 'dead-control'
  | 'navigation-failure'
  | 'visual-quality'
  | 'visual-hierarchy'
  | 'spacing-and-alignment'
  | 'color-and-contrast'
  | 'responsive-craft'
  | 'aesthetic-originality'
  | 'interactive-polish'
  | 'design-placeholder'
  | 'design-unwired-control'
  | 'design-dead-link'
  | 'design-inconsistent-token'
  | 'design-missing-state'
  | 'design-structure'
  | 'design-stylesheet';

export interface UIDefect {
  id: string;
  source: UIDefectSource;
  severity: UIDefectSeverity;
  category: UIDefectCategory;
  viewport: string;
  route: string;
  selector: string;
  aria_context: string;
  evidence: string;
  expected: string;
  suggested_fix: string;
  artifact_id: string;
}

export interface UIDefectCounts {
  BLOCKER: number;
  MAJOR: number;
  MINOR: number;
}

export interface UIViewport {
  id: string;
  width: number;
  height: number;
  isMobile: boolean;
  hasTouch: boolean;
}

export interface UIArtifact {
  id: string;
  kind: 'screenshot' | 'trace';
  label: string;
  route: string;
  viewport: string;
  path: string;
  bytes: number;
  width: number;
  height: number;
  fullPage: boolean;
}

export interface UINetworkFailure {
  url: string;
  status: number;
  method: string;
  resourceType: string;
}

export interface UIInteractionResult {
  route: string;
  viewport: string;
  label: string;
  role: string;
  selector: string;
  outcome: 'responded' | 'dead' | 'error' | 'skipped';
  detail: string;
}

export interface UIVisualFinding {
  axis: string;
  score: number;
  region: string;
  defect: string;
  remediation: string;
}

export interface UIVisualCritique {
  status: 'PASSED' | 'SKIPPED' | 'FAILED';
  reason?: string;
  model?: string;
  axes: Record<string, number>;
  average: number | null;
  findings: UIVisualFinding[];
}

/** Strict multimodal contract shared by the browser service and the agent. */
export type VisionDefectSeverity = 'critical' | 'major' | 'minor';

export interface VisionDefect {
  severity: VisionDefectSeverity;
  viewport: 'desktop' | 'mobile';
  /** Route the defect was observed on. */
  route?: string;
  /** Human-readable region, e.g. "Top Navigation Bar". */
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

export interface UIFacts {
  route: string;
  viewport: string;
  title: string;
  url: string;
  blank: boolean;
  overflow: boolean;
  unstyled: boolean;
  visibleElements: number;
  interactiveControls: number;
  images: number;
  brokenImages: number;
  ariaChars: number;
  ariaSummary: string;
}

export interface UIVerificationOptions {
  previewUrl: string;
  routes?: string[];
  viewports?: (string | UIViewport)[];
  interactionLimit?: number;
  qualityThreshold?: number;
  maxMajor?: number;
  headed?: boolean;
  timeoutMs?: number;
  artifactsDir?: string;
  design?: Record<string, unknown> | null;
  visualCritic?: (input: VisualCriticInput) => Promise<UIVisualCritique>;
}

export interface VisualCriticInput {
  screenshots: {
    label: string;
    route: string;
    viewport: string;
    width: number;
    height: number;
    buffer: Buffer;
    /** Encoded image media type; older callers may omit it and mean PNG. */
    mime?: string;
  }[];
  design: Record<string, unknown> | null;
  aria: string;
  defects: UIDefect[];
}

export interface UIQAReport {
  ok: boolean;
  status: 'PASSED' | 'FAILED' | 'UNAVAILABLE';
  url: string;
  checkedAt: string;
  durationMs: number;
  routes: string[];
  viewports: UIViewport[];
  defects: UIDefect[];
  counts: UIDefectCounts;
  facts: UIFacts[];
  interactions: UIInteractionResult[];
  interactionSummary: {
    attempted: number;
    responded: number;
    dead: number;
    errors: number;
    skipped: number;
  };
  visual: UIVisualCritique;
  vision?: VisionQAReport;
  score: number | null;
  artifacts: UIArtifact[];
  snapshots: Record<string, string>;
  diagnostics: {
    stage: string;
    code: string;
    message: string;
    url?: string;
    status?: number;
  }[];
  reasons: string[];
  unavailable?: boolean;
  browser?: string;
}
