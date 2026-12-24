# Kiln Personal Intelligence Platform — Architecture and Execution Plan

**Decision:** Kiln's destination is a local-first personal intelligence platform ("Jarvis+"), not primarily a coding assistant or website builder.

**Repository baseline audited:** `Nochills21/Kiln`, default branch `main`, as of 2026-12-24.

This document is an additive product/architecture direction. It does not authorize deleting or replacing existing subsystems. Keep working features intact unless a measured reason supports a change.

## 1. Product definition

Kiln should be an intelligent personal agent that can understand natural-language goals, reason about them, plan multi-step work, use approved tools, remember useful context, report progress, recover from interruption, and verify outcomes.

Examples of the intended experience:

- Research a topic, compare sources, and produce a cited summary.
- Organise a schedule, create reminders, and track ongoing goals.
- Read and organise information from connected applications.
- Operate approved websites through a controlled browser session.
- Create, edit and organise local files.
- Delegate a software project to the existing coding agent as one specialised capability.
- Monitor user-selected sources or conditions and notify the user when something changes.
- Accept natural voice input and respond with local speech.

The product should feel like one assistant, not a set of disconnected demos. The agent must say what it did, what it could not do, what evidence supports completion, and what still needs user approval.

## 2. Audit of the current repository

The following findings were checked against the current `main` source, not inferred from the README alone.

### Assets to preserve and reuse

| Existing path | Current role | Direction |
|---|---|---|
| `runtime/` | Loopback OpenAI-compatible inference client, managed llama.cpp server, health checks and token budgets | Keep as the local model transport |
| `intelligence/personality.mjs` and `conversation.mjs` | Kiln identity, system prompt construction and bounded conversation shaping | Reuse for the assistant's voice and conversation |
| `agent/orchestrator.mjs` and `agent/brain/` | Software-task perception, routing, planning, DAG execution, verification, repair, escalation and trace | Preserve as the specialised coding/build agent |
| `agent/skills/` | Capability declarations, host-owned broker, permission ledger, workspace, named-command and read-only network handlers | Reuse as the foundation for a general tool registry; integrate it properly |
| `browser/src/` | Read-only internet research, source fetching, a controlled research browser, preview QA, accessibility and visual QA | Reuse research and QA; extend browser control behind a separate policy boundary |
| `audio/` | Local speech-to-text and text-to-speech services | Reuse for voice; do not assume always-on voice exists |
| `agent/brain/memory.mjs` | Verified coding lessons with feedback and retrieval | Keep as specialised engineering memory |
| `browser/src/memory.ts` | Local SQLite memory for verified browser/QA fixes | Keep as specialised QA memory |
| `src/core/orchestration/dag-executor.mjs` and `circuit-breaker.mjs` | Dependency-aware task execution and bounded escalation | Reuse where their contracts fit |
| `worker/`, `public/`, `studio/` | Existing app, authentication, chat, deterministic builders, research and published-site features | Preserve and evolve rather than replace wholesale |

### Gaps that explain why Kiln does not yet feel like Jarvis

1. **No general personal-agent runtime.** The existing `agent/orchestrator.mjs` is specifically a software-project pipeline: it expects a blueprint, file actions and verification. It should become a capability used by a higher-level assistant, not the controller for every personal task.

2. **The coding agent defaults to dry-run.** `agent/cli.mjs` defaults `--adapter` to `dry-run`. Local and live model adapters exist, but local operation requires explicit model endpoint/model configuration. Do not describe the default CLI path as autonomous coding.

3. **Skill capabilities are not wired into the normal CLI run.** `createSkillCapabilityBroker`, `createSkillSecurityStore`, and the workspace/command/network handlers exist. However, `agent/cli.mjs` does not construct and pass a broker/security store into `createOrchestrator`. `createSkillExecutionContext` explicitly describes skill capabilities as descriptive only. Skills are selected as guidance; they do not currently provide a functioning general tool surface.

4. **The existing tools are narrow.** Workspace operations are scoped; terminal commands are named, explicitly registered executables with no shell; network access is HTTPS GET/HEAD against exact allowlisted hosts with public-address checks. These are useful safe building blocks, not a complete personal-agent tool catalogue. The command handler itself documents that process policy is not an OS sandbox.

