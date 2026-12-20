# Kiln — Master Goal, Engineering Record & Next Plan

Last updated: 2026-12-15

This is the canonical, factual project-status document for the Kiln Foundry
scratch-model effort. Update it whenever a meaningful implementation batch
lands. Distinguish implemented code from tested behavior, trained weights,
and future plans.

## 1. Main goal

Build **Kiln**, an independently developed, from-scratch language model and
agent that can serve as a genuinely capable chatbot and software builder.

The long-term target is a roughly **6-billion-parameter** model that can:

- Hold natural, coherent multi-turn conversations and follow context.
- Understand and generate English and Arabic, with broader multilingual
  capability as data and evaluation justify it.
- Plan, write, explain, debug and refactor code across multiple files.
- Build complete websites, web applications and software projects.
- Use approved tools to inspect files, edit projects, run checks and recover
  from failures.
- Reason through technical, mathematical and complex tasks with evidence,
  calibrated uncertainty and reliable verification.
- Run locally on user-controlled hardware, with a performance-first desktop
  and workstation development path and no dependency on a hosted inference
  API for core model inference.

The 6B target is an engineering destination, **not a claim that a 6B model
already exists or is trained**.

## 2. Non-negotiable project decisions

- **Scratch development:** initialize Kiln's model weights randomly and train
  Kiln's own tokenizer. Do not quietly substitute Qwen, Llama, DeepSeek or
  another pretrained model as the base.
- **No teacher-generated shortcut:** training data must have traceable
  provenance and reviewed licensing. Teacher/model-generated completions are
  excluded from the Foundry data path.
- **Local-first inference:** no hosted inference API as a required component.
- **Performance-first engineering:** desktop/workstation training and
  inference are the first optimization targets; mobile comes later.
- **Safety by architecture:** model-produced actions are proposals, never
  permissions. Runtime policy must enforce tool allowlists, path boundaries,
  approvals, resource limits and sandboxing independently.
- **Evidence over claims:** tests, training runs, model quality and benchmark
  results must be reported separately. A passing unit test is not proof of
  useful model intelligence.
- **Keep legacy experiments separate:** the older QLoRA/DPO and pretrained
  model experiments are not the Foundry scratch-model path.

## 3. Implemented engineering foundation

The following code has been added on the active Foundry development branch:

### Scratch model and pretraining
- A configurable decoder-only Transformer with RMSNorm, RoPE,
  grouped-query attention, SwiGLU, tied embeddings and optional gradient
  checkpointing.
- Architecture presets through a 6B configuration and parameter estimator.
- A local corpus curator with source/license/provenance gates, secret
  scrubbing, deduplication and document-level train/validation splits.
- A byte-level BPE tokenizer trained from the curated training split.
- Token-stream encoding and a single-device mixed-precision pretraining loop
  with evaluation, checkpointing and resume support.
- An experimental CUDA/NCCL FSDP2 multi-GPU training path. It remains
  experimental until exercised on real multi-GPU hardware.

### Chat SFT and local generation
- Human-reviewed, license-gated conversation curation.
- Assistant-only loss masking; system, user and tool observations remain
  context rather than supervised response targets.
- SFT training from a verified Kiln scratch checkpoint.
- Local autoregressive generation from Kiln checkpoints.

### Builder evaluation
- A deterministic fixture-based evaluator checks command results and required
  outputs with timeouts.
- A promotion gate checks minimum task counts, overall/category pass rates
  and regressions against a baseline.
- The evaluator is **not** a security sandbox. Untrusted code must run inside
  a disposable, network-restricted container or VM with resource limits and no
  credentials.

### Tool-use intelligence — current implementation
- A strict trajectory schema records ordered actions, tool observations,
  step dependencies, source/license provenance, human review and verification
  evidence.
- Action contracts cover file inspection/search, writes/patches, command
  requests, browser interactions and verification.
- Mutating actions require explicit approval metadata in the recorded
  trajectory. This is training metadata, not runtime authorization.
- The curation CLI rejects invalid/unreviewed records and emits a rejection
  audit.
- A fail-closed runtime policy decision engine checks host-owned tool
  allowlists, readable/writable roots, exact argv command allowlists, HTTPS
  browser hosts, action/argument limits and approval grants bound to the exact
  action-payload SHA-256. Mutation and verification approvals cannot be disabled
  by weakening the policy list. It returns decisions only; it executes nothing.
- A non-executing tool-plan evaluator checks proposed action sequences against
  a versioned task manifest. It validates action schemas, dependency order,
  task-specific allowlists, required ordered tool sequences, approval metadata
  and final verification; missing proposals fail and each report hashes its
  benchmark manifest. The committed benchmark is a tiny public format example,
  not evidence of model capability.
