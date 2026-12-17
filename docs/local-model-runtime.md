# Local model runtime

Kiln's Node coding agent can run with a model served on the same machine. It now has two local modes: `local` connects to an already-running loopback server, while `managed` starts and supervises a local llama.cpp server for the duration of an agent run. Both keep the existing perception, routing, context packing, planning, building, debugging, workspace tools and verification loop.

It is intended for offline and privacy-sensitive use: the adapter accepts only
loopback model-server URLs, sends requests to that local endpoint, omits bearer
authentication unless configured, and rejects HTTP redirects. Kiln does not
download model weights, call a hosted fallback, or silently switch to a cloud
provider in local mode. The model server itself may need to download weights
when you install or update a model; after that, inference happens on your
machine.

This first local runtime applies to the **Node coding agent**. The deployed
Cloudflare Worker chat is a separate retrieval-based runtime and is not
converted into an on-device language model by this change.

## 1. Kiln-managed local inference

The `managed` adapter removes the need to open a separate terminal and start the model server yourself. Install a compatible llama.cpp build that includes `llama-server`, and provide a local GGUF file. Put these settings in the repository `.env` file (do not commit model paths that reveal private locations):

~~~dotenv
KILN_LLAMA_SERVER_PATH=C:\\tools\\llama.cpp\\llama-server.exe
KILN_MANAGED_MODEL_PATH=D:\\models\\your-model.gguf
KILN_MANAGED_MODEL_ALIAS=kiln-local
KILN_MANAGED_PORT=18080
KILN_MANAGED_CONTEXT=4096
KILN_MANAGED_THREADS=4
KILN_MANAGED_GPU_LAYERS=0
KILN_MANAGED_PARALLEL=1
KILN_MANAGED_STARTUP_TIMEOUT_MS=120000
~~~

Then run:

~~~bash
npm run agent -- run . --adapter managed --brief "Fix the failing tests and explain the changes"
~~~

Before starting inference, run the local preflight:

~~~bash
npm run agent -- runtime doctor
~~~

The doctor checks the GGUF path, probes the configured executable's help output for the required llama-server options, and checks whether the loopback port is available. It reports the model file size and current free RAM for context, but does not claim that the model will fit. It does not start the server, load model weights or make network requests.

Kiln starts the executable without a shell, forces the bind address to `127.0.0.1`, creates a per-run API key, disables the server Web UI, waits for both `/health` and the configured model alias at `/v1/models`, and only then creates the existing local model adapters. The model server is stopped after the agent run, including when orchestration fails. If the server exits or never becomes ready, the run fails with its bounded startup diagnostics; there is no hosted fallback.

Supported managed settings:

| Variable | Default | Purpose |
|---|---:|---|
| `KILN_LLAMA_SERVER_PATH` | Required | Path to `llama-server` or its executable name on PATH |
| `KILN_MANAGED_MODEL_PATH` | Required | Existing local `.gguf` model file |
| `KILN_MANAGED_MODEL_ALIAS` | `kiln-local` | Model identifier advertised by the server |
| `KILN_MANAGED_PORT` | `18080` | Dedicated loopback port (1024–65535) |
| `KILN_MANAGED_CONTEXT` | `4096` | Context size |
| `KILN_MANAGED_THREADS` | Up to 8 CPU threads | CPU thread limit |
| `KILN_MANAGED_GPU_LAYERS` | `0` | Layers to offload to a supported GPU |
| `KILN_MANAGED_PARALLEL` | `1` | Maximum parallel server slots (1–8) |
| `KILN_MANAGED_STARTUP_TIMEOUT_MS` | `120000` | Model load/readiness deadline |

This is process management, not model packaging: the llama.cpp executable and GGUF weights must already exist on the machine. It does not yet download, verify or install model files, and it does not mean a trained Kiln first-party checkpoint is available. The same model adapter and agent verification loop are used after startup. For an already-running Ollama or llama.cpp server, continue using `--adapter local`.

## 2. Manual local-server mode

Use a local inference server that exposes:

`POST /v1/chat/completions`

Examples include Ollama's OpenAI-compatible API or llama.cpp's
`llama-server`. The server must be running before the agent makes its first
model request.

Ollama's default base URL is:

`http://127.0.0.1:11434/v1`

For llama.cpp, a typical local base URL is:

`http://127.0.0.1:8080/v1`

Bind the server to loopback (127.0.0.1 or ::1), not a public interface. Kiln
rejects configured model URLs that are not localhost/loopback addresses.

## 3. Configure Kiln

The simplest setup uses one model for both fast and strong work:

```bash
KILN_LOCAL_MODEL=<installed-model-id> npm run agent -- run . --adapter local --brief "Add a settings page"
```

