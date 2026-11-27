# Kiln Training Pipeline — Architecture Notes

This document is the Phase 0 reconnaissance record for `/training`. It maps the
live Kiln agent to the training/eval format so no exporter, teacher prompt, or
logger invents a competing protocol.

All paths below are relative to the Kiln repository root.

---

## 1. Runtime message protocol

Kiln's coding agent does **not** use OpenAI-native `tools` / `tool_calls`. Each
model turn is a two-message OpenAI-compatible chat completion:

```ts
// agent/adapters/models.mjs — createChatClient()
POST {baseUrl}/chat/completions
{
  model,
  messages: [
    { role: "system", content: <role prompt> },
    { role: "user",   content: <packed context> }
  ],
  temperature,
  max_tokens,
  stream: false
}
```

The assistant responds with plain text. For planner turns that text must be one
`<kiln_blueprint>…</kiln_blueprint>` block containing strict JSON. For builder
and debugger turns it must be only Kiln action tags. The training schema stores
the same `[system, user, assistant]` triple; it does not synthesize a
`tool_calls` array that the runtime never sends.

The three roles and their exact system prompts live in
`agent/adapters/models.mjs`:

| Role | Strong prompt | Fast prompt | Output contract |
|---|---|---|---|
| planner | `NEMOTRON_PLANNER_PROMPT` | `DEEPSEEK_PLANNER_PROMPT` | one `<kiln_blueprint>` JSON block |
| builder | `NEMOTRON_BUILDER_PROMPT` | `DEEPSEEK_BUILDER_PROMPT` | action tags only |
| debugger | `NEMOTRON_DEBUGGER_PROMPT` | `DEEPSEEK_DEBUGGER_PROMPT` | smallest repair action stream |

The router (`agent/brain/router.mjs`) chooses strong vs fast and the prompt;
the training exporter records the actual model and prompt text rather than
assuming a tier.

---

## 2. Planner contract

`agent/blueprint.mjs` defines the authority:

```text
<kiln_blueprint>
{
  "goal": "one sentence",
  "acceptance": ["observable check"],
  "files": [{ "path": "relative/path", "action": "create|modify|delete", "why": "why" }],
  "contracts": [{ "file": "relative/path", "code": "complete shared code" }],
  "dependencies": { "add": ["pkg"], "remove": [] }
}
</kiln_blueprint>
```

Validation rules mirrored in `training/schemas/trajectory.py`:

- `goal` non-empty; `acceptance` at least one item; `files` non-empty.
- relative paths only; absolute paths and `..` segments rejected.
- `action` is exactly `create`, `modify`, or `delete`; duplicate paths rejected.
- contracts must contain complete code; TODO/placeholder markers rejected.
- dependency arrays must contain non-empty package strings.

The workspace pre-flight (`agent/brain/workspace.mjs`) additionally checks that
`modify`/`delete` targets exist and `create` targets do not. Training data keeps
that pre-flight result in `metadata.preflight` when available.

---

## 3. Builder/debugger action grammar

`agent/patch.mjs` is the only action parser. The runtime grammar is:

```text
<file_write path="relative/path">complete new file</file_write>

<file_patch path="relative/path">
<<<<<<< SEARCH
old lines
=======
new lines
>>>>>>> REPLACE
</file_patch>

<install_packages>["zod"]</install_packages>

<verify/>

<think>optional private diagnosis; debugger prompt allows it</think>
```

Semantics mirrored by the training validator and eval harness:

- `file_write` only creates a new file unless `overwrite="true"`; path must stay
  inside the project.
- `file_patch` applies ordered SEARCH/REPLACE hunks. Exact match is tried first,
  then whitespace-normalized match. Multiple matches are rejected; an empty
  SEARCH block is rejected.
- `install_packages` never installs during apply; it returns the package list.
- `verify` is a no-op marker; the verifier is external.
- `think` is accepted by `parseActions` but is not a filesystem action.

Training `ToolCall` records are a structured mirror of these tags, while
`messages[].content` remains the exact assistant text so SFT trains the same
surface the runtime consumes.

---

## 4. Agent execution loop

Authority: `agent/brain/machine.mjs`, driven by `agent/orchestrator.mjs`.

```text
perceive -> route -> recall -> plan -> execute -> verify
                                  verify red -> heal -> verify
                                  verify stuck -> plan (bounded replan)
                                  verify green/exhausted -> synthesize -> done|failed
```

Important runtime facts:

- `createOrchestrator({ planner, builder, debugger, verify, ... }).run(brief)`
  owns phase order, model-call budget, attempt/replan caps, checkpoints and
  acceptance.
- Each model call is emitted as a `model` event and recorded by
  `agent/brain/trace.mjs`. The event includes `kind`, `model`, `modelTier`,
  `providerModel`, `ms`, and `chars` — not the prompt or completion.
- `apply` events record `source` (`builder` / `debugger` / `builder:<dag-node>`),
  `ok`, `touched`, and `failed` count.
- `verify` events record static status, stage names/ok/skipped/diagnostic counts,
  acceptance count, design-lint count, QA status, UI defect counts, visual
  score, viewports, and `passed`.
- A passing run goes through acceptance/design/UI checks and is recorded by the
  circuit breaker as success. A red run enters heal/replan with diagnostics in
  the standard shape.

The run result (`agent/orchestrator.mjs` `conclude`) returns:
`ok`, `attempts`, `states`, `events`, `builtBy`, `checkpoints`,
`staticVerification`, `turnDiff`, `escalation`, `verifications`, `dag`,
`perception`, `policy`, `design`, `projectRules`,
`ui: { report, defects, static }`, `synthesis`, `trace`, and `acceptance`.