- A converter maps reviewed trajectories into Kiln SFT conversations:
  assistant tool actions use `<|tool_call|>`, observations use
  `<|tool_result|>`, and final outcome/evidence uses `<|tool_summary|>`.
- The tokenizer registers those markers as atomic special tokens. Existing
  assistant-only SFT masking supervises model actions/summaries and masks tool
  observations.
- Recovery links connect corrective actions to earlier failed steps; a
  successful trajectory must recover every failure and end with a successful
  observation plus passing final verification.
- The converter uses the shared SFT sanitizer before writing records.
- Automated tests cover trajectory validation, approval metadata, path safety,
  dependencies, recovery, conversion and observation loss masking.

**Important compatibility note:** the expanded tokenizer vocabulary changes
the model embedding size. Retrain the tokenizer and scratch model together
before using the new tool-use tokens. Older checkpoints are not compatible
with the expanded model configuration without an explicit migration strategy.

## 4. What has NOT happened yet

- No 6B model has been trained.
- No pretraining corpus has been assembled, audited and approved at the scale
  required for the target.
- No full-scale training run or multi-node/multi-GPU validation has completed.
- No tool-use SFT run has been performed with real curated trajectories.
- No mutating tool executor, command runner or browser executor has been
  shipped. The read-only registry executes only file inspection/search.
  The Node desktop host can now admit, run, cancel and inspect persistent
  read-only tasks through a bounded JSONL bridge. Each action still passes
  through the audited ToolRuntime and durable checkpoints. The host approval
  ledger and hash-chained audit journal exist, but no consent UI, isolated
  command execution or production network-layer SSRF protection exists yet.
- No claim of autonomous website/app building competence is supported yet.
- No broad, frozen, independently reviewed benchmark has established chat,
  reasoning, coding or builder quality.
- No production local inference runtime or quantized 6B deployment has been
  completed.

## 5. Next implementation plan

Work in substantial, cohesive, reviewable batches on the Foundry branch. Do not merge to
`main` automatically.

### Phase A — finish the tool-use training path
1. Validate the tokenizer/SFT token contract in CI.
2. **Implemented:** add a non-executing action-plan evaluator for schema
   validity, dependency ordering, task-specific tool allowlists, required
   ordered tool sequences, mutation approval metadata and final verification.
3. **Implemented:** add a versioned benchmark manifest format with public,
   validation and held-out split support, manifest SHA-256 reporting,
   per-category metrics and explicit missing-proposal failures.
4. Grow the example manifest into a sufficiently large, human-authored,
   independently reviewed frozen benchmark. Keep real held-out tasks private
   and do not tune against them.
5. Add a dedicated tool-SFT training/evaluation recipe and compare against
   chat-only baselines. Do not train until the dataset is reviewed and large
   enough to justify a run.

### Phase B — runtime agent safety and execution
1. **Implemented:** add a fail-closed policy decision layer with tool allowlists,
   read/write roots, exact command argv allowlists, HTTPS host allowlists,
   bounded plans and payload-bound approval hashes.
2. **Implemented:** add a host-owned typed registry with strict argument
   schemas, duplicate-registration rejection, JSON-schema discovery and
   policy-before-dispatch behavior. Only read-only tools are executable.
3. **Implemented:** add bounded `inspect_file` and `search_files` workspace
   adapters using descriptor-relative no-follow opens; reject symlinks and
   non-regular files and hash returned results. The workspace root itself is
   pinned by opening every absolute path component with no-follow semantics,
   rejecting symlinked ancestors and preventing later path replacement from
   redirecting the reader.
4. **Implemented:** add a host-owned SQLite approval ledger. Grants require
   host-confirmed consent and are one-time, expiry-bound, and tied to exact
   action digest, workspace, session and policy.
5. **Implemented:** add an append-only JSONL audit journal with sequence and
   previous-hash links, fsync, restricted file permissions and integrity
   verification. This detects edits/truncation but is not tamper-proof against
   a privileged actor who can rewrite the complete journal.
6. **Implemented:** add an audited read-only `ToolRuntime` dispatcher. It
   requires durable admission logging before dispatch, logs policy denials and
   completion/failure metadata, and never places file contents/raw arguments in
   the journal. A post-execution audit failure is explicitly surfaced.
   Registry results distinguish handler invocation from policy/validation
   rejection; unexpected handler exceptions are contained and audited.
7. **Implemented:** make audit journal operations safe across threads and
   independently opened journal handles, including serialized appends,
   reopen-and-append verification, incomplete-line detection and hash-chain
   checks. The JSONL writer uses actual newline delimiters.