To use separate model tiers:

```bash
KILN_LOCAL_MODEL_BASE_URL=http://127.0.0.1:11434/v1
KILN_LOCAL_FAST_MODEL=<smaller-installed-model>
KILN_LOCAL_STRONG_MODEL=<larger-installed-model>
npm run agent -- run . --adapter local --brief "Refactor the authentication flow"
```

The environment variables are:

| Variable | Required | Purpose |
|---|---|---|
| `KILN_LOCAL_MODEL` | One of this or FAST_MODEL | Model id installed in the server; used for both tiers by default |
| `KILN_LOCAL_FAST_MODEL` | One of this or MODEL | Model for routine builds and low-risk planning |
| `KILN_LOCAL_STRONG_MODEL` | No | Model for complex planning, stronger builds and escalated debugging; defaults to the fast model |
| `KILN_LOCAL_MODEL_BASE_URL` | No | Local OpenAI-compatible base URL; default `http://127.0.0.1:11434/v1` |
| `KILN_LOCAL_API_KEY` | No | Optional bearer token for a local server that requires authentication |

No DeepSeek or Nemotron keys are read in local mode. `--adapter live` remains
unchanged and continues to use the configured hosted providers.

## 4. Hardware-aware resource planning

Inspect the host and produce a conservative inference budget:

```bash
node agent/cli.mjs resources .
node agent/cli.mjs resources . --effort deep --complexity hard
```

The report includes total/free system RAM, process RSS, CPU logical cores,
platform and architecture. GPU VRAM remains unknown unless the operator sets
`KILN_GPU_VRAM_GB`; Kiln does not guess GPU capacity from generic Node APIs.

The planner adjusts context, output-token and concurrency recommendations
using available RAM, task complexity and requested effort. In local adapter
calls, the resulting context-character and output-token ceilings are applied
to planner, builder and debugger requests. Concurrency is reported as a
recommendation; the current orchestrator still owns its existing execution
bounds. These are estimates, not guaranteed allocations. Memory can change
after inspection, and a local model server may consume additional memory.

To compare installed candidates, provide explicit metadata in
`KILN_LOCAL_MODEL_CATALOG`:

```bash
KILN_LOCAL_MODEL_CATALOG='[
  {"id":"small-7b-q4","parametersB":7,"quantizationBits":4,"minRuntimeGb":1,"kvCacheGbPer1kTokens":0.08},
  {"id":"large-14b-q4","parametersB":14,"quantizationBits":4,"minRuntimeGb":1.5,"kvCacheGbPer1kTokens":0.12}
]' node agent/cli.mjs resources .
```

Kiln does not infer model size or quantization from display names. The
recommended candidate is the lowest estimated-memory option that fits the
conservative host-RAM budget. The actual model server must still confirm it
can load. This planner does not auto-download, load, quantize or switch models,
and it does not claim to measure inference quality or GPU utilization. Compare
actual installed models with the local-agent benchmark before changing defaults.

## 5. Routing and model sizing

Kiln continues to classify work into fast, standard and deep effort. The fast
and strong model names above are mapped onto the same tiers used by the existing
planner/builder/debugger router. A single-model setup is valid; a two-model
setup lets a smaller quantized model handle routine actions while reserving a
larger model for planning and difficult repairs.

Choose the model and quantization according to the machine's available RAM or
VRAM, context-length needs and measured speed. A larger model is not
automatically better if it swaps, runs out of memory or cannot fit the prompt.
Kiln does not bundle model weights or assume one GPU configuration.

The local adapter uses the same bounded context packer and strict Kiln action
format as the hosted adapters. The model still must return a valid blueprint or
action stream. Kiln applies the edits and runs its normal verification gates;
a fluent answer is not treated as proof that the project works.

## 6. Benchmark local models on real agent work

Use the included fixed benchmark suite to compare installed local models through
Kiln's actual **perceive → route → plan → build → verify → repair** orchestration
loop. The suite contains three small coding tasks (numeric validation, utility
implementation and collection semantics), each with its own regression tests.

Run one model:

```bash
KILN_LOCAL_MODEL=qwen2.5-coder:7b npm run benchmark:local-agent
```

Compare multiple installed models on identical fixtures:

```bash
npm run benchmark:local-agent -- --models qwen2.5-coder:7b,qwen2.5-coder:14b
```

Useful options:

```bash
npm run benchmark:local-agent -- --models model-a,model-b --repeat 3
npm run benchmark:local-agent -- --models model-a --keep-workspaces
npm run benchmark:local-agent -- --models model-a --out reports/local-agent.json
```