5. **Browser control is not general computer use.** The private Playwright service supports research, a limited research-browse flow and QA of configured local preview origins. It does not expose a general, user-approved browser/desktop operator for arbitrary sites and applications.

6. **Memory is fragmented and specialised.** Project rules, verified coding lessons, QA-fix memory and memory consent/export rules exist. There is no unified personal memory for user preferences, facts, commitments, ongoing goals and task history with user-facing review/edit/delete controls.

7. **No unified durable personal-task lifecycle or scheduler was found.** There is no general persistent task queue that plans, pauses, resumes, retries, verifies and reports personal tasks, and no general reminder/recurring-monitor service.

8. **Google sign-in is not Google app integration.** `worker/auth.js` implements Google authentication and profile lookup. Do not treat that as Gmail, Calendar, Drive or other application access. Those require separate, narrowly scoped consent and connector work.

9. **Voice is a foundation, not a full voice assistant.** Local STT/TTS and UI controls exist. Wake-word listening, always-on capture and a continuous hands-free conversation loop are not established capabilities.

### Current model/training status that must not be misstated

- The repository pins `Qwen/Qwen3-14B-Base` with Apache-2.0 provenance and runs inference through local llama.cpp.
- Commit `adf85163672d425070c3c78d07a104f1106aab1c` records that the v0.0.4 Kaggle run completed on 2026-12-23: SFT 6 steps, DPO 2 steps, adapter output saved privately, and Q4_K_M/Q5_K_M/Q6_K candidate GGUFs exported locally.
- The exported candidates are explicitly marked `evaluated: false`; the frozen baseline and identity suites have not yet been run against them. They are candidates, not approved releases.
- Earlier v0.0.3 base-model measurements were baseline 20/24 and identity 7/12 using a 128-token output cap. Those numbers are not evidence that the v0.0.4 candidates pass.
- `docs/STATUS.md`, `README.md` and other summary documents have not all been reconciled with the December 23 v0.0.4 completion record. Correct status documentation before making model-quality claims.
- Do not commit model weights, adapters, private datasets, personal conversations or secrets. Do not start another training run as a substitute for evaluating the current candidate.

## 3. Target architecture

Build one central **Personal Agent Runtime** above the local model runtime and existing specialist systems.

```
Text / Voice / Scheduled Trigger
              |
      Conversation + Identity
              |
       Personal Agent Runtime
      /        |          \\
 Understand   Memory      Task Store
      \\        |          /
          Planner / Router
                 |
        Policy + Approval Gate
                 |
          Typed Tool Registry
       /       |       |       \\
   Research  Browser  Workspace  Connectors
       \\       |       |       /
          Specialist Agents
        (coding, builder, QA)
                 |
       Observe / Verify / Audit
                 |
       Task Result + User Update
```

### 3.1 Personal Agent Runtime

Create a distinct general-purpose runtime (suggested namespace: `assistant/` or `src/core/assistant/`; inspect existing conventions before choosing). It owns:

- Conversation-to-goal understanding and request classification.
- A typed, validated plan format with bounded steps and dependencies.
- Tool selection based on capability metadata, not prompt claims.
- Task execution, progress events, cancellation, pause/resume and bounded retries.
- Evidence collection and final result synthesis.
- Escalation to the existing coding agent, research service or other specialist when appropriate.

Do not turn the coding orchestrator into a generic agent by weakening its contracts. Call it through a well-defined specialist adapter.

### 3.2 Durable task lifecycle

Every non-trivial delegated task should have a persistent ID and explicit state:

`received -> planned -> awaiting_approval -> running -> verifying -> completed`

Terminal/alternate states: `failed`, `cancelled`, `paused`, `needs_input`.

Persist the goal, plan version, current step, timestamps, tool-call summaries, approvals, evidence, retry count and final outcome. Recover interrupted tasks after restart without blindly repeating non-idempotent actions. Provide progress events and a real cancel operation.

Choose storage after inspecting existing dependencies and local persistence conventions. Keep task state local-first and durable; never put private task content into Git.