8. **Implemented:** make bounded file-search truncation reporting precise when
   the scan actually stops at a file/result cap; an exact complete result set
   at the cap is not falsely labeled truncated.
9. **Implemented:** harden the audited dispatcher envelope. It rejects malformed,
   non-JSON/non-finite, oversized and overlong calls before dispatch, records
   bounded rejection metadata, and avoids echoing untrusted argument values
   from schema or handler exceptions. The maximum serialized call size is 256 KiB.
10. **Implemented:** enforce the same envelope invariants in the typed registry
   itself, so callers cannot bypass the dispatcher and reach unbounded lookup,
   validation or handler paths. Invalid tool-name types, IDs, arguments,
   approval flags, non-finite JSON and oversized calls fail before lookup.
11. **Implemented:** freeze tool registration when a registry is bound to the
   runtime and deep-copy the validated host policy at construction, preventing
   accidental late handler registration or caller-side policy mutation from
   changing a live runtime.
12. **Implemented:** add deterministic multi-step orchestration over the
   audited read-only runtime. Plans are strict, bounded DAGs with stable
   topological ordering, unique IDs, dependency/cycle checks, workspace/session/
   policy binding, stop-on-failure and explicit independent-branch continuation.
   Every step still goes through ToolRuntime; plan admission and completion are
   journaled. Host cancellation is checked between calls and fails closed if
   its callback errors. No additional tool capabilities are enabled.
13. **Implemented:** add a durable SQLite task ledger with canonical plan
   hashes, task idempotency, unique task IDs, atomic worker claims, expiring
   leases, heartbeats, per-step checkpoints, result digests and recovery of
   interrupted work. Completed steps remain checkpointed; only an in-flight
   read may be replayed after a crash before its checkpoint commits.
14. **Implemented:** connect persistent tasks to the audited read-only runtime.
   The resume path verifies workspace/session/policy identity, skips completed
   steps, renews leases, checkpoints failures/cancellation and never stores raw
   tool result bodies. This is at-least-once for interrupted reads, not
   exactly-once execution.
15. **Implemented:** add a versioned JSONL Node/Python host protocol and shell-free desktop adapter. V1 now supports plan validation, durable task creation, read-only task execution, cooperative cancellation, task reads and event reads. Runtime policy, workspace roots, audit path and workspace/session identity are constructed from trusted host startup configuration; no arbitrary Python dispatch is exposed.
16. Add a real host consent UI and externally anchor signed audit checkpoints.
17. Add a dedicated isolated execution service for commands and generated code
   with network, CPU, memory, process and time limits.
18. Add network-layer browser redirect/DNS/IP controls and human handoff. Do
   not register write/patch/command/browser tools before these independent
   enforcement layers are implemented and tested.

### Phase C — prove useful intelligence
1. Build separate evaluations for chat, Arabic/English, coding, debugging,
   multi-file editing, web application generation, tool use and reasoning.
2. Use frozen tasks, hidden tests, build/typecheck/lint/unit/integration tests,
   browser checks, visual/responsive review, accessibility and security checks.
3. Compare every candidate against a baseline; reject regressions even if a
   narrow score improves.
4. Have humans review quality and failure modes. Do not optimize only for
   automated pass rates.

### Phase D — scale the scratch model
1. Audit and license a large, high-quality, deduplicated training corpus.
2. Validate tokenizer coverage and language/code balance.
3. Run repeatable small-scale experiments before increasing parameter count.
4. Profile memory, throughput, optimizer state, activation memory and
   checkpointing on actual hardware.
5. Mature distributed training, fault recovery, data loading and checkpoint
   integrity before 6B-scale training.
6. Train from random initialization, then perform rights-cleared SFT and
   preference/reward work based on human-reviewed or independently verified
   outcomes—not teacher-generated shortcuts.

### Phase E — local deployment
1. Build a reliable local inference engine and serving interface.
2. Add tested quantization and memory/latency profiles.
3. Integrate the shared Kiln core into the standalone experience and, when
   mature, the Developer space of Aethor OS.
4. Treat mobile as a later optimization target after desktop/workstation
   performance and correctness are established.

## 6. Current status snapshot

- Product direction: scratch, local-first, performance-first, approximately
  6B long-term target.
- Active work: tool-use trajectory validation, assistant-action SFT data
  integration, non-executing action-plan evaluation, fail-closed runtime
  policy, typed read-only registry, host approval ledger, hash-chained audit
  journal, audited read-only dispatcher, deterministic plan orchestration and
  persistent task recovery and the Node/Python host bridge. The host protocol
  commit `1143d7f9e324a12bd22598ab65e33f01e96fa36a` passed Foundry tests,
  repository typechecks/unit tests, browser tests and Windows/macOS desktop
  packaging. The current execution-bridge batch is newer and must complete CI
  before it is called green.
