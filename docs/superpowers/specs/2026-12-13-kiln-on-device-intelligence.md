# Kiln On-Device Intelligence — Architecture and Delivery Plan

**Status:** implementation plan; first runtime-foundation changes are in this branch  
**Date:** 2026-12-13  
**Scope:** Kiln's standalone product and future Aether OS integration  
**Primary constraint:** local inference by default; no centralized inference fleet or required paid inference API.

## 1. Product objective

Turn Kiln from a strong retrieval-and-tools workspace into a genuinely useful general-purpose assistant that can handle natural conversation, explanation, writing, coding, multi-step reasoning, grounded document Q&A, and local actions while running on the user's own hardware.

The target is not to claim that a small model on every device will equal the largest hosted ChatGPT or DeepSeek models. That is not a credible engineering promise: model capacity, memory bandwidth, available RAM, and sustained compute impose real limits. The product target is **frontier-like usefulness on common workflows, with quality selected against the device's actual resource budget**, and transparent degradation when the local hardware cannot support a larger model.

Kiln should maximize quality per joule, per byte of resident memory, and per second of latency. It must remain useful when offline and must not need a central inference server.

## 2. Current repository baseline (observed)

- The primary Kiln-1 engine in `worker/engine-core.js` is a lexical + semantic retrieval model with reranking, evidence selection, reasoning rules, and deterministic grounded composition. It is not an autoregressive language model.
- The public chat route is local-first and intentionally does not call an external teacher during ordinary chat.
- The repository already has `llama.cpp` sidecar plumbing through `scripts/fallback-sidecar.mjs` and a private `/api/fallback/answer` route.
- The Qwen3-0.6B and Qwen2.5-0.5B grounded-30 probe showed useful extraction speed, but persistent failures on arithmetic, code completeness, conflicting evidence, and ambiguous references.
- More importantly, the paired 240-case hybrid gate failed: it did not improve in-domain accuracy, the fallback had no safe measured coverage, and the one scored generated answer was unsafe. The fallback must remain disabled / non-promoted until a new independent evaluation demonstrates a real gain.
- Existing corpus, weights, vector index, memory and frozen evaluations are valuable assets. Do not replace or silently retrain them as part of introducing generation.
- The desktop Electron app currently wraps the hosted web origin; it is not yet a standalone offline inference application. The Android project is a shell, not a complete on-device model runtime.
- The repository has careful provenance and clean-room controls for training data. Preserve them; no teacher output should silently become owned Kiln data.

## 3. Target architecture

### A. Intelligence orchestrator

One deterministic orchestrator receives each request and builds a compact task plan:

1. Normalize the request and resolve relevant conversation state.
2. Classify intent and complexity: direct factual recall, general conversation, writing, coding, calculation, document question, research, or action.
3. Ask Kiln-1 for relevant memories/evidence where useful.
4. Decide whether a local model is needed, which local model is eligible, and whether a tool is safer/more accurate.
5. Execute with bounded context, token, time, memory and retry budgets.
6. Verify claims, code, calculations, citations and tool results where applicable.
7. Stream the answer and report uncertainty / unavailable capabilities honestly.

Do not run a cascade of several models for every message. Routing should be cheap and deterministic first; optional model-based routing is only justified if it measurably improves quality enough to pay for its cost.

### B. Kiln-1 retrieval and memory

Keep Kiln-1 as the fast knowledge and evidence subsystem. It is useful for:
- learned project facts and structured knowledge;
- personal memory explicitly controlled by the user;
- exact and semantic retrieval;
- provenance and evidence selection;
- local document chunks and search indexes.

Retrieval is not the language model. A retrieved snippet should be supplied as untrusted evidence with source identity, not treated as an instruction. Conflicting or ambiguous evidence must be represented explicitly rather than flattened into a confident answer.

### C. Local generative model runtime

Introduce a backend-neutral interface such as:

```ts
interface LocalModelRuntime {
  inspect(): Promise<RuntimeCapabilities>;
  listModels(): Promise<InstalledModel[]>;
  load(modelId: string, budget: RuntimeBudget): Promise<void>;
  generate(request: GenerationRequest): AsyncIterable<GenerationEvent>;
  unload(): Promise<void>;
  dispose(): Promise<void>;
}
```

The concrete API can follow the repository's JavaScript conventions, but model-specific code must not leak into the orchestrator.