Every model/task/repeat combination gets a fresh temporary workspace. A task is
counted as successful only when Kiln's own run succeeds and its Node regression
tests pass. The JSON report records task success, attempts, changed files, model
calls by role, model-call latency, end-to-end latency, verification status, and
runtime details. The default report is written to
`.kiln/benchmarks/local-agent-latest.json`; it is local benchmark output, not
training data.

The runner refuses non-loopback inference URLs and has no hosted fallback. It
does not automatically download models or change their settings. Use the same
machine, server settings, context length and quantization when comparing
results. One pass over three tasks is a smoke benchmark, not a statistically
strong ranking; use repeated runs and a larger held-out task suite before
changing the default model router.

## 7. Bounded reasoning contract

The coding agent now builds a deterministic reasoning frame for each planning
cycle and passes it to the planner, builder and debugger through the context
packer. It contains the requested goal, the router's task/risk/complexity
classification, a bounded list of focused workspace paths, observed diagnostics,
the current repair directive and an ordered work checklist:

1. Understand the requested outcome and acceptance conditions.
2. Inspect supplied workspace evidence instead of guessing at files or APIs.
3. Plan the smallest coherent set of changes.
4. Implement while preserving unrelated behavior and public interfaces.
5. Verify with executable checks; never treat fluent model output as proof.
6. Recover from observed failures with targeted, bounded repair.

This is a control checklist, not chain-of-thought extraction. Kiln does not ask
the model to reveal private reasoning. The frame is deterministic, capped at
3,200 rendered characters, and explicitly forbids invented paths, unverified
success claims and unbounded retries. It does not execute tools; the existing
orchestrator and host-side verification remain authoritative.

The first implementation improves consistency and grounding, but it is not
proof of better model quality. Its impact must be measured on held-out tasks
and compared against the same model without the frame.

## 8. Verified persistent learning

The Node coding agent maintains a local lesson ledger at
`.kiln/brain/lessons.jsonl`. Lessons are admitted only after the orchestrator
observes a successful verification result, zero acceptance diagnostics and a
passing UI gate (or a UI-QA unavailable result accepted by the existing policy).
A model response cannot self-attest as verified.

Each lesson stores its diagnostic signature, bounded root-cause/fix summary,
affected files, run identifier and verification provenance. A later verified
lesson for the same signature supersedes the older lesson without deleting its
history. Retrieval uses weighted diagnostic-token matching, diagnostic-code
conflict checks, conservative age decay and observed reuse feedback; weak
matches are not offered to the model.

Reuse feedback is stored separately in
`.kiln/brain/lesson-feedback.jsonl`. A passing run after a lesson was offered
is not treated as proof that the lesson caused success; this avoids confusing
correlation with causation. Hosts can call the store's
`feedback(id, { outcome, reason })` method with `helpful`, `harmful` or
`neutral` after observing a later outcome. Smoothed feedback modestly adjusts
ranking, while a single vote cannot dominate retrieval. Feedback never changes
verification provenance or turns an unverified lesson into a trusted one.

The ledger is local workspace state, not model training data. It is bounded by
file-size and retention limits. Recalled lessons are reference material only:
the current workspace must be inspected and every new change independently
verified. Kiln does not automatically modify model weights from one successful
run.

This is incremental, evidence-based adaptation—not autonomous self-training.
The next evaluation should compare repeated held-out tasks with learning enabled
and disabled, tracking success rate, regressions, false lesson matches and
latency.

## 9. Evaluate and calibrate lesson retrieval

Kiln includes a deterministic retrieval-quality suite at
`eval/lesson-retrieval.json`. It uses synthetic lesson signatures and labelled
queries; it does not contain user project data. Run it with:

```bash
npm run eval:lessons
```

The evaluator reports precision, recall, F1, mean reciprocal rank and false
positive cases across several score thresholds. Its JSON report is written to
`.kiln/benchmarks/lesson-retrieval-latest.json`. A suggested threshold is
reported for analysis only; it is not automatically applied to production.

Lesson ranking now combines:
- weighted token overlap, with greater importance for diagnostic codes;
- a penalty when the query and lesson contain conflicting diagnostic codes;
- conservative age decay;
- smoothed helpful/harmful feedback, so one vote cannot dominate retrieval.

The store also accepts an explicit bounded `minimumScore` in
`recall({ diagnostics, minimumScore })`. The default remains conservative.
Threshold changes must be evaluated on a separate held-out set before changing
the default. Synthetic fixtures are a regression guard, not evidence that
real-world agent success has improved.

Compare local models and end-to-end task outcomes separately with
`npm run benchmark:local-agent`; retrieval metrics alone do not establish
coding-agent quality.

