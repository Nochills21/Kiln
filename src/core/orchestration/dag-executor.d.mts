export type DAGTaskStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface DAGTask<T = unknown> {
  id: string | number;
  taskId?: string | number;
  dependsOn?: Array<string | number>;
  dependencies?: Array<string | number>;
  deps?: Array<string | number>;
  blockedBy?: Array<string | number>;
  after?: Array<string | number>;
  needs?: Array<string | number>;
  requires?: Array<string | number>;
  depends_on?: Array<string | number>;
  title?: string;
  description?: string;
  targetFiles?: string[];
  contractSummary?: string;
  instructions?: string;
  files?: string[];
  writes?: string[];
  paths?: string[];
  affectedFiles?: string[];
  file?: string;
  optional?: boolean;
  retries?: number;
  execute?: DAGTaskFunction<T>;
  run?: DAGTaskFunction<T>;
  build?: DAGTaskFunction<T>;
  runTask?: DAGTaskFunction<T>;
  action?: DAGTaskFunction<T>;
  handler?: DAGTaskFunction<T>;
  [key: string]: unknown;
}

/** A single build unit in a generated multi-file feature DAG. */
export interface BuildNode {
  id: string;
  title: string;
  /** Exclusive files this node will create or edit. */
  targetFiles: string[];
  /** IDs of prerequisite BuildNodes. */
  dependsOn: string[];
  /** Expected exports, props, and types to expose. */
  contractSummary: string;
  /** Detailed implementation instructions for this node. */
  instructions: string;
}

/** The planner's complete multi-file build graph. */
export interface BuildDAG {
  goal: string;
  nodes: BuildNode[];
}

export type DAGInput<T = unknown> =
  | BuildDAG
  | BuildNode[]
  | DAGTask<T>[]
  | Record<string, Partial<DAGTask<T>>>;

export interface DAGTaskContext {
  id: string;
  wave: number;
  attempt: number;
  signal: AbortSignal | null;
  executor: TaskDAGExecutor;
  record: DAGTaskResult;
  results: Record<string, DAGTaskResult>;
  dependencies: Record<string, DAGTaskResult | undefined>;
}

export type DAGTaskFunction<T = unknown> = (
  task: DAGTask<T>,
  context: DAGTaskContext,
) => T | Promise<T>;

export interface DAGTaskError {
  code: string;
  message: string;
}

export interface DAGTaskResult<T = unknown> {
  id: string;
  status: DAGTaskStatus;
  wave: number;
  attempts: number;
  value: T | undefined;
  output?: T;
  result?: T;
  error: DAGTaskError | null;
  startedAt: number | null;
  finishedAt: number | null;
  durationMs: number;
  task: DAGTask<T> | undefined;
}

export interface DAGValidationError {
  code: string;
  message: string;
  id?: string;
  dependency?: string;
  ids?: string[];
  index?: number;
}

export interface TaskWaves extends Array<string[]> {
  /** The same wave array, for callers that read `plan.waves`. */
  waves: TaskWaves;
  order: string[];
  levels: number;
  waveTasks: DAGTask[][];
  taskWaves: DAGTask[][];
}

export interface DAGValidationResult {
  ok: boolean;
  tasks: Array<{ id: string; task: DAGTask; index: number; dependsOn: string[] }>;
  waves: TaskWaves;
  errors: DAGValidationError[];
}

export interface BuildDAGValidationResult {
  ok: boolean;
  errors: DAGValidationError[];
}

export interface DAGExecutionOptions<T = unknown> {
  maxConcurrency?: number;
  maxConcurrent?: number;
  maxParallelism?: number;
  concurrency?: number;
  parallelism?: number;
  maxAttempts?: number;
  failFast?: boolean;
  serializeFileConflicts?: boolean;
  executeTask?: DAGTaskFunction<T>;
  execute?: DAGTaskFunction<T>;
  executor?: DAGTaskFunction<T>;
  taskExecutor?: DAGTaskFunction<T>;
  retries?: number;
  retryDelayMs?: number;
  continueOnError?: boolean;
  strictValidation?: boolean;
  signal?: AbortSignal | null;
  onEvent?: (event: DAGEvent) => void;
  onTaskStart?: (task: DAGTask<T>, context: DAGTaskContext) => void | Promise<void>;
  onTaskComplete?: (
    task: DAGTask<T>,
    value: T,
    context: Pick<DAGTaskContext, 'id' | 'wave' | 'attempts' | 'durationMs'>,
  ) => void | Promise<void>;
  onTaskError?: (
    error: unknown,
    task: DAGTask<T>,
    context: Pick<DAGTaskContext, 'id' | 'wave' | 'attempts'>,
  ) => void | Promise<void>;
}

export type BuildNodeFunction<T = unknown> = (
  node: BuildNode,
  context: DAGTaskContext,
) => T | Promise<T>;

export interface BuildDAGExecutionOptions<T = unknown>
  extends Omit<
    DAGExecutionOptions<T>,
    'executeTask' | 'execute' | 'executor' | 'taskExecutor' | 'onTaskStart' | 'onTaskComplete' | 'onTaskError'
  > {
  executeTask?: BuildNodeFunction<T>;
  execute?: BuildNodeFunction<T>;
  executor?: BuildNodeFunction<T>;
  taskExecutor?: BuildNodeFunction<T>;
  onTaskStart?: (node: BuildNode, context: DAGTaskContext) => void | Promise<void>;
  onTaskComplete?: (
    node: BuildNode,
    value: T,
    context: Pick<DAGTaskContext, 'id' | 'wave' | 'attempts' | 'durationMs'>,
  ) => void | Promise<void>;
  onTaskError?: (
    error: unknown,
    node: BuildNode,
    context: Pick<DAGTaskContext, 'id' | 'wave' | 'attempts'>,
  ) => void | Promise<void>;
}

