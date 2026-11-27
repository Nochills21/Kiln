/**
 * Typed entry point for the parallel task DAG executor.
 *
 * The implementation is plain ESM in `dag-executor.mjs`; declarations live in
 * `dag-executor.d.mts`. This facade keeps one runtime copy.
 */

export { default } from './dag-executor.mjs';

export {
  DAGError,
  TaskDAGExecutor,
  TaskDagExecutor,
  buildTaskWaves,
  buildWaves,
  createTaskDAGExecutor,
  createTaskDagExecutor,
  planTaskWaves,
  planWaves,
  validateBuildDAG,
  validateTaskGraph,
} from './dag-executor.mjs';

export type {
  BuildDAG,
  BuildDAGExecutionOptions,
  BuildDAGValidationResult,
  BuildNode,
  BuildNodeFunction,
  DAGEvent,
  DAGExecutionOptions,
  DAGExecutionResult,
  DAGInput,
  DAGTask,
  DAGTaskContext,
  DAGTaskError,
  DAGTaskFunction,
  DAGTaskResult,
  DAGTaskStatus,
  DAGValidateOptions,
  DAGValidationError,
  DAGValidationResult,
  TaskWaves,
} from './dag-executor.mjs';
