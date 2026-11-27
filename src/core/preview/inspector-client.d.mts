export interface ElementSource {
  file: string;
  line: number;
  col: number;
}

export interface ElementBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElementComputedStyles {
  display: string;
  position: string;
  flexDirection: string;
  gridTemplateColumns: string;
  padding: string;
  margin: string;
  gap: string;
  width: string;
  height: string;
  fontSize: string;
  fontWeight: string;
  color: string;
  backgroundColor: string;
  borderRadius: string;
  zIndex: string;
}

export interface ElementSelectionPayload {
  source: ElementSource | null;
  tagName: string;
  id: string | null;
  className: string;
  textPreview: string;
  boundingBox: ElementBoundingBox;
  computedStyles: ElementComputedStyles;
  parentLayoutContext: string;
  outerHtmlSnippet: string;
  /** Legacy fields kept for the existing pane and telemetry receiver. */
  tag?: string;
  name?: string;
  text?: string;
  selector?: string;
  component?: string;
  rect?: ElementBoundingBox;
  box?: ElementBoundingBox;
  styles?: Record<string, string>;
  computed?: Record<string, string>;
  [key: string]: unknown;
}

export interface PreviewInspectorOptions {
  doc?: Document;
  onSelect?: (payload: ElementSelectionPayload) => void;
  onHover?: (payload: ElementSelectionPayload | null) => void;
  onToggle?: (enabled: boolean) => void;
  maxSourceDepth?: number;
}

export interface PreviewInspectorController {
  readonly enabled: boolean;
  readonly overlay: HTMLElement;
  setEnabled(enabled: boolean): void;
  toggle(): void;
  destroy(): void;
}

export declare function parseKilnSource(value: string | null | undefined): ElementSource | null;

export declare function resolveKilnSource(
  element: Element | null | undefined,
  maxDepth?: number,
): ElementSource | null;

export declare function selectorFor(element: Element | null | undefined): string;

export declare function buildElementSelection(
  element: Element,
  options?: { win?: Window | null },
): ElementSelectionPayload | null;

export declare function installPreviewInspector(
  win: Window,
  options?: PreviewInspectorOptions,
): PreviewInspectorController;

export default installPreviewInspector;
