# 6B Kiln on low-resource hardware — model and runtime strategy

**Decision status:** research-backed engineering direction; architecture not yet frozen.  
**Release:** v0.0.1  
**Primary objective:** preserve a roughly 6B-parameter-class model while reducing model storage, runtime RAM, CPU energy, and inference latency enough for low-, mid-, and high-tier machines.

## 1. The challenge, stated precisely

Kiln has four goals that must be measured separately:

1. **Model capacity:** approximately 6B total parameters.
2. **Accuracy:** useful, repeatable performance on coding-agent and general assistant tasks, with honest abstention when evidence is insufficient.
3. **Memory:** low resident RAM at startup and during a realistic multi-step task, not just a small weight file.
4. **Compute:** low energy and CPU time per generated token, with responsive latency on CPU-only hardware.

A single number cannot prove these goals. In particular, low CPU utilisation and fast decoding are not the same thing. Limiting an inference process to one or two CPU threads can reduce utilisation, but it usually increases latency. We should target fewer CPU cycles and lower energy per token, then let users cap CPU threads as a separate responsiveness/thermal control.

“Works on low-end hardware” must name reference machines and measured profiles. It cannot mean every computer will run a 6B model quickly.

## 2. Why ternary / ultra-low-bit inference is the lead experiment

A conventional 6B dense model has these theoretical raw-weight sizes before metadata, alignment, embeddings/runtime buffers, and cache:

| Representation | Raw weight estimate for 6B parameters |
|---|---:|
| FP16 (16 bits) | 12.0 GB |
| INT8 (8 bits) | 6.0 GB |
| 4-bit | 3.0 GB |
| 2-bit packed | 1.5 GB |
| Ternary information floor (log2(3), about 1.585 bits) | about 1.19 GB |

These are arithmetic estimates, not expected process-RAM measurements. Actual files include scales/codebooks, group metadata, padding, embeddings and other tensors. Runtime memory and the attention KV cache are additional.

Microsoft's BitNet work makes this a credible experiment, not a theoretical wish. Its public bitnet.cpp project supplies CPU-optimised kernels for BitNet-style 1.58-bit models and documents x86/ARM performance and energy improvements. It has an official 2.4B BitNet-b1.58 model and lists community low-bit models above 6B, including 7B/8B/10B examples. That means the ecosystem is beyond a toy proof of concept; it does **not** establish the quality or memory behavior of a future Kiln 6B model.

### Important accuracy warning

Do not quantise a normal 6B checkpoint to scalar 2-bit and assume the quality will survive. Recent 2026 results report that naïve scalar 2-bit post-training quantisation can collapse badly on some generative tasks, while vector-codebook representations, task-aligned calibration and recovery can recover much more useful quality. LC-QAT is another relevant 2026 direction for training at 2-bit precision. These are candidate techniques to test, not guarantees for Kiln.

**Lead hypothesis:** develop or adapt a Kiln 6B model for ternary / I2_S-style inference from the start, or use a robust vector-codebook 2.3-effective-bit fallback. Train and evaluate at the exact low-bit precision that will ship. Keep 3-bit and 4-bit variants as quality/performance fallbacks if the low-bit model misses the accuracy threshold.

## 3. Architecture experiments — compare instead of guessing

### Reference models to benchmark before choosing Kiln's architecture

These are not pre-approved dependencies. Each is a benchmark/reference candidate with a different strength:

| Reference | Verified details | What Kiln should learn/test | Main caveat |
|---|---|---|---|
| **Falcon3-7B-Instruct-1.58bit** | 7B-class; BitNet's catalogue lists I2_S CPU support; official I2_S GGUF is listed at 3.28 GB | First CPU-kernel, startup, memory and thread-scaling smoke test | Mainly English; TII Falcon License 2.0; published card scores are not coding-agent evidence; the actual artifact is much larger than the 1.19 GB ternary information floor |
| **Gemma 4 E4B** | 8B total with embeddings, 4.5B effective; 512-token sliding window mixed with global attention; mobile text-only load estimate 2.2 GB; mobile QAT includes targeted 2-bit decoding layers and optimised KV cache | Best reference for architecture-level memory reduction, mobile QAT, local/global attention and on-device runtime | Not exactly 6B; PLE means total storage is larger than the effective parameter count |
| **Qwen3.5-9B** | 9B model; 32 layers in a repeating Gated DeltaNet/attention layout; only four KV heads in the full-attention blocks; Apache-2.0 model card | Reference for a hybrid linear-attention design and a higher-capability teacher/quality baseline | 9B and multimodal; test runtime support and memory rather than assuming it will fit the low-end profile |

The Gemma 4 documentation explicitly distinguishes total from effective parameters and reports that its E4B model has 8B stored parameters but 4.5B effective parameters. It also documents mobile QAT checkpoints with 2-bit decoding layers and an optimised KV cache. This is useful evidence that low-memory inference requires architecture/runtime co-design, not only a compressed weight file.

Qwen3.5's model card documents a hybrid Gated DeltaNet + attention layout, long native context, and an Apache-2.0 licence. It is a candidate quality teacher/reference, not the intended low-end deployment artifact.

The official Falcon3 I2_S GGUF listing reports a 3.28 GB artifact and provides a SHA-256 checksum. This is an important practical correction to raw-bit arithmetic: ternary information content is only a lower bound, not a prediction of an actual model file or resident memory. Use the published artifact's actual size and Kiln's measured process RSS, not the theoretical 1.19 GB estimate, when sizing the low-resource profile. Do not compare vendor scores from different benchmark suites as if they were directly comparable. Run all candidates through the same Kiln tasks and hardware profile. Legal/provenance review is required before any model weights are redistributed or used for a derivative release.

### Primary architecture hypothesis: sparse 6B total, low active compute

The best combined hypothesis to test is not necessarily a dense 6B model. It is a **roughly 6B-total-parameter sparse model with a much smaller active path per token**, designed for low-bit kernels and compact attention state.

An illustrative allocation (not a frozen design) is:

- about 1.5B shared parameters active for every token;
- about 4.5B routed expert parameters split across multiple smaller experts;
- top-2 routing activates only a subset of the expert pool for each token;
- keep the shared trunk and frequently used experts resident; memory-map colder experts and load/prefetch only those selected by the router;
- quantization-aware train the active linear/FFN weights for the target ternary or vector-codebook format;
- use GQA or hybrid local-linear attention and a quantized KV cache to bound sequence-state memory.

For example, splitting a 4.5B expert pool across 12 experts gives 0.375B per expert; top-2 would yield roughly 2.25B nominal active parameters including a 1.5B shared trunk. This is arithmetic for a test candidate, not a promised FLOP count or a claim that experts can be perfectly balanced. Exact parameter allocation, routing and activation must be selected empirically.

**Why this may work:** total model capacity is retained across the full expert pool, while per-token compute can approach that of a smaller dense model. BitNet's official 2.4B b1.58 release and its CPU runtime results give a useful scale reference for a roughly 2B-active path, not a guarantee that a sparse Kiln model will run at the same speed.

**The hard part:** sparse activation does not shrink the whole model file. Established fast MoE runtimes commonly load the full expert pool into memory; Google documents this exact trade-off for Gemma 4 26B A4B. A disk-backed specialist cache is therefore a research direction for Kiln, not a free benefit of routing. If the OS maps all experts into resident RAM, the memory goal is lost. Memory mapping and a bounded expert cache can reduce resident set size, but cold expert page faults and SSD reads may hurt latency. The benchmark must measure cold and warm routing, cache hit rate, IO wait, peak RSS and p95 token latency. Do not claim the low-RAM target until cold-expert tasks pass.

### Candidate A: dense 6B BitNet-style model

