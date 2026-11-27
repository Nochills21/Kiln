---
id: ast-repo-map-and-task-dag
title: AST repo map and parallel task DAG
category: decision
status: active
tags: [browser, agent, context, orchestration]
created: "2026-11-23T14:09:54"
updated: "2026-11-23T19:06:53"
---

<!-- compiled_truth -->
## What was decided

`RepoMapIndexer` is the structural index for TypeScript, TSX, JavaScript, Python and CSS. It uses `web-tree-sitter` with the prebuilt `tree-sitter-wasms` grammars and extracts:

- POSIX relative path, SHA-256 content hash and mtime.
- Imports with raw source, resolved workspace-relative path or null, and named specifiers.
- Exports with `component`, `function`, `class`, `interface`, `type`, `const` or `route`, a compact signature and one-based line.

The indexer skips `node_modules`, `.git`, `.next`, `dist`, `build`, `.kiln` and other build output, honors root `.gitignore` patterns including negation, and excludes common lockfiles. It indexes incrementally by mtime, re-reads selected paths through `refresh`/`indexFile`, supports `@/` and `~/` aliases, and can persist its cache to an explicit cache file. The request path exposes a typed facade at `src/core/context/repo-map.ts`; the runtime is `repo-map.mjs` with declarations in `repo-map.d.mts`.

`TaskDAGExecutor` plans dependency waves and executes each wave with bounded concurrency. It accepts generic task objects and the planner contract:

```ts
interface BuildNode {
  id: string;
  title: string;
  targetFiles: string[];
  dependsOn: string[];
  contractSummary: string;
  instructions: string;
}
interface BuildDAG {
  goal: string;
  nodes: BuildNode[];
}
```

A whole `BuildDAG` can be passed to the constructor, `plan`/`planBuild`, or `execute`/`executeBuild`; the goal is preserved on the execution result and each runner receives the full node. `targetFiles` is the node's write set for conflict serialization. Before execution, a `BuildDAG` must satisfy the planner contract: `goal`, and every node's `id`, `title`, `targetFiles` (non-empty), `dependsOn` (explicit, may be empty), `contractSummary` and `instructions`. Violations report `DAG_GOAL_MISSING`, `DAG_NODE_INVALID`, `DAG_NODE_ID_MISSING`, `DAG_NODE_TITLE_MISSING`, `DAG_NODE_TARGET_FILES_MISSING`, `DAG_NODE_DEPENDS_ON_MISSING`, `DAG_NODE_CONTRACT_SUMMARY_MISSING` and `DAG_NODE_INSTRUCTIONS_MISSING`; `validateBuildDAG` returns them without throwing, while execution throws `DAGError` (or returns them through `executeSafe`) before any node runs, including a BuildDAG supplied through the constructor. Validation also rejects duplicate ids, missing dependencies, self dependencies and cycles. By default, independent tasks that write the same file are serialized by adding an inferred dependency in input order; `serializeFileConflicts: false` disables that. A failed task marks its transitive dependents skipped while independent work continues. Retries, per-task runners, abort signals, event hooks and `executeSafe` are supported. The typed facade is `src/core/orchestration/dag-executor.ts`; it re-exports every public DAG type from `dag-executor.d.mts`, including `DAGInput`, `TaskWaves` and `DAGValidateOptions`, alongside the runtime functions and classes. `npm run types:check` compiles `tests/types/dag-executor.consumer.ts` against that facade, so a missing public type export fails typecheck. The runtime is `dag-executor.mjs` with declarations in `dag-executor.d.mts`.

`createOrchestrator` accepts an optional `buildDag` (a `BuildDAG`, or `({ blueprint, brief, attempt, policy }) => BuildDAG`) plus `buildConcurrency`. When present, the first execute turn runs that DAG through `TaskDAGExecutor`: every node gets its own builder call carrying `node` and `dag` context, its actions are applied as it finishes, independent nodes share a wave while dependents wait, and apply failures plus failed-node errors become the diagnostics for the unchanged verify/heal loop. The run result and trace record `dag`/`build-dag` with goal, waves, completed, failed and skipped nodes. The DAG owns only the first execute turn; re-plans and repairs keep the existing single-turn builder path, and without a `buildDag` the execute phase is byte-for-byte unchanged.

## Constraints

- `web-tree-sitter` is pinned to `0.20.8`: the prebuilt `tree-sitter-wasms@0.1.13` grammars use the older dynamic-linking format and do not load with `web-tree-sitter` 0.27.
- The AST indexer is the models' structural context. File discovery is shared through `src/core/context/workspace-walk.mjs`: `agent/repo-map.mjs` `scanRepo` and `RepoMapIndexer.index()` both call `walkWorkspace`, with the same skip directories, lockfiles and `.gitignore` rules. `createWorkspaceIndex()` walks once; `repoSkeleton()` feeds that workspace's supported paths to `indexer.indexPaths()` and returns `indexer.render({ maxChars })`, so pre-flight and the planner/builder/debugger `repoMap` see one file snapshot. If the grammars cannot load, the same records render the regex map instead. `agent/repo-map.mjs` keeps the cheap regex parser and map for the `map` command and non-AST fallback; the AST indexer is still not imported by the Worker.
- The DAG executor owns ordering, concurrency, validation and failure propagation only; the injected runner owns the build.
- Invalid graphs throw `DAGError` from `execute` by default. `executeSafe` returns the same error as a result. Task failures do not reject `execute`.
- `targetFiles` is documented as exclusive planner-owned scope; overlapping claims are safely serialized rather than run concurrently.

