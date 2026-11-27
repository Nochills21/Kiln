export interface CheckpointMeta {
  id: string;
  turnId: string;
  commitSha: string;
  treeSha: string;
  label: string;
  createdAt: number;
  filesChangedCount: number;
}

export interface TurnDiffFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  insertions: number;
  deletions: number;
}

export interface TurnDiffResult {
  turnId: string;
  baseCheckpointId: string;
  unifiedDiff: string;
  truncated: boolean;
  changedFiles: TurnDiffFile[];
}

export interface StaticDiagnostic {
  tool: 'tsc' | 'biome' | 'oxlint' | 'eslint';
  file: string;
  line: number;
  col: number;
  code: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface StaticSkippedTool {
  tool: string;
  reason: string;
}

export interface StaticUncheckedFile {
  path: string;
  reason: string;
}

export interface StaticGateResult {
  passed: boolean;
  status: 'PASSED' | 'FAILED' | 'INCOMPLETE';
  complete: boolean;
  durationMs: number;
  skippedTools: StaticSkippedTool[];
  diagnostics: StaticDiagnostic[];
  totalRawErrors: number;
  uncheckedFiles: StaticUncheckedFile[];
  formattedPromptBlock: string;
}

export interface ShadowCheckpointOptions {
  workspaceRoot: string;
  gitDir?: string;
  maxFileBytes?: number;
  maxDiffChars?: number;
  now?: () => number;
  randomSuffix?: () => string;
}

export class ShadowCheckpointManager {
  constructor(options: ShadowCheckpointOptions | string);
  readonly workspaceRoot: string;
  readonly gitDir: string;
  initialize(): this;
  checkpoint(options?: { turnId?: string; label?: string } | string, label?: string): CheckpointMeta;
  createCheckpoint(options?: { turnId?: string; label?: string } | string, label?: string): CheckpointMeta;
  list(): CheckpointMeta[];
  get(id: string): CheckpointMeta | null;
  diffWorkspace(id: string): { path: string; status: 'added' | 'modified' | 'deleted' | 'renamed' }[];
  diffWorkingTree(id: string): { path: string; status: 'added' | 'modified' | 'deleted' | 'renamed' }[];
  diffTurn(options: { turnId?: string | null; baseCheckpointId: string; maxDiffChars?: number }): TurnDiffResult;
  diff(options: { turnId?: string | null; baseCheckpointId: string; maxDiffChars?: number }): TurnDiffResult;
  getDiff(options: { turnId?: string | null; baseCheckpointId: string; maxDiffChars?: number }): TurnDiffResult;
  getTurnDiff(options: { turnId?: string | null; baseCheckpointId: string; maxDiffChars?: number }): string;
  restore(id: string): { id: string; commitSha: string; restored: number };
  rollback(id: string): { id: string; commitSha: string; restored: number };
  trackedFiles(): string[];
  dispose(): void;
}

export interface StaticVerificationOptions {
  root?: string;
  budgetMs?: number;
  maxFiles?: number;
  typecheck?: boolean;
  tsconfig?: string | null;
}

export class StaticVerificationGate {
  constructor(options?: StaticVerificationOptions | string);
  check(options?: { files?: string[] | null }): StaticGateResult;
  verify(options?: { files?: string[] | null }): StaticGateResult;
}

export function createShadowCheckpointManager(options: ShadowCheckpointOptions): ShadowCheckpointManager;
export function createStaticVerificationGate(options?: StaticVerificationOptions): StaticVerificationGate;