- Development branch: `work/kiln-foundry-scratch`.
- Review: draft PR #7 — https://github.com/Nochills21/Kiln/pull/7.
- Main branch: not merged by this work.
- CI: check the latest GitHub Actions run before reporting a pass/failure;
  never infer success from a queued or in-progress run.

### Multi-step plan runtime

- Added `training/scratch/plan_runtime.py` with strict versioned plan models,
  finite-JSON and 256 KiB payload checks, a 12-step ceiling, unique step IDs,
  fixed read-only tool allowlist, dependency validation and stable topological
  ordering.
- Plans are bound to host-supplied workspace/session identity and the runtime's
  policy ID. Plan audit admission must succeed before any step runs.
- Every step is dispatched through `ToolRuntime.execute`; the orchestrator
  cannot bypass policy, schema checks, read-only handlers or per-call audit.
- Added stop-on-failure and explicit continue-on-error behavior, dependency
  blocking, cooperative host cancellation between calls, fail-closed behavior
  if cancellation callback errors, and structured per-step result traces.
- Added `training/tests/test_plan_runtime.py` for ordering, failure/recovery
  semantics, identity binding, cancellation, invalid graphs, limits and audit
  admission.
- This is not concurrent execution or a sandbox. Cancellation cannot interrupt
  a currently running filesystem operation. No writes, patches, shell commands,
  browser actions or generated code run.

### Persistent task store and resume runtime

- Added `training/scratch/task_store.py`: SQLite task ledger with strict
  validated-plan admission, canonical plan hashes, idempotency keys, task IDs,
  transactional claims, bounded worker leases, heartbeats and per-step states.
- Task state records ordered steps, attempts, bounded error codes, execution
  flags and result SHA-256 digests. Raw tool outputs/file contents are not
  persisted. The plan and its proposed arguments are stored as local state.
- Expired leases recover a task to queued and mark only in-flight steps as
  interrupted; completed checkpoints remain completed.
- Added `training/scratch/persistent_plan_runtime.py` to resume tasks through
  the audited read-only ToolRuntime. It verifies workspace/session/policy
  identity, skips completed steps, renews leases, checkpoints failures and
  cancellation, and prevents terminal tasks from being claimed again.
- Added `training/tests/test_task_store.py` and
  `training/tests/test_persistent_plan_runtime.py` covering idempotency,
  concurrent claims, lease ownership, recovery, result privacy, resume,
  cancellation, dependency failure and terminal-task replay prevention.
- Documentation: `TASK_STORE.md` and `PERSISTENT_PLAN_RUNTIME.md`.
- Crash semantics are explicitly at-least-once for a read that executed but
  whose checkpoint did not commit before process failure. The current
  allowlist is read-only, so no mutating action is replayed. This is not a
  distributed exactly-once guarantee or a sandbox.

### Browser CI port-race correction

- The telemetry integration test previously probed an ephemeral port, closed
  the probe socket, and then started the service on that now-unreserved port.
  Another process could acquire it in the gap, causing the test to hit the
  wrong server.
- The browser service now treats `KILN_BROWSER_PORT=0` as an OS-assigned
  ephemeral port; the test reads the actual bound address from the server
  instance. This removes the close-then-rebind race. The corrected browser
  suite still requires a fresh CI result on the latest head.

## 7. Reporting rules for future batches

For each batch, update this file and report:
- Exact files and behaviors implemented.
- Tests added and actual CI result (queued/running/passed/failed).
- What remains unimplemented.
- The next concrete batch.
- Whether any model training actually ran and which checkpoint/data it used.

Never describe planned behavior as shipped, test coverage as model capability,
a configuration preset as trained weights, or a fixture evaluator as a
security boundary.


### Node ↔ Foundry host execution bridge

- The Node client launches the Python host with an argument array and
  `shell: false`; host-owned absolute paths, workspace/session/policy IDs and
  readable roots are passed as startup configuration.
- The Python protocol supports `protocol.describe`, `plan.validate`,
  `task.create`, `task.get`, `task.events`, `task.run` and `task.cancel`.
- The host constructs a fixed policy, read-only registry, workspace reader,
  audit journal and ToolRuntime. Only `inspect_file` and `search_files`
  are executable; model requests cannot supply paths outside configured
  roots, tool handlers, permissions, commands or browser capabilities.
