/** Shared contracts for the browser service. Node-only: never imported by the Worker. */

export type PreviewEventType =
  | 'CONSOLE_ERROR'
  | 'CONSOLE_WARN'
  | 'RUNTIME_EXCEPTION'
  | 'NETWORK_ERROR'
  | 'ROUTE_CHANGE'
  | 'DOM_READY';

export interface PreviewError {
  type: PreviewEventType;
  message: string;
  stack?: string;
  route: string;
  url: string;
  at: string;
  status?: number;
  method?: string;
  source?: string;
}

export interface A11yNode {
  ref: string;
  role: string;
  name: string;
  tag: string;
}

export interface A11ySnapshot {
  text: string;
  nodes: A11yNode[];
  truncated: boolean;
  count: number;
}

export type DiagnosticStage = 'runtime' | 'console' | 'network' | 'blank' | 'navigation' | 'assertion';

export interface QADiagnostic {
  stage: DiagnosticStage;
  code: string;
  message: string;
  url?: string;
  status?: number;
  stack?: string;
}

export interface NetworkFailure {
  url: string;
  status: number;
  method: string;
}

export interface QAFailureReport {
  ok: boolean;
  url: string;
  title: string;
  checkedAt: string;
  durationMs: number;
  diagnostics: QADiagnostic[];
  consoleErrors: string[];
  networkErrors: NetworkFailure[];
  blank: boolean;
  snapshot: A11ySnapshot;
}

export interface FixRequest {
  error: PreviewError;
  route: string;
  brief?: string;
  projectId?: string;
}

export interface QueueRecord {
  id: string;
  at: string;
  signature: string;
  errorHash: string;
  libraryVersions: Record<string, string>;
  brief: string;
  route: string;
  error: PreviewError;
  diagnostics: QADiagnostic[];
}

export interface VerifiedFix {
  id: string;
  errorHash: string;
  signature: string;
  libraryVersions: Record<string, string>;
  rootCause: string;
  fixPattern: string;
  evidence: string;
  libraries: Record<string, string>;
  createdAt: string;
}

export interface MemoryMatch extends VerifiedFix {
  score: number;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface CleanDoc {
  url: string;
  title: string;
  markdown: string;
  truncated: boolean;
  bytes: number;
}

export interface DistillProposal {
  rootCause: string;
  fixPattern: string;
  patch: string;
  confidence: number;
  libraries: Record<string, string>;
}

export interface ValidationResult {
  ok: boolean;
  reason?: string;
  evidence?: string;
}

export interface FailureRecord {
  brief: string;
  route: string;
  diagnostics: QADiagnostic[];
  libraryVersions: Record<string, string>;
  stack?: string;
  error?: PreviewError;
}