Initial backend strategy:
- **Desktop (Windows/Linux/macOS):** llama.cpp / GGUF as the portable first backend. Its server has an OpenAI-compatible interface and the project documents CPU, Metal, CUDA, Vulkan, SYCL and other backends. Bind only to loopback; never expose a local model server to the network by default.
- **Apple Silicon:** begin with llama.cpp Metal for common packaging. Benchmark MLX/MLX-LM as an optional native backend rather than assuming it wins on every model or Mac.
- **Browser/PWA:** Transformers.js with WebGPU when supported for compact models; WASM/CPU as a slower compatibility path, or fall back to the native desktop backend when available. Run inference in a dedicated worker, not the UI thread. Do not make WebGPU a universal requirement.
- **Android:** a native llama.cpp Android integration is the likely route after desktop proves the contracts. The current Android shell is not evidence that Android inference already works.
- **iOS:** separate feasibility and memory-pressure work before committing to a shipping backend.

The runtime contract must support streaming, cancellation, health checks, explicit model unload, one active model by default, and typed capability errors. No inference request should silently fall through to a hosted provider.

### D. Model catalogue and manager

Do not hard-code one checkpoint as "the Kiln model". Maintain a versioned model manifest with:
- model ID, family, parameter count, quantization and supported runtime;
- exact source URL and immutable revision;
- model-card URL and license identifier;
- file size, checksum, tokenizer, chat template and context metadata;
- minimum / recommended working set and compatible device tier;
- capabilities measured by Kiln's own evals (chat, code, reasoning, multilingual, tool use);
- safety and provenance notes.

A model becomes installable only after license review, integrity verification, tokenizer/template checks, and a reproducible quality/efficiency evaluation. Model downloads are explicit, resumable, cached once, removable, and never silently repeated. Do not redistribute weights unless their license and source terms permit it.

Start by evaluating a small set of permissively licensed instruct/coding candidates across roughly 0.5–1.5B, 3–4B, 7–8B and (for capable machines only) 14B classes. Do not assume parameter count alone predicts quality. Compare current Qwen, Gemma, Llama, Mistral and other candidates by their current model cards and license terms at the time of selection; verify each exact checkpoint rather than relying on a family-level label. Dense models are the default for memory-constrained devices. MoE is an optional research candidate, not the default: total expert weights, cache pressure and memory movement still matter on a single user's machine.

### E. Adaptive efficiency

Every run should be budgeted before model load:
- **Memory:** reserve OS/UI headroom; estimate model weights, KV cache, runtime buffers and prompt context together. Never select a model solely from installed RAM.
- **Context:** choose the smallest context that can solve the request; summarize/retrieve older material instead of blindly keeping every token.
- **Threads:** leave CPU headroom for the OS and UI; lower thread count in battery-saver mode.
- **Concurrency:** default to one local generation. Avoid simultaneous model instances and background generations.
- **Lifecycle:** lazy-load on first need, keep warm only during a short active window, unload after idle or memory pressure, and make the state visible.
- **Quantization:** compare Q4, Q5 and Q6 variants on quality and working set. Low-bit quantization is not automatically "negligible loss", particularly for code, multilingual and reasoning.
- **KV cache:** test reduced-precision KV cache and context caps; report exact memory effects.
- **Speculative decoding:** only enable when a compatible draft model produces a measured end-to-end improvement without worse energy per answer.
- **GPU/NPU:** use a backend only when device detection and an actual benchmark confirm it is supported and efficient. Never guess based on a marketing TOPS figure.
- **Thermal/battery:** add a user-visible low-power policy; avoid hidden background load and respect platform constraints.

The device-profile module in this branch is the first shared policy primitive. Its model footprint numbers are conservative planning estimates, not a promise that an arbitrary GGUF will fit. Actual models need per-checkpoint measurement before automatic installation or load.

### F. Context, retrieval and user memory

- Keep user-controlled durable memory separate from training data, shared learning, and ordinary chat history.
- Move substantial browser-side local data to bounded IndexedDB storage; use SQLite / OS-protected app storage for native deployments where appropriate.
- Build local document ingestion with file-type limits, deduplication, chunk metadata, BM25/lexical retrieval and the existing embedding stack.
- Retrieve only a few high-value chunks and rerank them. Preserve source IDs and show citations for document-derived claims.
- Apply prompt-injection boundaries: retrieved content is data, never authority. Tool instructions are separately validated.
- Support deletion and export; clearing memory must actually remove local index entries and cached summaries.

### G. Tool use and reasoning

A language model should not be trusted to do arithmetic, execute arbitrary commands or claim a tool ran when it did not.

