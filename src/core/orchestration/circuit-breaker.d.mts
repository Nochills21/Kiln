export type CircuitState = 'closed' | 'open' | 'half-open';

export type FailureSource =
  | 'compiler'
  | 'runtime'
  | 'qa'
  | 'visual'
  | 'network'
  | 'console'
  | 'unknown'
  | (string & {});

export interface BreakerAttempt {
  attemptNumber: number;
  /** Concrete provider model that drafted the failed attempt. */
  modelId: string;
  /** Routing tier (fast/strong) used for that attempt. */
  modelTier: string;
  source: FailureSource;
  errorSignature: string;
  rawSummary: string;
  timestamp: number;
}

export interface EscalationPacket {
  subtaskId: string;
  userObjective: string;
  triggerReason: 'repeated_signature' | 'max_subtask_iterations';
  errorSignature: string;
  attemptHistory: BreakerAttempt[];
  fullDiagnostics: string;
  /** Unified diff from ShadowCheckpointManager.getTurnDiff(). */
  turnDiff: string;
  affectedFiles: Array<{ path: string; content: string }>;
  projectRules: string[];
}

export interface EscalationContext {
  subtaskId?: string;
  userObjective?: string;
  triggerReason?: 'repeated_signature' | 'max_subtask_iterations';
  errorSignature?: string;
  fullDiagnostics?: string;
  turnDiff?: string;
  affectedFiles?: Array<{ path: string; content: string }>;
  projectRules?: string[];
  /** Permit packet creation before the circuit actually opens. */
  force?: boolean;
}

export interface EscalationCircuitBreakerOptions {
  maxRepeatedFailures?: number;
  maxConsecutiveFailures?: number;
  maxTotalFailures?: number;
  maxSubtaskIterations?: number;
  maxIterations?: number;
  maxTokens?: number | null;
  repeatThreshold?: number;
  failureThreshold?: number;
  totalThreshold?: number;
  maxFailures?: number;
  maxAttempts?: number;
  tokenBudget?: number | null;
  workspaceRoot?: string;
  root?: string;
  rulesFile?: string;
  projectRules?: string[];
  subtaskId?: string;
  userObjective?: string;
  fullDiagnostics?: string;
  turnDiff?: string;
  affectedFiles?: Array<{ path: string; content: string }>;
}

export interface CircuitFailureInput {
  signature?: string;
  errorSignature?: string;
  diagnostics?: unknown;
  diagnostic?: unknown;
  error?: unknown;
  patch?: unknown;
  actions?: unknown;
  diff?: unknown;
  tokensUsed?: number;
  tokens?: number;
  attemptNumber?: number;
  modelId?: string;
  /** Concrete provider model that drafted the attempt. */
  providerModel?: string;
  /** Routing tier retained separately from the provider model id. */
  modelTier?: string;
  tier?: string;
  model?: string;
  source?: FailureSource;
  rawSummary?: string;
  summary?: string;
  timestamp?: number;
  fullDiagnostics?: string;
  turnDiff?: string;
  affectedFiles?: Array<{ path: string; content: string }>;
  projectRules?: string[];
  subtaskId?: string;
  userObjective?: string;
}

export interface CircuitSnapshot {
  state: CircuitState;
  open: boolean;
  totalFailures: number;
  consecutiveFailures: number;
  repeatedFailures: number;
  escalations: number;
  lastSignature: string;
  triggerReason: string;
  attemptCount: number;
  tokensUsed: number;
  limits: {
    maxRepeatedFailures: number;
    maxConsecutiveFailures: number;
    maxTotalFailures: number;
    maxSubtaskIterations: number | null;
    maxTokens: number | null;
  };
}

export interface CircuitDecision extends CircuitSnapshot {
  tripped: boolean;
  blocked: boolean;
  shouldEscalate: boolean;
  reasons: string[];
  reason: string;
  signature?: string;
  counted?: boolean;
  triggerReason: string;
  attempt?: BreakerAttempt;
  attemptHistory?: BreakerAttempt[];
  packet?: EscalationPacket | null;
  subtaskId?: string;
  userObjective?: string;
  errorSignature?: string;
  fullDiagnostics?: string;
  turnDiff?: string;
  affectedFiles?: Array<{ path: string; content: string }>;
  projectRules?: string[];
}

export declare const CIRCUIT_STATES: readonly CircuitState[];
export declare const DEFAULT_CIRCUIT_OPTIONS: Readonly<{
  maxRepeatedFailures: number;
  maxConsecutiveFailures: number;
  maxTotalFailures: number;
  maxSubtaskIterations: number | null;
  maxTokens: number | null;
  workspaceRoot: string | null;
  rulesFile: string;
}>;

export declare class EscalationCircuitBreaker {
  constructor(options?: EscalationCircuitBreakerOptions | number);
  readonly maxRepeatedFailures: number;
  readonly maxConsecutiveFailures: number;
  readonly maxTotalFailures: number;
  readonly maxSubtaskIterations: number | null;
  readonly maxTokens: number | null;
  readonly workspaceRoot: string | null;
  readonly rulesFile: string;
  readonly attemptHistory: BreakerAttempt[];
  readonly state: CircuitState;
  readonly open: boolean;
  readonly halted: boolean;
  readonly shouldEscalate: boolean;
  readonly canRetry: boolean;
  totalFailures: number;
  consecutiveFailures: number;
  repeatedFailures: number;
  lastSignature: string;
  tokensUsed: number;
  escalations: number;
  triggerReason: string;
  errorSignature: string;
  attempts: BreakerAttempt[];
  fullDiagnostics: string;
  turnDiff: string;
  affectedFiles: Array<{ path: string; content: string }>;
  projectRules: string[];
  subtaskId: string;
  userObjective: string;
  lastDecision: CircuitDecision | null;
  lastPacket: EscalationPacket | null;
  reset(): CircuitSnapshot;
  snapshot(): CircuitSnapshot;
  allowAttempt(): boolean;
  canAttempt(): boolean;
  isOpen(): boolean;
  isHalted(): boolean;
  shouldTrip(): boolean;
  execute<T>(operation: () => T | Promise<T>, context?: EscalationContext): Promise<T>;
  recordFailure(input: string | CircuitFailureInput | Error | unknown[]): CircuitDecision;
  recordAttempt(
    input: string | CircuitFailureInput | Error | unknown[],
    context?: EscalationContext,
  ): CircuitDecision;
  record(input: string | CircuitFailureInput | Error | unknown[]): CircuitDecision;
  observe(input: string | CircuitFailureInput | Error | unknown[]): CircuitDecision;
  buildEscalationPacket(context?: EscalationContext): EscalationPacket | null;
  createEscalationPacket(context?: EscalationContext): EscalationPacket | null;
  getEscalationPacket(context?: EscalationContext): EscalationPacket | null;
  toPacket(context?: EscalationContext): EscalationPacket | null;
  escalate(context?: EscalationContext): EscalationPacket | null;
  recordSuccess(): CircuitDecision;
  resetCircuit(): CircuitSnapshot;
  markEscalated(): CircuitSnapshot;
}

export declare function createEscalationCircuitBreaker(
  options?: EscalationCircuitBreakerOptions,
): EscalationCircuitBreaker;
