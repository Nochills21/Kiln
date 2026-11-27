/**
 * Compile-only consumer of the public DAG facade. It imports from the typed
 * entry point (never the `.mjs` runtime directly) so a missing or broken
 * public type export fails `npm run types:check`.
 */

import {
  DAGError,
  TaskDAGExecutor,
  createTaskDAGExecutor,
  planTaskWaves,
  validateBuildDAG,
  validateTaskGraph,
  type BuildDAG,
  type BuildDAGExecutionOptions,
  type BuildDAGValidationResult,
  type BuildNode,
  type DAGEvent,
  type DAGExecutionOptions,
  type DAGExecutionResult,
  type DAGInput,
  type DAGTask,
  type DAGValidateOptions,
  type DAGValidationResult,
  type TaskWaves,
} from '../../src/core/orchestration/dag-executor.js';

const nodes: BuildNode[] = [
  {
    id: 'types',
    title: 'Order types',
    targetFiles: ['src/types.ts'],
    dependsOn: [],
    contractSummary: 'export interface Order { id: string }',
    instructions: 'Add the Order contract.',
  },
  {
    id: 'page',
    title: 'Checkout page',
    targetFiles: ['src/Checkout.tsx'],
    dependsOn: ['types'],
    contractSummary: 'export default function Checkout()',
    instructions: 'Compose the checkout page.',
  },
];

const dag: BuildDAG = { goal: 'Build the checkout page', nodes };
const input: DAGInput = dag;
const validateOptions: DAGValidateOptions = { serializeFileConflicts: false };
const waves: TaskWaves = planTaskWaves(input, validateOptions);
const checked: DAGValidationResult = validateTaskGraph(input, validateOptions);
const built: BuildDAGValidationResult = validateBuildDAG(dag);

const executor = createTaskDAGExecutor<BuildNode>({ maxConcurrency: 2 });
const planned: TaskWaves = executor.planBuild(dag);
const buildOptions: BuildDAGExecutionOptions<BuildNode> = {
  executeTask: async (node) => node,
};
const execution: Promise<DAGExecutionResult<BuildNode>> = executor.execute(dag, buildOptions);

const events: DAGEvent[] = [];
const tasks: DAGTask[] = [{ id: 'solo', dependsOn: [] }];
const taskOptions: DAGExecutionOptions = {
  onEvent: (event) => events.push(event),
  serializeFileConflicts: false,
};
const runsGraph: Promise<DAGExecutionResult> = new TaskDAGExecutor({ ...taskOptions }).run(tasks);
const error: DAGError = new DAGError('invalid', { code: 'DAG_INVALID', waves });

export const publicDagApi = {
  dag,
  waves,
  checked,
  built,
  planned,
  execution,
  runsGraph,
  error,
};