## 10. Measured model selection

After running the local-agent benchmark with enough repetitions, rank models using measured end-to-end task outcomes:

```bash
node agent/cli.mjs select-models .kiln/benchmarks/local-agent-latest.json
node agent/cli.mjs resources . --effort deep > .kiln/resources.json
node agent/cli.mjs select-models .kiln/benchmarks/local-agent-latest.json --resources .kiln/resources.json --min-tasks 5
```

The selector validates the benchmark report and requires a minimum sample count (three runs per model by default). It ranks eligible candidates by the 95% Wilson lower confidence bound of observed task success, then p90 latency. It can exclude candidates that miss a supplied latency threshold or are marked as not fitting the supplied host-memory estimate. It abstains when no candidate meets the evidence thresholds.

The report is advisory. It does not change the configured fast/strong model, download or load a model, or promote a candidate based on its name or size. Use the same held-out task suite and machine settings for comparisons; inspect per-task failures before changing defaults. A confidence bound cannot fix a biased or unrepresentative benchmark suite.

## 11. Privacy and network boundary

- The base URL must use HTTP(S) with `127.0.0.1`, `::1` or `localhost`.
- URL credentials, query strings and fragments are rejected.
- Redirects are disabled for local inference requests.
- Manual `--adapter local` sends no Authorization header unless `KILN_LOCAL_API_KEY` is explicitly set. Managed mode creates a random per-run key and passes it only to its loopback server/client pair.
- A network error does not trigger a cloud-provider fallback.
- Keep the model server bound to loopback. Other services on the same machine
  may still be able to contact it; Kiln's loopback check is not an OS firewall.

## 12. What this does—and does not—mean

A small local model will not have the raw breadth, pretraining scale or
multimodal ability of a frontier hosted model simply because Kiln adds an agent
loop. This runtime is the foundation for closing the practical capability gap:
retrieval supplies relevant project knowledge, routing chooses the right model
tier, tools perform deterministic work, and verification catches failures.

The next intelligence milestones should be measured, not guessed:

1. Benchmark local models and quantizations on Kiln's planning, code-edit,
   repair and tool-use tasks using fixed held-out projects.
2. Add structured tool selection and bounded multi-step reasoning while
   preserving the capability broker's default-deny security model.
3. Improve local memory from successful runs and user corrections, with
   provenance and regression checks before lessons are reused. (The first
   verified lesson and reuse-feedback loop is now implemented.)
4. Distill recurring Kiln workflows into smaller specialist models or
   lightweight adapters only when evaluation shows a gain.
5. Keep a stable quality gate: task success, regression rate, latency, peak RAM
   or VRAM, and honest abstention must all be tracked.

The goal is not to pretend a small model is a data-center model. It is to make
Kiln's complete local system unusually capable per byte, watt and second.

## 13. Evidence-gated adaptive escalation

During a run, Kiln classifies observed verification failures before spending a stronger reasoning tier. Repeated or stuck failures can justify a strategy change, but a tier escalation is allowed only when:

- The failure has actionable compiler, runtime, test, acceptance, or UI evidence (or an unknown failure repeats).
- A stronger tier exists and the per-run escalation cap has not been reached (one by default).
- At least one attempt, one re-plan and two model calls remain.
- The failure is not a provider/network/authentication outage.

If escalation is not justified, Kiln may still re-plan within the existing tier and retry bounds. The existing circuit breaker remains authoritative. A justified tier increase unlocks only that tier's pre-defined model-call ceiling; it does not add attempts or re-plans. Every decision is recorded as an `adaptive-escalation` trace event.

The policy is intentionally conservative. It does not claim that a higher tier is always better, and it does not automatically change the configured model ID. Use benchmark evidence from the model-selection report to decide which local models should occupy the fast and strong adapter slots.

## 14. Run outcome evaluation

Kiln records one `run-outcome` event when an orchestrated run concludes. It captures the explicit run result, attempt/re-plan counts, final verifier state, acceptance gate and UI gate status. The event is derived from the orchestrator's verification state; synthesis prose is not used as evidence.

Evaluate persisted traces:

```bash
node scripts/eval-run-outcomes.mjs
node scripts/eval-run-outcomes.mjs .kiln/brain/runs
```

The report separates run success from final verification success, counts runs that recovered from an earlier failed verification, flags a pass-then-fail sequence as a regression, and reports mean attempts/re-plans. Traces without an explicit `run-outcome` event are excluded. The evaluator is descriptive: it does not infer causation, change model routing, modify verified lessons, or train weights. Compare equivalent task sets and retain a separate holdout before treating a change as an improvement.