export interface DAGEvent {
  type:
    | 'wave-start'
    | 'wave-complete'
    | 'task-start'
    | 'task-complete'
    | 'task-error'
    | 'task-skip'
    | 'done';
  [key: string]: unknown;
}

export interface DAGExecutionResult<T = unknown> {
  ok: boolean;
  goal: string | null;
  waves: TaskWaves;
  completed: string[];
  failed: string[];
  skipped: string[];
  completedTasks: string[];
  failedTasks: string[];
  skippedTasks: string[];
  waveTasks: DAGTask<T>[][];
  completedResults: DAGTaskResult<T>[];
  failedResults: DAGTaskResult<T>[];
  results: Record<string, DAGTaskResult<T>>;
  outputs: Record<string, T | undefined>;
  errors: Array<DAGTaskError & { id?: string }>;
  durationMs: number;
  aborted: boolean;
}

export declare class DAGError extends Error {
  constructor(
    message: string,
    options?: {
      code?: string;
      errors?: DAGValidationError[];
      tasks?: DAGValidationResult['tasks'];
      waves?: TaskWaves;
    },
  );
  code: string;
  errors: DAGValidationError[];
  tasks: DAGValidationResult['tasks'];
  waves: TaskWaves;
}

export interface DAGValidateOptions {
  serializeFileConflicts?: boolean;
}

export declare function validateTaskGraph(
  input: DAGInput,
  options?: DAGValidateOptions,
): DAGValidationResult;
/** Validate a BuildDAG's goal and node fields before execution. */
export declare function validateBuildDAG(input: DAGInput): BuildDAGValidationResult;
export declare function buildTaskWaves(input: DAGInput, options?: DAGValidateOptions): TaskWaves;
export declare function findFileConflicts(input: DAGInput): Array<{ file: string; ids: string[] }>;
export declare const planTaskWaves: typeof buildTaskWaves;
export declare const buildWaves: typeof buildTaskWaves;
export declare const planWaves: typeof buildTaskWaves;

export declare class TaskDAGExecutor<T = unknown> {
  constructor(
    options?: DAGExecutionOptions<T> | BuildDAGExecutionOptions<T> | DAGTaskFunction<T> | BuildDAG | DAGTask<T>[],
    maybeOptions?: DAGExecutionOptions<T> | BuildDAGExecutionOptions<T>,
  );
  readonly tasks: Array<DAGTask<T> | BuildNode> | null;
  readonly buildDAG: BuildDAG | null;
  readonly goal: string | null;
  readonly maxConcurrency: number;
  readonly retries: number;
  readonly retryDelayMs: number;
  readonly continueOnError: boolean;
  readonly strictValidation: boolean;
  readonly serializeFileConflicts: boolean;
  executeTask: DAGTaskFunction<T> | null;
  signal: AbortSignal | null;
  plan(tasks: DAGInput<T>): TaskWaves;
  planBuild(dag: BuildDAG): TaskWaves;
  planDAG(dag: BuildDAG): TaskWaves;
  waves(tasks: DAGInput<T>): TaskWaves;
  validate(tasks: DAGInput<T>): DAGValidationResult;
  validateBuild(dag: BuildDAG): DAGValidationResult;
  validateDAG(dag: BuildDAG): DAGValidationResult;
  planGraph(tasks: DAGInput<T>): DAGValidationResult;
  fileConflicts(tasks: DAGInput<T>): Array<{ file: string; ids: string[] }>;
  execute(dag: BuildDAG, options?: BuildDAGExecutionOptions<T>): Promise<DAGExecutionResult<T>>;
  execute(tasks?: DAGInput<T> | null, options?: DAGExecutionOptions<T>): Promise<DAGExecutionResult<T>>;
  run(tasks: DAGInput<T>, options?: DAGExecutionOptions<T>): Promise<DAGExecutionResult<T>>;
  executeDAG(tasks: DAGInput<T>, options?: DAGExecutionOptions<T>): Promise<DAGExecutionResult<T>>;
  executeBuild(dag: BuildDAG, options?: BuildDAGExecutionOptions<T>): Promise<DAGExecutionResult<T>>;
  runBuild(dag: BuildDAG, options?: BuildDAGExecutionOptions<T>): Promise<DAGExecutionResult<T>>;
  build(dag: BuildDAG, options?: BuildDAGExecutionOptions<T>): Promise<DAGExecutionResult<T>>;
  runParallel(tasks: DAGInput<T>, options?: DAGExecutionOptions<T>): Promise<DAGExecutionResult<T>>;
  executeSafe(tasks: DAGInput<T>, options?: DAGExecutionOptions<T>): Promise<DAGExecutionResult<T>>;
  static plan(tasks: DAGInput): TaskWaves;
  static buildWaves(tasks: DAGInput): TaskWaves;
  static buildTaskWaves(tasks: DAGInput): TaskWaves;
  static validate(tasks: DAGInput): DAGValidationResult;
  static execute<T = unknown>(
    tasks: DAGInput<T>,
    options?: DAGExecutionOptions<T>,
  ): Promise<DAGExecutionResult<T>>;
}

export declare function createTaskDAGExecutor<T = unknown>(
  options?: DAGExecutionOptions<T> | BuildDAGExecutionOptions<T> | DAGTaskFunction<T> | BuildDAG,
): TaskDAGExecutor<T>;

export declare const TaskDagExecutor: typeof TaskDAGExecutor;
export declare const createTaskDagExecutor: typeof createTaskDAGExecutor;
export default TaskDAGExecutor;