- Approximately 6B total and active parameters.
- Ternary/1.58-bit linear weights with runtime-compatible packing.
- Low-precision activations where the chosen kernel and training recipe support them.
- Grouped-query attention (GQA) to reduce KV-cache size.
- Conservative context defaults and explicit maximum context limits.
- Best first candidate for the smallest resident model footprint and the simplest predictable memory model.

### Candidate B: 6B sparse / expert model

- Approximately 6B total parameters but only a measured subset active per token.
- Shared layers plus routed expert blocks.
- Potentially lower per-token arithmetic, but not automatically lower RAM. Google's Gemma 4 documentation explicitly notes that its 26B A4B MoE activates 4B parameters per token while all 26B must still be loaded into memory for fast routing. Therefore expert paging, memory mapping and bounded disk-backed caches are an experiment, not an assumed property of MoE. They may lower resident RAM but introduce page faults, storage-bandwidth pressure and latency.
- Do not choose it unless end-to-end measurements show a real benefit over Candidate A. MoE can reduce active compute without automatically reducing total storage.

### Candidate C: compact vector-codebook 2-bit model

- A 6B base model compressed using vector-codebook quantisation rather than a naïve scalar 2-bit grid.
- Task-aligned calibration and a short, carefully curated recovery/distillation stage.
- Use as a serious candidate if a native ternary model is too costly to train or falls below Kiln's accuracy gate.

The release decision should be made from a paired benchmark on identical tasks and hardware. Model size alone must never choose the winner.

### Concrete runtime reference

The current BitNet catalogue lists `tiiuae/Falcon3-7B-Instruct-1.58bit` as a community model supported by its I2_S CPU path on x86 and ARM. The model card documents the matching `GGUF` conversion/inference path. This is close enough to the intended 6B class to be a useful **first runtime and memory benchmark**, rather than proof that Kiln's own model is ready.

Important caveats before considering it as a base or redistributed artifact:

- The model card describes it as mainly English. Kiln must test the actual languages and coding workloads it intends to support.
- Its model card identifies the TII Falcon License 2.0, not an unrestricted permissive licence. Review the terms before redistribution, derivative training or bundling. Do not silently inherit the licence.
- Its published internal scores are not a coding-agent benchmark. Run the Kiln held-out task suite before making any quality claim.
- The reference model is 7B rather than exactly 6B. Use it to validate the low-bit inference route and estimate the scaling behavior; the final Kiln architecture can be selected separately.

The BitNet project's `run_inference_server.py` launches its `llama-server` binary with a model path, context size, thread count, token limit, host and port. This suggests a practical first integration path: a Kiln-managed native local server process, bound only to loopback, with the existing Kiln local adapter connecting to it. Before integration, confirm the exact chat-completions protocol, streaming behavior, stop handling and Windows packaging on each supported build. The inference server must not be exposed on a public interface.


## 4. Make RAM predictable

For the sparse hypothesis, add an explicit **expert residency budget** rather than letting the operating system cache an unbounded working set: reserve fixed RAM ceilings for shared weights, a small hot-expert cache, KV state and inference buffers. Prefetch the next routed block where possible, record expert-cache misses, and evict cold expert pages only after the active token finishes. If a task repeatedly thrashes experts, Kiln should report that the machine is below the profile's supported storage-speed floor rather than silently changing models or using the cloud.

## 4. Make RAM predictable

The runtime must budget all memory categories, not report model-file bytes as RAM:

- model tensors and quantisation metadata;
- runtime/compute buffers;
- tokenizer and vocabulary;
- KV cache, which grows with context length and concurrent sequences;
- temporary activations and batch buffers;
- retrieval index, agent host, browser/QA helpers and operating system overhead.

Required controls:

1. GQA or another architecture with a compact KV cache.
2. Quantised KV cache (test 8-bit and 4-bit where supported); verify quality on long-context coding tasks.
3. Bounded context by hardware tier. Start with a short context on low-end hardware; expand only when measured free memory permits.
4. One active generation sequence by default on low-end machines; bounded concurrency on stronger machines.
5. Streaming prompt ingestion and bounded prefill batches.
6. Memory-mapped model loading where supported, with a clear distinction between virtual size, resident set size and peak working set.
7. Memory-pressure detection and graceful context/concurrency reduction. Never silently offload to a hosted model.
8. No browser/Playwright service or heavyweight embedding model auto-started for a simple chat turn. Optional services should be lazy.