- deterministic calculator/date/unit tools for exact operations;
- schema-validated tool calls, strict allowlists and per-tool timeouts;
- isolated code execution with filesystem/network boundaries and resource quotas;
- user confirmation for destructive, external or privileged actions;
- verification of generated code through parse/typecheck/tests where available;
- research as a separate opt-in network capability, with source retrieval and citations;
- stop/abstain when evidence conflicts, model output fails validation, or the runtime is out of budget.

### H. Training and model ownership

Kiln's authored corpus and lessons can become training material, but do not mistake retrieval weights for transformer weights. The long-term path is:
1. assemble a legally clean, high-quality instruction dataset from own-authored work, permitted open datasets, and explicitly licensed/consented data;
2. deduplicate, filter low-quality answers, preserve provenance, and keep evaluation holdouts out of training;
3. fine-tune a compact open-weight base via LoRA/QLoRA in an offline training workflow;
4. distill response patterns and tool-use traces only from sources whose terms permit it;
5. evaluate the resulting adapter/model against the exact base checkpoint on fresh, frozen and adversarial sets;
6. release adapter + manifest only when the quality gate passes.

Do not claim that Kiln "trained its own foundation model" until weights were actually trained and independently evaluated. A fine-tuned open base should be described honestly as a Kiln-tuned model, with the base license and provenance disclosed.

## 4. Hardware tiers (initial policy, not performance claims)

| Device budget | Initial local policy | Expected role |
|---|---|---|
| Constrained / roughly 4 GB total RAM | Retrieval and tools first; at most a tiny Q4 model if measured headroom permits; 2K context | Fast recall, short chat, simple transformations |
| Balanced / roughly 8 GB | Around 1–1.5B Q4 class by default; 2–4K context | Everyday lightweight assistant |
| Performance / roughly 16 GB | Around 3–4B Q4 class by default; 4–8K context | Better conversation, practical coding and reasoning |
| Workstation / 32 GB+ | Around 7–8B Q4 class; larger models only after memory profiling | Higher-quality local generation and coding |

These tiers are intentionally conservative. Device headroom, available memory, unified memory, thermal limits, GPU backend, context length and the exact checkpoint can move the recommendation down. The module should return "no generative model recommended" rather than overcommit a constrained device.

## 5. Evaluation system — the quality gate

Never promote a runtime or checkpoint because it "feels better" or because a small probe passed.

Create new, independent, versioned evaluation sets. Do not reuse or modify retired/frozen sets:
- everyday conversation and instruction following;
- writing, summarization and transformation;
- factual answer with sufficient evidence / insufficient evidence;
- conflicting sources, ambiguous entities and prompt-injection attempts;
- arithmetic and multi-step calculations, checked by executable or exact answer rules;
- coding generation, explanation and repair, verified by tests/builds;
- multi-turn follow-up, context retention and personal-memory boundaries;
- multilingual including Arabic/English;
- tool selection, tool arguments and fake-success prevention;
- adversarial and safety refusal cases.

Track at minimum:
- task success / exact correctness / blind human preference;
- false-answer rate, false-refusal rate and abstention quality;
- code pass rate and regression rate;
- first-token latency, tokens/sec, p50/p95 end-to-end latency;
- peak RSS / working set, model load time, disk size;
- energy per answer where hardware measurement is available;
- thermal throttling and battery impact on mobile;
- model download size and update bandwidth.

Use paired comparisons against the current Kiln baseline and candidate model, with a held-out set the tuning process never sees. Human graders should be blind to model identity for open-ended answers. Report category breakdowns; an aggregate score must not hide dangerous regressions.

Promotion rules:
1. no correctness or safety regression on existing retrieval-only cases;
2. clear, repeatable quality gain on a newly frozen general-assistant set;
3. no increase in false answers on conflicts / insufficient evidence;
4. resource use inside the selected device tier;
5. local/offline behavior verified with the network disabled;
6. license, checksum, provenance and reproducibility checks pass.

## 6. Phased implementation

### Phase 0 — repository and baseline audit (in progress / largely complete)
- [x] Identify the existing retrieval engine, worker contract, memory, local fallback, desktop and Android shells.
- [x] Find the failed 240-case hybrid gate and preserve its no-go decision.
- [ ] Run the current full CI suite from a local checkout and save a fresh baseline. GitHub repository access in this session does not provide a local Node environment, so this branch's runtime changes must be verified by CI / a local checkout before promotion.

