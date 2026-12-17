# Planner-authored task DAGs

Kiln's coding-agent planner may include an optional \`tasks\` array in its \`<kiln_blueprint>\` JSON. A flat \`files\` plan remains valid for small changes. For multi-part work, task nodes let Kiln validate the implementation sequence before spending builder calls.

## Task shape

~~~json
{
  "goal": "Add a typed service and a page",
  "acceptance": ["The page composes the service correctly"],
  "files": [
    { "path": "src/types.ts", "action": "create", "why": "shared contract" },
    { "path": "src/service.ts", "action": "create", "why": "service logic" },
    { "path": "src/page.ts", "action": "create", "why": "page composition" }
  ],
  "tasks": [
    {
      "id": "types",
      "title": "Create shared types",
      "targetFiles": ["src/types.ts"],
      "dependsOn": [],
      "contractSummary": "Export the User type with an id string.",
      "instructions": "Create the shared User type.",
      "acceptance": ["User is exported"]
    },
    {
      "id": "service",
      "title": "Create service module",
      "targetFiles": ["src/service.ts"],
      "dependsOn": ["types"],
      "contractSummary": "Export a greeting function that accepts User.",
      "instructions": "Implement the greeting service using the shared type.",
      "acceptance": ["The service imports User", "The greeting function is exported"]
    },
    {
      "id": "page",
      "title": "Create page module",
      "targetFiles": ["src/page.ts"],
      "dependsOn": ["service"],
      "contractSummary": "Export a page label derived from the service.",
      "instructions": "Compose the page from the service.",
      "acceptance": ["The page module exports its label"]
    }
  ],
  "contracts": [],
  "dependencies": { "add": [], "remove": [] }
}
~~~

## Host-enforced rules

- A plan may contain at most 24 tasks. Each task has a stable 1–64 character id, bounded text fields, one or more safe relative target paths, explicit dependency IDs, and 1–12 observable acceptance criteria.
- Every file in \`files\` must be owned by exactly one task when \`tasks\` is present. Task ownership cannot overlap, and a task cannot target an undeclared file.
- Missing dependencies, duplicate IDs, self-dependencies, duplicate edges, and dependency cycles reject the whole blueprint before execution.
- A task DAG is optional. Existing flat blueprints continue through the existing single-turn builder path.
- Validated task plans are converted to the existing \`TaskDAGExecutor\` contract. Dependency waves run with the configured concurrency ceiling; dependent tasks wait for prerequisites. Failed nodes propagate skips to dependents while independent nodes can finish.
- Every node gets one builder call with its own title, target files, dependencies, contract summary, instructions and task acceptance criteria. Before applying any output, the host rejects the entire node response if it writes outside its assigned files or omits an assigned file. The existing whole-run verification, acceptance, repair, model-call budget and loop guard remain authoritative after the DAG build.

## Boundaries

The planner's task-level acceptance criteria improve decomposition and give each builder call a focused contract. They are not treated as proof that a task succeeded. The actual verifier and whole-run acceptance checks decide whether the run passes.

This is task decomposition and execution orchestration, not a new model or a claim of improved benchmark accuracy. The planner can still make a poor plan; validation prevents malformed or unsafe graphs, while tests and verification catch incorrect implementation.
