# Local model runtime

Kiln's Node coding agent can run with a model served on the same machine. This
mode keeps the existing perception, routing, context packing, planning,
building, debugging, workspace tools and verification loop. Only the inference
transport changes.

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

## 1. Start a local OpenAI-compatible server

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

## 2. Configure Kiln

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

### Native KACF mode (experimental, no model server)

Kiln can load a first-party KACF checkpoint directly into a resident Python
process. It does not require Ollama, llama.cpp server mode, an OpenAI-compatible
endpoint, a listening port, or a hosted fallback. The Node agent and Python
runtime communicate over the child process's private stdin/stdout pipes.

Install the optional CPU-capable KACF dependencies from the Kiln repository:

```bash
python -m pip install -r training/requirements-kacf.txt
```

Train a local experimental checkpoint from a JSONL file containing one
`{"text":"..."}` record per line:

```bash
python -m training.train.train_kacf \
  --data training/data/kiln-training.jsonl \
  --output training/outputs/kacf-local.pt \
  --steps 1000 --sequence-length 512 --device cpu
```

You can first train a Kiln byte-pair tokenizer from the same local corpus and
pass it to the trainer:

```bash
python -m training.train.train_kacf_tokenizer \
  --data training/data/kiln-training.jsonl \
  --output training/outputs/kiln-tokenizer.json --vocab-size 2048
python -m training.train.train_kacf \
  --data training/data/kiln-training.jsonl \
  --tokenizer training/outputs/kiln-tokenizer.json \
  --output training/outputs/kacf-local.pt
```

Run the normal Kiln coding-agent loop against that checkpoint:

```bash
KILN_KACF_CHECKPOINT=training/outputs/kacf-local.pt \
KILN_KACF_DEVICE=cpu KILN_KACF_THREADS=2 \
npm run agent -- run . --adapter kacf \
  --brief "Add a settings page with account preferences"
```

Environment variables:

| Variable | Purpose |
|---|---|
| `KILN_KACF_CHECKPOINT` | Required path to a local `kiln-kacf-state-dict-v1` checkpoint. Relative paths resolve from the target workspace. |
| `KILN_PYTHON` | Optional Python executable override; defaults to `python` on Windows and `python3` elsewhere. |
| `KILN_KACF_DEVICE` | `auto`, `cpu` or `cuda`; default `auto`. |
| `KILN_KACF_THREADS` | CPU thread cap from 1 to 256; defaults to at most four threads. |

The runtime loads model weights and the embedded tokenizer once per agent run,
then handles planner, builder and debugger requests in the same process. The
process is closed when the CLI run ends. It validates checkpoint format and
vocabulary compatibility, bounds prompt/output tokens to the checkpoint's
context window, and reports startup/generation failures instead of switching
providers.

**Important prototype limits:** use longer sequence lengths and a locally trained BPE tokenizer for serious experiments; the 128-token default trainer setting is only a smoke-test scale. The existing KACF trainer initializes weights
from scratch and is a smoke/research trainer, not a recipe that produces a
capable assistant after a small number of steps. The native runtime now uses a per-layer key/value (KV) cache: it prefills
the prompt once, then processes only the newest token on each generation step.
This avoids rerunning the transformer over all earlier tokens at every step.
The runtime allocates fixed-capacity K/V buffers once per request, sized to
the prompt plus the tokens that may be fed back during decoding. Each step
writes into the next slot in place; cache storage does not grow or change its
tensor addresses during generation. The cache is still held in process memory
and is not paged or quantized. Inference remains full-depth PyTorch with no
native CPU kernels, physical expert paging, or adaptive halting at generation
time. Cache capacity is request-bounded, but no measured speedup or overall
low-memory improvement is claimed. A valid checkpoint may still produce
poor or unusable agent actions until it has been trained and evaluated. Kiln's
existing parser, workspace guardrails, verifier and repair loop remain active,
but they cannot turn low-quality generations into a capable model.

## 3. Hardware-aware resource planning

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

## 4. Routing and model sizing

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

## 5. Benchmark local models on real agent work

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

## 6. Bounded reasoning contract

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

## 7. Verified persistent learning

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

## 8. Evaluate and calibrate lesson retrieval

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

## 9. Measured model selection

After running the local-agent benchmark with enough repetitions, rank models using measured end-to-end task outcomes:

```bash
node agent/cli.mjs select-models .kiln/benchmarks/local-agent-latest.json
node agent/cli.mjs resources . --effort deep > .kiln/resources.json\nnode agent/cli.mjs select-models .kiln/benchmarks/local-agent-latest.json --resources .kiln/resources.json --min-tasks 5
```

The selector validates the benchmark report and requires a minimum sample count (three runs per model by default). It ranks eligible candidates by the 95% Wilson lower confidence bound of observed task success, then p90 latency. It can exclude candidates that miss a supplied latency threshold or are marked as not fitting the supplied host-memory estimate. It abstains when no candidate meets the evidence thresholds.

The report is advisory. It does not change the configured fast/strong model, download or load a model, or promote a candidate based on its name or size. Use the same held-out task suite and machine settings for comparisons; inspect per-task failures before changing defaults. A confidence bound cannot fix a biased or unrepresentative benchmark suite.

## 10. Privacy and network boundary

- The base URL must use HTTP(S) with `127.0.0.1`, `::1` or `localhost`.
- URL credentials, query strings and fragments are rejected.
- Redirects are disabled for local inference requests.
- No Authorization header is sent unless `KILN_LOCAL_API_KEY` is explicitly set.
- A network error does not trigger a cloud-provider fallback.
- Keep the model server bound to loopback. Other services on the same machine
  may still be able to contact it; Kiln's loopback check is not an OS firewall.

## 11. What this does—and does not—mean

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

## 12. Evidence-gated adaptive escalation

During a run, Kiln classifies observed verification failures before spending a stronger reasoning tier. Repeated or stuck failures can justify a strategy change, but a tier escalation is allowed only when:

- The failure has actionable compiler, runtime, test, acceptance, or UI evidence (or an unknown failure repeats).
- A stronger tier exists and the per-run escalation cap has not been reached (one by default).
- At least one attempt, one re-plan and two model calls remain.
- The failure is not a provider/network/authentication outage.

If escalation is not justified, Kiln may still re-plan within the existing tier and retry bounds. The existing circuit breaker remains authoritative. A justified tier increase unlocks only that tier's pre-defined model-call ceiling; it does not add attempts or re-plans. Every decision is recorded as an `adaptive-escalation` trace event.

The policy is intentionally conservative. It does not claim that a higher tier is always better, and it does not automatically change the configured model ID. Use benchmark evidence from the model-selection report to decide which local models should occupy the fast and strong adapter slots.

## 13. Run outcome evaluation

Kiln records one `run-outcome` event when an orchestrated run concludes. It captures the explicit run result, attempt/re-plan counts, final verifier state, acceptance gate and UI gate status. The event is derived from the orchestrator's verification state; synthesis prose is not used as evidence.

Evaluate persisted traces:

```bash
node scripts/eval-run-outcomes.mjs
node scripts/eval-run-outcomes.mjs .kiln/brain/runs
```

The report separates run success from final verification success, counts runs that recovered from an earlier failed verification, flags a pass-then-fail sequence as a regression, and reports mean attempts/re-plans. Traces without an explicit `run-outcome` event are excluded. The evaluator is descriptive: it does not infer causation, change model routing, modify verified lessons, or train weights. Compare equivalent task sets and retain a separate holdout before treating a change as an improvement.


## CPU dynamic INT8 weight-only inference (experimental)

The native runtime can opt into PyTorch dynamic INT8 quantization for eligible
Linear layers while retaining floating-point embeddings and the tied
embedding/LM head. This avoids duplicating the large tied output matrix.
Dynamic quantization is CPU-only in this runtime; CUDA requests are rejected
rather than silently falling back. The normal agent adapter exposes the same
setting through `KILN_KACF_QUANTIZATION=int8-dynamic`.

```bash
python -m training.kacf.runtime \
  --checkpoint training/outputs/kacf-local.pt \
  --device cpu --threads 2 --quantization int8-dynamic
```

The default remains `--quantization none`. Dynamic INT8 changes numerical
outputs and may change task quality. It is not INT4, does not quantize the
embedding table, and is not a claim of a measured end-to-end RAM or latency
improvement. Benchmark the same checkpoint, prompts, hardware and thread
settings in both modes before choosing it for a deployment.


## Comparing FP32 and dynamic INT8 on the same checkpoint

Use a held-out JSONL dataset with one object containing a `text` field per
line. The benchmark loads the same local checkpoint in FP32 and dynamic INT8
CPU modes, reports next-token NLL/accuracy on identical text, measures greedy
generation latency and throughput, reports per-request KV-cache memory, and
reports the change in model tensor-storage bytes.