## 5. Make CPU inference efficient

The primary CPU experiment should integrate or wrap the mature bitnet.cpp kernel path, rather than implement ternary matrix operations from scratch. First validate licensing, supported model conversion, Windows builds, and the exact CPU instruction-set requirements.

Measure at least:

- prompt prefill tokens/sec;
- decode tokens/sec at 128, 512, 2,048 and maximum supported context;
- time to first token and p50/p95 generation latency;
- CPU package energy per 1,000 output tokens where telemetry is available;
- CPU utilisation, effective frequency, thread count and thermal throttling;
- peak RSS and peak working set.

Optimisation candidates:

- SIMD/lookup-table ternary matrix kernels;
- thread-aware tiling and cache-friendly operator fusion;
- GQA and selective/local attention;
- low-bit KV cache;
- bounded context and single-sequence defaults;
- avoid spawning multiple simultaneous model workers;
- reuse tokenisation, prefix/KV cache only when safe and beneficial;
- speculative decoding only if a small draft model improves end-to-end latency after its extra RAM/CPU cost is counted.

CPU thread caps are user controls, not proof of efficiency. Publish both the default profile and a low-impact profile with lower thread counts and its actual latency penalty.

## 6. One model family, three hardware profiles

Build multiple precision/runtime profiles from the same Kiln model family. The model's capability and provenance remain clear, but the quantisation and context defaults can change by hardware.

| Profile | Initial test class (not yet a support claim) | Model/runtime direction | Default policy |
|---|---|---|---|
| Low | 8 GB RAM, CPU-only, older 4-core class | Ternary/I2_S first; compact KV; mmap; minimum runtime buffers | 1 sequence, short context, 1–2 threads as a low-impact option |
| Mid | 16 GB RAM, modern 6–8-core CPU or integrated GPU | Ternary or 2–3-bit codebook; longer context; optional GPU offload | 1 sequence by default, adaptive context and thread count |
| High | 32 GB+ RAM and/or discrete GPU | 3–4-bit quality variant; larger context; controlled GPU offload | Higher throughput and concurrency within explicit memory caps |

These are benchmark buckets, not promises that a 6B model already fits or runs acceptably on them. We must test actual representative devices and publish the lowest passing class.

## 7. Accuracy plan: make 6B count

The 6B budget should be spent on capability rather than a huge context window or duplicated parameters.

- Select a base architecture and licence through benchmark, runtime and licence review.
- Build a clean curriculum across coding, tool/action protocol, debugging, multi-step planning, instruction following, reasoning, and general assistant tasks.
- Use teacher models only in explicit offline data generation/distillation jobs; no teacher calls in Kiln's released inference path.
- Train the planner, builder, debugger and user-facing assistant to share the same core model. Role-specific adapters are acceptable during experiments, but measure their memory overhead and avoid multiple resident models by default.
- Use execution and tests as ground truth for coding examples; do not train success labels from plausible-looking completions.
- Apply SFT/distillation, preference optimisation and verifier-backed correction data. Preserve negative/error examples as diagnostics or contrastive material, not unverified positive targets.
- Perform quantisation-aware training or a quantisation recovery stage in the target inference format.
- Evaluate both the full-precision checkpoint and each exported quantised build. Never promote a quantised build based only on the FP16 benchmark.

The goal is an unusually capable 6B *agent model* supported by Kiln's orchestrator, verified memory and tools. Do not claim that a 6B model alone matches frontier models across every general task.

## 8. Benchmark matrix and release gates

Freeze a hidden task set before evaluating the final model. Minimum recommended first gate:

- 100+ held-out tasks, split across ordinary chat/instruction following, code edits, multi-file features, bug repair, planning, tool protocol, long-context retrieval, ambiguous requests and adversarial cases.
- Include hidden tests and real verifier outcomes; no task may be copied from the training corpus or generated from the exact runtime prompt template.
- Compare dense ternary, codebook 2-bit, 3-bit/4-bit candidates, and an uncompressed reference on the same task split.
- Track task success, regression rate, unsupported-task abstention, invalid action rate, tool-call efficiency, model tokens, latency and calibration.
- Run at least three repetitions for stochastic or runtime-sensitive tasks; publish confidence intervals where sample size permits.
- Run tests on each hardware tier using the same task set, model revision and quantisation artifact.

A quantised candidate passes only if:

1. its held-out agent success rate stays within a predeclared accuracy tolerance of the full-precision reference;
2. it does not materially increase severe regressions, unsafe file actions or false claims of success;
3. it meets the declared peak-RAM and latency budget for its hardware profile;
4. it completes sustained multi-step tasks without OOM, swap storms or runtime crashes;
5. local-only network tests show no hosted LLM fallback.

Do not pick an arbitrary pass threshold after seeing the results. Measure a baseline first, set the threshold, then freeze it.

## 9. Safe continuous improvement

The weights must not mutate after every conversation. Use a controlled update pipeline:

1. Create a local candidate lesson from a run.
2. Keep private data local by default; scrub and deduplicate only when explicitly approved for training.
3. Promote a lesson to positive learning material only after task verification.
4. Train a versioned adapter/checkpoint separately from the live model.
5. Quantise/export the candidate to each supported inference profile.
6. Run the full regression suite and blind benchmark.
7. Promote atomically only if the release gate passes; keep the previous version for rollback.

Users can gain improved shared releases only through the existing privacy-protected collective-learning gate. Raw chats, source code, files, memories, prompts, completions and trace excerpts must never be uploaded as shared learning material.

## 10. Implementation sequence

1. **Runtime spike:** build bitnet.cpp on Windows and Linux, load the official reference model, verify local-only operation, and capture baseline RAM/CPU/latency. Do not yet integrate it into production agent paths.
2. **Model candidate comparison:** test available 7B/8B/10B low-bit community checkpoints and conventional 6B/7B coding checkpoints as references. Record model licences, provenance, task success, and actual hardware requirements.
3. **Kiln 6B prototype:** select the architecture using the evidence, prepare the Kiln task curriculum, and produce a first low-bit model candidate. Training can use suitable rented/owned accelerators; the released user inference remains local. Do not imply that training a 6B model from scratch is practical on low-end laptops.
4. **QAT/distillation:** compare native ternary training/adaptation against vector-codebook 2-bit recovery and a 3-bit/4-bit fallback. Retain multiple artifacts only when they provide measurable value.
5. **First-party runtime integration:** package a supported inference runtime/launcher, model manifests, hashes, quantisation metadata, resource policy and strict-local networking tests.
6. **End-to-end agent:** wire the same Kiln model into chat, planner, builder and debugger. Keep all tool execution, path validation, acceptance and verification host-controlled.
7. **Hardware and blind evaluation:** test low/mid/high classes and publish the measurements. Tag v0.0.1 only after the release contract's model, quality, memory, safety and installer gates pass.

## 11. Non-negotiable honesty

- Do not promise negligible CPU usage while also promising instant CPU-only generation. Optimise total compute and energy; expose thread caps and the speed trade-off.
- Do not promise tiny RAM based only on a 1.2–1.5 GB theoretical weight representation.
- Do not claim 6B models are high-accuracy solely because they have 6B parameters.
- Do not claim a 6B model was trained from scratch if it is a fine-tuned open-weight base.
- Do not use hosted LLM fallback in the released local inference path.
- Do not promote self-generated lessons or new weights without independent verification and rollback.
- Do not mark a hardware tier supported until that tier passes the real benchmark and sustained-run test.
