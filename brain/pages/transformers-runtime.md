---
id: transformers-runtime
title: "Embedding runtime: @huggingface/transformers"
category: decision
status: active
tags: [embeddings, dependencies, security, eval]
created: "2026-11-23T18:58:17"
updated: "2026-11-28T11:38:36"
---

<!-- compiled_truth -->
## What was decided

The embedding runtime is `@huggingface/transformers` 4.3.2, the maintained successor to `@xenova/transformers` 2.17.2. The deprecated package and its vulnerable dependency chain (`onnx-proto`, `protobufjs`, `onnxruntime-web`, `sharp`) are removed; `npm audit --omit=dev` reports 0 vulnerabilities.

- Every script that builds or consumes embeddings imports `@huggingface/transformers`: `embed-memory`, `eval`, `calibrate-semantic`, `fallback-dev`, `paired-gate`, `probe`, `prototype-retrieval`, `train-rerank`.
- The model id stays `Xenova/bge-small-en-v1.5` (a Hugging Face model repo, not the npm package). The option is now `{ dtype: 'q8' }`; v4's old `quantized: true` spelling is not used.
- `model/memory-vectors.js` remains the frozen 9,086-pair, 384-dimensional q8 index. Rebuilding is an explicit artifact operation, not part of tests or CI.
- The browser uses the same runtime: `public/vendor/transformers.min.js` is the 4.3.2 `dist/transformers.min.js` build, imported by `public/embed-worker.js`. The worker requests `{ dtype: 'q8' }`, keeps `env.allowLocalModels = false`, and caches the model with `env.useBrowserCache = true`.

## Constraints

- Keep embedding generation offline and local; no API keys and no remote inference.
- Keep the 384-dimensional BGE-small contract: `worker/embedding.js` and the engine align vectors to memory order, so a different model or dimension requires rebuilding the index and cannot be mixed.
- Keep the browser and build-time runtimes aligned: upgrading the npm package requires replacing the vendored browser bundle and re-running the browser embed-worker check.
- Do not regenerate `model/memory-vectors.js` in CI or in tests; the embedding builder is verified on a temporary corpus slice and restored.
- The vendored bundle is not a separately audited artifact; it is copied from the audited npm package. Do not describe `npm audit` as scanning the vendored file itself.

## Why

The old package was deprecated and carried five high advisories transitively. The successor is API-compatible for `feature-extraction` with an explicit dtype, clears the audit, and keeps the same model and vector dimensions. The eval gate and suite were re-run to prove the migration did not change retrieval behavior.

The browser bundle was still 2.17.2 after the Node migration, so query embeddings could drift from the 4.3.2 index even though the model id matched. Replacing the bundle keeps the browser in the same runtime generation as the build-time vectors. On 2026-11-23, Chrome loaded `public/embed-worker.js` with the 4.3.2 bundle and returned three finite 384-dimensional unit vectors: cosine 0.7996 for two "center" questions versus 0.3178 for an unrelated ibuprofen question, with no worker errors.


## Timeline

- time: 2026-11-23T18:58:17
  kind: decision
  summary: "Created this page: Embedding runtime: @huggingface/transformers"
  source: "package.json, scripts/embed-memory.mjs, scripts/eval.mjs"
  affects: [transformers-runtime]

- time: 2026-11-23T18:58:19
  kind: decision
  summary: "Replaced deprecated @xenova/transformers with @huggingface/transformers 4.3.2; audit clean and eval unchanged"
  source: "package.json, scripts/embed-memory.mjs, scripts/eval.mjs"
  affects: [transformers-runtime]

- time: 2026-11-23T18:58:20
  kind: decision
  summary: "Migrated embeddings to @huggingface/transformers 4.3.2 with q8; npm audit clean, eval 30/30 and fresh 28/30 unchanged, suite 383/383"
  source: "package.json, scripts, npm audit, npm run eval"
  affects: [transformers-runtime]

- time: 2026-11-23T20:13:09
  kind: decision
  summary: "Upgraded the vendored browser bundle to @huggingface/transformers 4.3.2 and verified the embed worker in Chrome"
  source: "public/vendor/transformers.min.js, public/embed-worker.js"
  affects: [transformers-runtime]

- time: 2026-11-28T11:38:36
  kind: decision
  summary: "Model downloads must go out without a Referer: Hugging Face returns 404 with no CORS headers when one is present, so embed-worker.js sets env.fetch to add referrerPolicy no-referrer and the pipeline returns vectors again."
  source: public/embed-worker.js
  affects: [transformers-runtime]