```bash
python -m training.benchmarks.benchmark_kacf_quantization \
  --checkpoint training/outputs/kacf-local.pt \
  --dataset training/data/heldout.jsonl \
  --threads 2 --max-samples 128 --generation-tokens 16 \
  --warmup 1 --iterations 5 --output artifacts/int8-comparison.json
```

Keep the dataset fixed and held out from training. Token-level NLL and accuracy
are language-model diagnostics, not evidence of coding-agent task quality.
Run multiple times on the target hardware before drawing latency conclusions;
the benchmark reports measurements without asserting that INT8 is faster.


## Reference group-wise INT4 weight storage (experimental)

The native runtime now has an opt-in \`int4-groupwise\` CPU mode. Eligible
Linear weights (excluding the tied embedding/output head) are quantized in
groups along each output row. Each signed 4-bit value is packed with its
neighbor into one byte, with one FP32 scale per group. The group size is
currently 64 input features (or the largest even size for smaller layers).

\`\`\`bash
KILN_KACF_CHECKPOINT=training/outputs/kacf-local.pt \
KILN_KACF_DEVICE=cpu KILN_KACF_THREADS=2 \
KILN_KACF_QUANTIZATION=int4-groupwise \
npm run agent -- run . --adapter kacf \
  --brief "Implement the requested change"
\`\`\`

This implementation is a **group-tiled PyTorch reference path**, not an
optimized native INT4 inference engine. Forward execution unpacks and dequantizes a bounded tile of input-feature
groups, multiplies that tile, and accumulates the output; it does not
reconstruct the full FP32 weight matrix. The default tile contains four
64-feature groups (256 input features) and can be tuned with
`--int4-tile-groups` (1–256) or the corresponding `int4_tile_groups` runtime
argument. Larger tiles reduce Python/PyTorch matmul launches at the cost of
larger temporary buffers. This remains a portable PyTorch reference path, not
a fused native INT4 GEMM/SIMD kernel, and may still be slower than FP32 or INT8. No latency,
whole-process RAM, or coding-task-quality improvement is claimed.
CUDA is rejected rather than silently falling back. The benchmark now compares
FP32, dynamic INT8 and reference INT4 on the exact same checkpoint and held-out
text, reporting model tensor bytes, token NLL/accuracy and generation latency.


### Bounded INT4 execution tile tuning

The reference INT4 path now processes several quantization groups per matrix
operation rather than launching one small operation for every group. The
temporary dequantized weight tile is bounded by:

`out_features × min(tile_groups × group_size, remaining_features)`

It never creates the complete FP32 weight matrix during forward execution.
The default is four groups per tile; benchmark alternate values on the target
CPU rather than assuming a larger tile is faster:

```bash
python -m training.benchmarks.benchmark_kacf_quantization \
  --checkpoint training/outputs/kacf-local.pt \
  --dataset training/data/heldout.jsonl \
  --threads 2 --int4-tile-groups 4 --iterations 10