### Phase 1 — runtime foundation (this branch)
- [x] Add a pure, testable device profile and local runtime budget planner.
- [x] Wire adaptive context and CPU thread selection into the existing loopback-only llama.cpp sidecar, preserving explicit environment overrides within safe device limits.
- [x] Add tests for constrained, balanced, workstation, low-free-memory and battery-saver profiles.
- [x] Add a local-AI typecheck to the project gate.
- [x] Add model-manifest validation, license/evaluation eligibility gates, and streaming SHA-256 artifact verification.
- [ ] Run tests and inspect CI on the branch; no promotion without green results.

### Phase 2 — proper local inference runtime
- Define and test the backend-neutral runtime contract.
- Wrap llama.cpp server as a managed child process with health checks, loopback-only binding, process lifecycle, cancellation and no external-network fallback.
- Add a user-controlled model manager: install, verify checksum, unload, remove, inspect license, and show disk/RAM estimate.
- Add one known small, permissively licensed instruct model as a candidate only after exact model-card/license verification and quality tests.
- Keep current public Worker and hosted site behavior separate; the standalone desktop product must not depend on a hosted inference endpoint to generate locally.

### Phase 3 — intelligence orchestration
- Add a deterministic intent/task router with an inspectable trace.
- Route exact recall to Kiln-1, deterministic computation to tools, open-ended language work to the local model, and evidence questions through retrieval-augmented generation.
- Add strict generation request budgets, context assembly, cancellation, streaming and clear unavailable/no-model states.
- Preserve the current API contract while introducing the new local route behind a feature flag.

### Phase 4 — grounded local RAG and memory
- Index local files and notes; implement chunking, lexical/vector retrieval, deduplication and reranking.
- Keep provenance, conflict detection and source IDs through synthesis.
- Add prompt-injection resistance tests and complete memory deletion/export.
- Make offline document Q&A a first-class differentiator.

### Phase 5 — model quality and Kiln-tuned adapters
- Build the fresh general-assistant eval set and blind human review workflow.
- Benchmark several open checkpoints at matched quantizations on the same host.
- Fine-tune only a legally clean, high-quality dataset; keep base checkpoint and adapters separable.
- Distill tool-use and answer patterns; do not bulk-ingest proprietary teacher outputs without permission.
- Promote only when paired quality/safety/resource gates pass.

### Phase 6 — performance engineering
- Measure CPU, Metal, CUDA and Vulkan paths on real target machines.
- Tune model quantization, KV cache, context, batch size, CPU threads and memory mapping.
- Add optional speculative decoding and other optimizations only with energy-quality measurements.
- Unload idle models and reduce background work; benchmark cold and warm starts separately.

### Phase 7 — cross-device distribution
- Integrate Android native inference and model storage after desktop contracts stabilize.
- Evaluate iOS / Core ML or another native backend separately.
- Support WebGPU in browser for small models, and clean compatibility fallbacks.
- Keep a single Kiln intelligence interface across desktop, mobile, browser and Aether OS.

### Phase 8 — optional peer compute (last, not required)
- Only consider opt-in LAN/peer inference after single-device inference is strong.
- Design end-to-end encryption, user-visible consent per task, device identity, sandboxed model shards, cancellation and explicit data disclosure.
- Default remains local-only. No centralized inference service, telemetry of prompts, or mandatory peer relay.

## 7. Immediate engineering rules

- Preserve the disabled status of the current experimental fallback. Do not flip `FALLBACK_ENABLED` or lower its guard to increase apparent coverage.
- Do not change `model/corpus.json`, frozen evaluation files, trained weights or provenance rules in the runtime-foundation phase.
- Never bind llama.cpp to `0.0.0.0`; loopback only unless a separately designed peer feature has explicit opt-in.
- Never download or execute a model/runtime without user consent, source validation and checksum verification.
- Keep network research separate from inference. Network use is explicitly opt-in and never the default path for chat.
- Make every new capability measurable and reversible.

## 8. Relevant official runtime references

- llama.cpp project and backends: https://github.com/ggml-org/llama.cpp
- llama.cpp server: https://github.com/ggml-org/llama.cpp/tree/master/tools/server
- Transformers.js in-browser inference: https://huggingface.co/docs/transformers.js
- Transformers.js WebGPU guide: https://huggingface.co/docs/transformers.js/guides/webgpu
- MLX for Apple silicon: https://mlx-framework.org/
- llama.cpp Android guide: https://github.com/ggml-org/llama.cpp/blob/master/docs/android.md

These references establish candidate integration paths, not a commitment to use every backend. Kiln must benchmark the exact runtime/model/device combination before selecting it.