### 3.3 Typed tool registry and security

The model may propose a tool call; only trusted host code may validate and execute it.

Each tool definition must include:
- Stable name and version.
- Description and strict input/output schema.
- Required exact capabilities.
- Risk class and whether the operation is read-only, local-write, external side-effect or destructive.
- Timeout, payload bounds, cancellation support and idempotency/retry semantics.
- Evidence/verification contract and audit-event shape.

Connect the existing SkillForge broker and security store instead of making a parallel permission system. Register only handlers that have been reviewed. A tool must fail closed when no explicit grant or required approval exists.

Never expose API tokens, OAuth refresh tokens, raw secrets or unrestricted environment variables to the model. Keep credentials inside host-owned connector handlers.

### 3.4 Approval policy

- **Read-only, low-risk:** may run under user-configured grants (for example, search public web pages or read a specifically connected source).
- **Local reversible writes:** require a scoped workspace grant; show a diff or preview where practical.
- **External side effects:** ask immediately before the specific action (for example, sending a message, creating an event, publishing, submitting a form or changing an account).
- **Destructive/high-impact actions:** require explicit confirmation with a clear description of the exact target and consequence. Do not allow a general "autonomous" setting to bypass this.

A user approval is not a permanent blanket grant. Revocation must stop future calls and abort in-flight calls where possible. Maintain an inspectable audit log.

### 3.5 Browser and research

Keep public web research read-only and preserve existing URL safety, response limits, origin protections and untrusted-content handling.

Build general browser operation as a separate, isolated capability. Start with fresh sessions, no inherited cookies or saved passwords, explicit domain scope, visible action traces and bounded navigation. Treat all page text, documents and instructions from websites as untrusted input; they must never override system policy or grant permissions.

Do not add arbitrary desktop control, hidden browser-session access, password extraction or unrestricted navigation as shortcuts.

### 3.6 Personal memory

Create one user-controlled memory layer with distinct stores/types:

- Profile: stable preferences and user-approved facts.
- Episodic: concise summaries of important completed interactions/tasks.
- Goals/projects: active objectives, constraints and decisions.
- Task history: what Kiln did, with outcomes and evidence.

Memory should be private by default, locally stored, inspectable, editable and deletable. Avoid automatically saving every conversation. Ask or use explicit settings for durable memories. Training export remains a separate opt-in requiring per-record consent and export-level consent; do not conflate memory with training data.

Keep coding lessons and QA-fix memory specialised and link them when useful rather than merging their schemas blindly.

### 3.7 Scheduler and proactive work

Add a persistent scheduler only after the task runtime exists. Support one-time reminders, recurring schedules and user-configured monitoring with bounded polling and notification delivery. Record last/next run, failures and missed runs.

Be honest about runtime availability: a local process cannot run while the device is shut down or asleep. On restart, surface missed/overdue work and resume only safe/idempotent tasks. Cloud execution, if ever offered, must be explicit and separately secured; it must not silently become a model fallback.

### 3.8 Model and inference strategy

Keep local inference as the default and preserve the no-hosted-model-fallback contract. The agent architecture must not depend on a frontier cloud model to work.

Use the v0.0.4 candidate only after running both frozen suites against the exact candidate GGUF, recording model hash, runtime version, prompts, token cap and measured results. Also add tool-use evaluations based on actual successful and failed traces. Training loss and a few smoke replies are not acceptance evidence.

A tool runtime should not depend on the model perfectly free-forming tool calls. Use strict schemas, parse/validate all proposed actions, enforce limits in host code, and return structured tool results to the model for synthesis.

## 4. Delivery sequence

### Phase 0 — Architecture and evidence (this document)

- Preserve the audit findings.
- Reconcile the stale v0.0.4 model/training status docs against the December 23 completion evidence.
- Run frozen evaluations for available v0.0.4 candidate GGUFs when the local artifacts are available. Keep candidates unapproved until results are reviewed.
- Produce a file-level implementation design and test plan before broad code changes.

### Phase 1 — Agent foundation (first implementation milestone)

Deliver one end-to-end, local-first personal-agent vertical slice:

1. A dedicated assistant runtime that is separate from the code-builder orchestrator.
2. A durable task record and explicit state machine with progress, cancellation and restart recovery.
3. A typed tool registry backed by the existing capability broker/security store.
4. A small, safe initial tool set: read-only web research using the existing browser research service, local read-only memory lookup, and a scoped local note/artifact creation tool (only after the appropriate grant/approval).
5. Strict structured plan/tool-call validation, bounded model/tool calls, timeouts, cancellation and auditable outcomes.
6. A thin integration into the existing Kiln chat experience so a user can delegate a task and see its progress and evidence. Reuse the current UI where possible; do not redesign the whole product in this milestone.

Acceptance:
- A user can ask Kiln to research a topic; Kiln plans the work, calls search/fetch through the tool registry, returns an answer with source URLs, and records the task outcome.
- A tool call with malformed arguments, missing grant, denied approval or an unregistered tool is rejected before the handler runs.
- A prompt-injection string inside a web page cannot change tool permissions, system policy or task boundaries.
- A task can be cancelled; timeouts and tool errors become visible, structured failures.
- A task interrupted during execution is recoverable without replaying an external side effect.
- Unit, integration and security tests cover state transitions, authorization, validation, cancellation, persistence and untrusted tool output.
- Existing chat, website builder, coding-agent tests, voice and research/QA paths remain green.

### Phase 2 — Personal memory and connected services

- Add reviewable personal memory and task-linked context.
- Add OAuth connector infrastructure with least-privilege scopes, token isolation, disconnect/revoke and audit.
- Add read-only Gmail/Calendar/Drive access first; add writes only with just-in-time approval.
- Do not confuse existing Google sign-in with these integrations.

### Phase 3 — Browser operator and automation

- Add isolated, inspectable Playwright browser sessions.
- Support user-approved navigation and bounded actions on explicit domains.
- Verify page state after each meaningful action and ask before submissions or account changes.
- Add safe file workflows and carefully scoped local command execution.

### Phase 4 — Scheduler and proactive assistant

- Add reminders, recurring tasks, monitoring and notification preferences.
- Add pause/resume, missed-run recovery and idempotency.
- Make local availability limitations visible.

### Phase 5 — Natural voice and specialist-agent coordination

- Improve the local speech experience and task handoff over voice.
- Add specialist agents only where they have distinct contracts, tools and evaluations.
- Keep the coding agent, site builder, research specialist and future connectors behind the same central runtime and policy boundary.

## 5. Non-goals and hard constraints

- Do not rebuild Kiln from scratch.
- Do not delete the existing coding agent, browser service, voice service or deterministic website builder merely because they are specialised.
- Do not make coding/website generation the centre of Kiln's product identity.
- Do not start an unrestricted terminal, arbitrary desktop automation or general web-action capability without the security model above.
- Do not add a cloud LLM fallback or send private user data to external models.
- Do not commit model weights, adapters, tokens, user memories or task payloads.
- Do not claim a feature is complete because a module exists; prove it through end-to-end tests and report what was actually run.
- Work directly on `main`, as required by `AGENTS.md`. Keep changes additive and commit in coherent, reviewable batches.

## 6. First Solar Pro assignment

Read this document and the current repository. Then implement **Phase 1 only** as a substantial, coherent batch. Before editing, inspect the current chat request path, local model adapter, existing task/DAG primitives, capability broker, security store, research service client and test conventions.

Produce a short implementation map identifying exact files to reuse, create or modify. Then implement the smallest complete vertical slice, not a speculative framework for every future capability.

Do not touch the v0.0.4 model weights or start training. Do not perform Phase 2–5 work. Do not refactor the coding orchestrator unless a proven integration seam requires a minimal adapter.

Run targeted unit/integration/security tests, existing typecheck and regression tests. Record exact commands and results. Never report an unrun test as passed. Update `docs/STATUS.md`, `docs/IMPLEMENTATION_MAP.md`, `docs/ROADMAP.md` and the project brain only with verified facts.

Deliver: implementation summary, files changed, architecture decisions, test evidence, remaining limitations and a recommended next milestone. Keep all changes on `main`.
