export interface PipelineMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
}

export interface PipelineTaskRecord {
  id: string;
  runId: string;
  sessionId: string;
  taskId: string;
  phase: string;
  route: string;
  agent: string;
  model: string;
  startedAt: string;
  endedAt: string;
  at: string;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  cacheHit: boolean;
  cacheHits: number;
  cacheMisses: number;
  attempts: number;
  success: boolean | null;
  error: string;
  qaScore: number | null;
  qaStatus: string;
  files: string[];
  tags: string[];
  prompt: string;
  completion: string;
  messages: PipelineMessage[] | null;
  metadata: Record<string, unknown>;
}

export interface PipelineTelemetryInput extends Partial<PipelineTaskRecord> {
  recordId?: string;
  session?: string;
  stage?: string;
  modelId?: string;
  provider?: string;
  duration?: number;
  ms?: number;
  cost?: number;
  priceUsd?: number;
  promptTokens?: number;
  completionTokens?: number;
  tokensIn?: number;
  tokensOut?: number;
  tokens?: { input?: number; output?: number; total?: number };
  qa?: { score?: number; status?: string };
  cache?: { hits?: number; misses?: number };
  failure?: string;
  subtaskId?: string;
  input?: string;
  output?: string;
  answer?: string;
  userMessage?: string;
  messages?: { role?: string; content?: string; text?: string }[];
  metadata?: Record<string, unknown>;
}

export interface PipelineTelemetryStoreOptions {
  cwd?: string;
  root?: string;
  file?: string;
  path?: string;
  maxRecords?: number;
  maxText?: number;
  now?: () => Date | number;
}

export interface PipelineSummary {
  tasks: number;
  totalCostUsd: number;
  averageCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheHits: number;
  cacheMisses: number;
  cacheHitRate: number;
  averageQaScore: number | null;
  qaPassRate: number;
  successRate: number | null;
  byPhase: Record<
    string,
    {
      tasks: number;
      costUsd: number;
      inputTokens: number;
      outputTokens: number;
      cacheHits: number;
      cacheMisses: number;
      averageQaScore: number | null;
    }
  >;
  dropped: number;
}

export interface TelemetryFilter {
  runId?: string;
  sessionId?: string;
  phase?: string;
  since?: string;
  until?: string;
}

export interface ExportResult {
  path: string;
  records: number;
  bytes: number;
  jsonl: string;
}

export interface ExportOptions extends TelemetryFilter {
  scrub?: boolean;
}

export interface TrainingTrajectory {
  id: string;
  messages: PipelineMessage[];
  metadata: Record<string, unknown>;
}

export declare function scrubTelemetry(
  value: unknown,
  options?: { maxText?: number; depth?: number },
): unknown;

export declare function scrubTextForExport(value: unknown, max?: number): string;

export declare class PipelineTelemetryStore {
  constructor(options?: string | PipelineTelemetryStoreOptions);
  readonly path: string;
  readonly file: string;
  readonly size: number;
  maxRecords: number;
  maxText: number;
  read(): PipelineTaskRecord[];
  all(): PipelineTaskRecord[];
  reload(): this;
  ensureLoaded(): this;
  append(input: PipelineTelemetryInput): PipelineTaskRecord;
  record(input: PipelineTelemetryInput): PipelineTaskRecord;
  recordTask(input: PipelineTelemetryInput): PipelineTaskRecord;
  log(input: PipelineTelemetryInput): PipelineTaskRecord;
  rewrite(): this;
  clear(): this;
  filtered(options?: TelemetryFilter): PipelineTaskRecord[];
  getSummary(options?: TelemetryFilter): PipelineSummary;
  aggregate(options?: TelemetryFilter): PipelineSummary;
  entries(): PipelineTaskRecord[];
  summary(options?: TelemetryFilter): PipelineSummary;
  trajectories(options?: TelemetryFilter): TrainingTrajectory[];
  exportJSONL(target?: string, options?: ExportOptions): string | ExportResult;
  exportTrajectories(target?: string, options?: ExportOptions): string | ExportResult;
  exportTrainingData(target?: string, options?: ExportOptions): string | ExportResult;
  exportTrainingJSONL(target?: string, options?: ExportOptions): string | ExportResult;
  exportScrubbed(target?: string, options?: ExportOptions): string | ExportResult;
  exportScrubbedJSONL(target?: string, options?: ExportOptions): string | ExportResult;
}

export declare function createPipelineTelemetryStore(
  options?: string | PipelineTelemetryStoreOptions,
): PipelineTelemetryStore;

export default PipelineTelemetryStore;