```

The runtime identity and benchmark report record both the selected tile-group
count and the largest temporary FP32 weight-tile estimate (not total process
RSS). The report records these alongside same-checkpoint FP32/INT8/INT4 quality
and latency measurements. The new regression suite
checks numerical equivalence for odd and non-aligned feature widths, proves
that forward does not call the full-matrix dequantizer, measures the maximum
temporary tile width, and checks runtime configuration validation. These are
correctness and bounded-temporary guarantees—not evidence of a speedup.

### Optional native CPU INT4 backend

The portable PyTorch implementation remains the default. Linux/macOS users
with a working C++20 compiler and Ninja can opt into Kiln's first-party native
CPU kernel. It unpacks signed INT4 nibbles directly from packed storage and
accumulates into FP32 outputs; it does not construct a dense FP32 weight
matrix or allocate dequantized group tiles. The extension is compiled locally
on first use and cached by PyTorch outside the repository.

Install the build helper and select the native backend:

```bash
python -m pip install ninja
KILN_KACF_CHECKPOINT=training/outputs/kacf-local.pt \
KILN_KACF_DEVICE=cpu \
KILN_KACF_QUANTIZATION=int4-groupwise \
KILN_KACF_INT4_BACKEND=native \
npm run agent -- run . --adapter kacf
```

For direct runtime use, pass `--quantization int4-groupwise --int4-backend native`.
The same-checkpoint benchmark accepts `--int4-backend native` to compare
native INT4 with the portable PyTorch INT4, FP32 and INT8 paths. Native mode
reports zero dequantized weight-tile bytes because weights are unpacked and
consumed directly by the kernel; this is not a whole-process memory measure.

This native C++ kernel performs runtime CPU-feature detection. On x86 systems,
dispatch prefers AVX-512F (with AVX2 also available) for groups with at least sixteen remaining features,
then AVX2 for groups with at least eight, then scalar for shorter groups and
vector tails. CPUs without these features use scalar execution. The translation
unit is compiled for the baseline target; AVX-512F and AVX2 functions are
isolated behind compiler target attributes, so loading the extension does not
require either instruction set. Runtime identity and benchmark reports expose
the CPU's highest available kernel (`avx512f`, `avx2`, `neon` or `scalar`). The AArch64 build also includes a NEON vector path; this is not yet an
architecture-specific packed integer dot-product kernel,
and no latency advantage is claimed until measured on representative hardware.
Compilation failures are surfaced; Kiln does not silently fall back when
native mode was explicitly requested. The default PyTorch backend remains
available on systems without a compiler or Ninja.
### Native CPU kernel dispatch details

The AVX-512 path unpacks sixteen signed INT4 values from eight packed bytes
and the AVX2 path unpacks eight values from four packed bytes entirely in SIMD
registers. Both vectorize conversion, scaling and floating-point dot-product
accumulation. Groups shorter than the selected vector width and vector tails
use scalar operations. CPU capability detection is performed at runtime; the extension is compiled without global AVX-512F or AVX2 compiler flags and
isolates each instruction set in a target-attributed function; AVX-512F is only
used when the CPU also advertises AVX2 because its unpack stage uses 256-bit
integer conversion instructions. This avoids
requiring either feature on the machine that imports the extension. The selected path is exposed as `int4_kernel` in
the runtime identity and benchmark output. Numerical tests cover group sizes
from 2 through 64, including vector tails.
### Native INT4 kernel microbenchmark

To isolate one quantized Linear layer and compare the native kernel against
the portable PyTorch tiled reference using the exact same packed weights, run:

```bash
python -m training.benchmarks.benchmark_kacf_native_int4 \
  --checkpoint training/outputs/kacf-local.pt \
  --threads 1 --warmup 5 --iterations 30 --batch-sizes 1 8 32
```

The report includes the selected AVX-512F/AVX2/scalar kernel, hardware and PyTorch
metadata, per-batch median/p90 latency, vectors per second, native/reference
latency ratio, and output numerical error. Native and reference measurements
are interleaved with alternating order to reduce systematic timing bias. This is a kernel microbenchmark;
it must be paired with the full-model quantization benchmark and real agent
tasks before making end-to-end performance claims.

### Native INT4 CPU thread-scaling study

The single-layer kernel benchmark can be extended into a repeatable CPU thread-scaling study. It reloads the same checkpoint for each thread count, rotates the order of thread-count measurements between repeats, and retains the paired alternating native/PyTorch timing protocol inside each run:

```bash
python -m training.benchmarks.benchmark_kacf_native_int4_scaling \
  --checkpoint training/outputs/kacf-local.pt \
  --thread-counts 1 2 4 8 --repeats 5 \
  --warmup 5 --iterations 30 --batch-sizes 1 8 32 \
  --output artifacts/int4-thread-scaling.json