## Why

Full-file prompts do not scale past a dozen files and let drafting models hallucinate symbols and import paths. A compact AST skeleton keeps the planner grounded while incremental hashing avoids reparsing untouched files. Independent multi-file work also does not need to wait for unrelated work, so topological waves plus bounded concurrency shorten builds without changing the orchestrator's verify/heal contract.

See [[agent-cognitive-runtime]], [[inner-loop-verification]] and [[escalation-packet-contract]].


## Timeline

- time: 2026-11-23T14:09:54
  kind: decision
  summary: "Created this page: AST repo map and parallel task DAG"
  source: "src/core/context/repo-map.ts, src/core/orchestration/dag-executor.ts, tests/repo-map-indexer.test.mjs, tests/dag-executor.test.mjs"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T14:10:07
  kind: decision
  summary: Added a Tree-sitter AST repo-map indexer and a dependency-aware parallel task DAG executor.
  source: "src/core/context/repo-map.mjs, src/core/orchestration/dag-executor.mjs"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T14:13:36
  kind: evidence
  summary: "Focused AST indexer and DAG tests pass 12/12; project typecheck passes; full suite is 359 tests with 357 passing, and the only two failures remain the pre-existing tests/model.test.mjs corpus-weight assertions (9086 !== 20120)."
  source: "node --test tests/repo-map-indexer.test.mjs tests/dag-executor.test.mjs, npm run typecheck, npm test"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T14:18:43
  kind: decision
  summary: Indexed AST repo map and BuildDAG-driven parallel execution contract.
  source: "src/core/context/repo-map.mjs, src/core/orchestration/dag-executor.mjs"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T14:18:45
  kind: decision
  summary: "Adopted the exact BuildNode/BuildDAG planner contract; the executor accepts a whole DAG, preserves its goal, passes full nodes to runners, and uses targetFiles as the conflict write set."
  source: "src/core/orchestration/dag-executor.mjs, src/core/orchestration/dag-executor.d.mts, tests/dag-executor.test.mjs"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T14:19:57
  kind: evidence
  summary: "Focused indexer/DAG suites pass 13/13; full suite is 360 tests with 358 passing, and the only two failures remain the pre-existing model corpus-weight assertions (9086 !== 20120)."
  source: "node --test tests/dag-executor.test.mjs tests/repo-map-indexer.test.mjs, npm run typecheck, npm test"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T16:15:27
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "src/core/orchestration/dag-executor.mjs, tests/dag-executor.test.mjs"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T16:15:30
  kind: decision
  summary: "BuildDAG execution now validates goal and every BuildNode field (id, title, targetFiles, dependsOn, contractSummary, instructions) with DAG_* errors before any runner starts; dag-executor suite 12/12 and typecheck pass."
  source: "src/core/orchestration/dag-executor.mjs, tests/dag-executor.test.mjs"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T16:21:03
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "agent/orchestrator.mjs, agent/adapters/models.mjs"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T16:21:06
  kind: decision
  summary: "Wired TaskDAGExecutor into the orchestrator execute phase behind the optional buildDag/buildConcurrency options; node-scoped builder calls run in waves and the verify/heal flow is unchanged. Agent suite 12/12, brain/agent integration suites 18/18, typecheck pass."
  source: "agent/orchestrator.mjs, agent/adapters/models.mjs, tests/agent.test.mjs"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T16:25:13
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "agent/brain/workspace.mjs, agent/orchestrator.mjs, agent/adapters/models.mjs"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T16:25:16
  kind: reversal
  summary: "Overturned the 'not wired' note: the AST skeleton from createWorkspaceIndex.repoSkeleton now reaches planner, builder and debugger as repoMap, replacing the adapter's per-call regex scan; regex map remains the walker and fallback. Agent suite 13/13, brain/adapters/indexer suites 24/24, typecheck pass."
  source: "agent/brain/workspace.mjs, agent/orchestrator.mjs, agent/adapters/models.mjs, tests/agent.test.mjs"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T16:27:46
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "src/core/orchestration/dag-executor.ts, tests/types/dag-executor.consumer.ts"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T16:27:48
  kind: decision
  summary: "Exported DAGInput, TaskWaves and DAGValidateOptions from the typed facade and added npm run types:check compiling a consumer fixture; missing public type exports now fail the check. types:check, core:typecheck and dag-executor suite 12/12 pass."
  source: "src/core/orchestration/dag-executor.ts, tests/types/, package.json"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T19:06:51
  kind: decision
  summary: "Workspace and AST prompts now share one walker; repo skeleton is seeded from the workspace snapshot"
  source: "src/core/context/workspace-walk.mjs, src/core/context/repo-map.mjs, agent/repo-map.mjs, agent/brain/workspace.mjs"
  affects: [ast-repo-map-and-task-dag]

- time: 2026-11-23T19:06:53
  kind: decision
  summary: "Extracted the single workspace walker; scanRepo and RepoMapIndexer use it, and repoSkeleton parses the workspace's own path list instead of re-walking"
  source: "src/core/context/workspace-walk.mjs, agent/brain/workspace.mjs, tests/brain.test.mjs"
  affects: [ast-repo-map-and-task-dag]