---

## 5. Verification and QA

| Layer | Module | Training-relevant shape |
|---|---|---|
| Fast static gate | `src/core/verification/static-verification.mjs` | `passed`, `status` (`PASSED/FAILED/INCOMPLETE`), `diagnostics[]`, `skippedTools[]`, `uncheckedFiles[]` |
| Project stages | `agent/verify.mjs` | `{ ok, configured, stages[], skipped[] }`; stages `{ name, kind, ok, skipped, exitCode, ms, output, diagnostics[] }` |
| Diagnostics | `agent/verify.mjs`, `agent/brain/acceptance.mjs` | `{ stage, file, line, column, code, message }` |
| Plan/export/import checks | `agent/brain/acceptance.mjs` | `PLAN_FILE_NOT_CREATED`, `PLAN_FILE_MISSING`, `PLAN_FILE_NOT_DELETED`, `CONTRACT_INCOMPLETE`, `REGRESSION_DROPPED_EXPORT`, import diagnostics |
| Circuit breaker | `src/core/orchestration/circuit-breaker.mjs` | trigger reasons, attempt history, error signature, escalation packet |
| Browser QA | `agent/qa-client.mjs`, `browser/src/qaRunner.ts` | `{ ok, status, reasons, defects[], diagnostics[], score, viewports, artifacts }` |
| UI defects | `agent/brain/ui-defects.mjs` | one vocabulary: `{ id, source, severity, category, viewport, route, selector, evidence, expected, suggested_fix, file, line }` |
| Preview telemetry | `agent/brain/preview-telemetry.mjs` | bounded events plus `summary()` and `digest()`; never raw DOM dumps |

The training schema preserves diagnostics as `Diagnostic` objects and stores
full verification/QA reports in `metadata` when a trace provides them. The eval
harness never treats a skipped or unavailable check as a pass.

---

## 6. Existing logging and trace storage

| Store | Path | Contains | Privacy behavior |
|---|---|---|---|
| Run trace | `.kiln/brain/runs/<run-id>.jsonl` (`agent/brain/trace.mjs`) | phase facts, model identity, apply/verify/QA summaries, checkpoint ids | redacts `brief`, `prompt`, `content`, `patch`, `body`, credentials, and caps strings |
| Pipeline telemetry | `.kiln/telemetry/pipeline.jsonl` (`src/core/telemetry/pipeline-store.mjs`) | per-task cost/tokens/QA/messages/prompt/completion | scrubs keys, tokens, emails, private keys, home-directory names before persistence/export |
| Lessons | `.kiln/brain/lessons.jsonl` (`agent/brain/memory.mjs`) | verified fixes only | failure signature + patch, only after verification |
| Project rules | `.kiln/rules.md` (`src/core/memory/project-rules.mjs`) | recurring corrections | breaker-compatible bullets |
| Preview telemetry | browser service / `--telemetry <file>` | bounded runtime/layout/interaction events | digest only in prompts; raw stacks stay in events |
| QA artifacts | `.kiln/ui-artifacts/` or configured artifact dir | screenshots/reports | local runtime state |

**Gap filled by this pipeline:** the default run trace intentionally redacts
prompts and completions, and pipeline telemetry only has prompt/completion
fields when a caller records them. `training/hooks/trace_logger.mjs` is an
opt-in `fetchImpl` wrapper for `createModelAdapters` that writes exact
`[system, user, assistant]` records to JSONL without logging authorization
headers. The exporter can also read `.kiln/telemetry/pipeline.jsonl` for runs
that already record messages.

---

## 7. Canonical training format

`training/schemas/trajectory.py` defines:

- `ChatMessage` — exactly `system`, `user`, `assistant`, or `tool`.
- `ToolCall` — structured Kiln action (`think`, `file_write`, `file_patch`,
  `install_packages`, `verify`) with path, body, packages, and patch hunks.
- `KilnBlueprint` — strict planner JSON.
- `Diagnostic`, `VerificationStage`, `VerificationResult`, `UIDefect`.
- `SFTRecord` — a single model call: `messages` + parsed `actions` + optional
  blueprint/diagnostics/verification.
- `DPORecord` — a shared prompt with `chosen` and `rejected` assistant turns.

Mapping:

| Kiln runtime | Training field |
|---|---|
| `messages[0].content` | `SFTRecord.messages[0]` (`system`) |
| `messages[1].content` | `SFTRecord.messages[1]` (`user`) |
| assistant completion | `SFTRecord.messages[2]` (`assistant`) |
| `parseActions(completion)` | `SFTRecord.actions` |
| `parseBlueprint(completion)` | `SFTRecord.blueprint` |
| `verification.stages[].diagnostics` | `SFTRecord.diagnostics` |
| `run.trace.id` / logger run id | `metadata.run_id` |
| `model`/`modelTier` from adapter output | `metadata.model`, `metadata.tier` |

The training text is never rewritten: the assistant message is the raw runtime
completion, including tags and any tolerated `think` block. LLaMA-Factory exports
use `conversations` with `system` / `human` / `gpt`; the canonical JSONL keeps
`messages` for eval and Unsloth.

---

## 8. What this pipeline deliberately does not assume

- No native OpenAI tool schema exists in Kiln; do not train on `tool_calls`.
- No planner prose outside `<kiln_blueprint>` is valid.
- No `file_write` on an existing file is valid unless explicitly overwritten.
- A syntactically valid patch is not a verified fix; build/QA pass is separate.
- `.kiln/` is runtime state, not source; training data is written under
  `training/data/` and excluded from the Worker.
- The browser QA service is loopback-only; the teacher is build-time only.
