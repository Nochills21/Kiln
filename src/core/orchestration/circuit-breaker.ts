/**
 * TypeScript facade for the runtime circuit breaker.
 *
 * The agent host runs plain ESM, so the implementation lives next to this
 * file as `circuit-breaker.mjs` (and `circuit-breaker.d.mts` supplies types).
 * This module gives TypeScript callers the same class and contracts without a
 * second implementation drifting from the one the orchestrator executes.
 */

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
  force?: boolean;
}

export {
  CIRCUIT_STATES,
  DEFAULT_CIRCUIT_OPTIONS,
  EscalationCircuitBreaker,
  createEscalationCircuitBreaker,
} from './circuit-breaker.mjs';

export type {
  CircuitDecision,
  CircuitFailureInput,
  CircuitSnapshot,
  CircuitState,
  EscalationCircuitBreakerOptions,
} from './circuit-breaker.mjs';