```

The report includes repeat-level latencies, median native latency, speedup and parallel efficiency relative to one thread (when a one-thread baseline is included), and native/reference ratios. These are measurements for one INT4 Linear layer, not whole-model or agent throughput. Run on the target machine with otherwise idle CPU resources; thread scaling can plateau or regress due to memory bandwidth, scheduling overhead, and batch shape. Do not select defaults from a single run or extrapolate these results to coding-task quality.


### Native INT4 benchmark process-memory and CPU-affinity metadata

The native INT4 Linear microbenchmark also records the Python process peak RSS
when the operating system exposes it, plus the number of CPUs available through
process affinity. Peak RSS is a whole-process high-water mark: it includes the
interpreter, PyTorch, the compiled extension, model and benchmark allocations.
It is **not** model-only RAM and should not be compared directly with the
packed-weight tensor byte count. Windows may report RSS as unavailable because
the standard-library resource API is not present. CPU affinity is reported
separately from machine logical CPU count so container or scheduler limits are
visible in benchmark reports.


### AArch64 NEON native INT4 dispatch

On AArch64, where Advanced SIMD (NEON) is part of the baseline architecture,
the native extension uses an eight-feature NEON path for each eligible INT4
group. It unpacks low/high nibbles, interleaves them into feature order,
sign-extends signed INT4 values, converts to FP32 and accumulates vector
products. Groups shorter than eight features and tails use the scalar path.
The x86 AVX-512F/AVX2 paths remain isolated behind x86 compiler target
attributes; ARM builds do not include x86 intrinsics or require
`-march=native`. Runtime identity reports `neon` on AArch64, while other
unsupported architectures retain scalar execution. Cross-architecture
correctness must be verified on actual ARM hardware or an ARM CI runner before
claiming ARM support as validated until the dedicated AArch64 CI job passes.


### Reduced-precision KV cache storage

The native KACF runtime can store its preallocated per-layer key/value cache
in FP32 (default), FP16 or BF16 while keeping model weights and compute in
the checkpoint's normal dtype. Set `KILN_KACF_KV_CACHE_PRECISION=fp16` or
`KILN_KACF_KV_CACHE_PRECISION=bf16` for the Node adapter, or pass
`--kv-cache-precision fp16` / `--kv-cache-precision bf16` to the Python
runtime. This reduces cache tensor storage from four bytes to two bytes per
value (50% for the cache tensors themselves). During attention, cached K/V are
converted back to the query dtype for the current PyTorch attention operation;
this is a storage optimization, not a low-precision attention kernel. FP16/BF16
rounding can change logits slightly, so validate quality on representative
held-out prompts before enabling it by default. The default remains FP32.
Usage reports include `kv_cache_precision` and actual allocated
`kv_cache_bytes`. These bytes cover only the K/V tensor buffers, not total
process RSS, temporary cast buffers, activations, weights or allocator overhead.


### Per-token scaled INT8 KV cache

The runtime also supports opt-in `int8` K/V storage through
`--kv-cache-precision int8` or
`KILN_KACF_KV_CACHE_PRECISION=int8`. Each token and attention head gets
separate symmetric K and V scales (FP32), avoiding a single global scale that
could clip later tokens. Quantized K/V are dequantized to the model query dtype
for the current PyTorch attention operation. This is not an INT8 attention
kernel. The scale buffers are included in `kv_cache_bytes`; because scales
consume memory, total cache reduction is less than 4x. On a head dimension of
8, INT8 payload plus FP32 per-token K/V scales uses 37.5% of FP32 K/V storage
before allocator overhead. Actual ratios depend on head dimension. Quantization
is lossy: validate logits and held-out task quality before use. FP32 remains
the default.


## Managed local llama.cpp process

The `managed` adapter starts and supervises a local llama.cpp server for one agent run. Install a compatible llama.cpp build that includes `llama-server`, and provide an existing local GGUF file. Put these settings in the repository `.env` file (do not commit model paths that reveal private locations):

```dotenv
KILN_LLAMA_SERVER_PATH=C:\\tools\\llama.cpp\\llama-server.exe
KILN_MANAGED_MODEL_PATH=D:\\models\\your-model.gguf
KILN_MANAGED_MODEL_ALIAS=kiln-local
KILN_MANAGED_PORT=18080
KILN_MANAGED_CONTEXT=4096
KILN_MANAGED_THREADS=4
KILN_MANAGED_GPU_LAYERS=0
KILN_MANAGED_PARALLEL=1
KILN_MANAGED_STARTUP_TIMEOUT_MS=120000
```

Run the preflight and then one managed agent run:

```bash
npm run agent -- runtime doctor
npm run agent -- run . --adapter managed --brief "Fix the failing tests and explain the changes"
```

The doctor checks the GGUF path, probes the configured executable for required server options, and checks the loopback port. It does not start inference, load model weights, or make network requests.

Kiln starts the executable without a shell, forces the bind address to `127.0.0.1`, creates a per-run API key, disables the server Web UI, waits for both `/health` and the configured model alias at `/v1/models`, and only then creates the existing local model adapters. The process is stopped after the agent run, including when orchestration fails. If the server exits or never becomes ready, the run fails with bounded startup diagnostics; there is no hosted fallback.

This is process management, not model packaging: llama.cpp and the GGUF must already exist on the machine. It does not download, verify, or install model files, and it does not mean a trained Kiln first-party checkpoint is available. Use `--adapter local` for an already-running local server.