- Task creation checks workspace, session and policy identity. Task execution
  uses a host-generated worker ID, recovers expired leases and resumes through
  the audited persistent runtime. Cancellation is cooperative between tool
  calls; a running filesystem read cannot be interrupted.
- Protocol work is dispatched concurrently, with cancellation handled outside
  the task worker queue so a busy pool cannot starve stop requests. Request
  frames are capped at 256 KiB and response frames at 4 MiB.
- The protocol is not a sandbox and exposes no write, patch, shell, browser or
  generated-code executor. The POSIX workspace adapter intentionally fails
  closed on Windows until a handle-based Win32 no-reparse-point implementation
  and integration tests exist.
- No model training was performed by this host/runtime engineering work.

### Read-only execution through the Node host

- Extended the Python protocol with `task.run` and `task.cancel`. The host
  constructs `RuntimePolicy`, `ReadOnlyWorkspace`, `ToolRegistry`,
  `AuditJournal` and `ToolRuntime` from startup configuration rather than
  accepting policy or workspace permissions in model-supplied requests.
- The only executable tools remain `inspect_file` and `search_files`.
  Persistent plans are identity-bound to the configured workspace, session
  and policy. Task admission rejects mismatched workspace/session/policy IDs.
- Protocol dispatch now uses a bounded worker pool so a cancellation request
  can be handled while a task is running. Cancellation is cooperative between
  tool calls; it cannot interrupt an active filesystem read.
- Before a run, expired task leases are recovered. Completed steps remain
  checkpointed and only an interrupted read can be replayed.
- The Node adapter now requires absolute host paths, host-generated identity
  fields and explicit readable roots; it exposes `runTask` and `cancelTask`
  methods and allows bounded long-running request timeouts. It still launches
  Python with `shell: false`.
- The response frame ceiling is 4 MiB to accommodate bounded multi-step read
  results; request frames remain capped at 256 KiB.
- Made the audit journal importable on Windows: use Windows byte-range locking
  and a seek/read fallback where `os.pread` is unavailable. Added tests for
  the fallback and Windows lock adapter.
- Added host tests for real read-only task execution, host identity rejection,
  cooperative cancellation and Node API method mapping.
- No write, patch, shell, browser or generated-code execution was added.
  This bridge is not a sandbox; task outputs may include bounded file contents
  returned to the trusted desktop UI, while persisted task state stores hashes.


### Platform boundary — secure workspace adapter

The Python read-only workspace adapter intentionally requires POSIX
`O_NOFOLLOW` plus descriptor-relative directory/file opens. It fails closed
on Windows rather than using path-only checks that could race symlink or
reparse-point changes. The audit journal has Windows lock/read fallbacks, but
that does not make the full Python execution host Windows-compatible. Desktop
installer CI proves packaging only. A Win32 handle-based no-reparse-point
workspace adapter and Windows-specific integration tests are required before
enabling task execution on Windows.


### CI failure and corrective follow-up — 2026-12-15

The Foundry run for the previous head `d784893e740e92eec02d40262acda1d48ee6445f`
failed in four `test_host_protocol.py` cases. The Python host file had remained
on the earlier metadata-only implementation even though the Node client,
tests and documentation expected `task.run` and `task.cancel`. The repository
CI workflow passed on that head; Foundry reported 230 passing tests and four
failures. The protocol implementation has now been replaced with the configured
audited read-only host, identity-bound task admission, task execution,
cancellation, bounded concurrent dispatch and a cancellation-priority path.
The corrective commit must pass fresh Foundry, repository and browser CI
before this bridge is called verified. No training run has occurred.


### Real Node ↔ Python process integration

- Added `tests/foundry-host.integration.test.mjs`, which launches the real
  Python Foundry process through `FoundryHostClient` on supported POSIX hosts.
- The test covers protocol discovery, task creation, read-only file inspection,
  audited execution, durable task state, lifecycle event retrieval and
  cancellation requests after task completion.
- It asserts that returned file content is available to the trusted host
  response but is not copied into the audit journal.
- The integration test is gated by `KILN_FOUNDRY_E2E=1` and is run from the
  Foundry workflow after Python dependencies are installed. The ordinary Node
  test suite skips it, avoiding an undeclared Python dependency.
- This closes the previous testing gap where Node IPC tests used a simulated
  child process and Python protocol tests invoked the server in-process.
- This does not validate Windows workspace execution, mutating tools,
  cancellation of an in-flight filesystem read, or model capability.
- Commit `71dcf6a83875f2e1463529582f709b2d70b6512d` passed both Foundry and
  repository CI workflows. The real-process integration batch is newer;
  its own CI result must be checked before calling it verified.
- No model training was performed.
