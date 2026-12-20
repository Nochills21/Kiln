# Local model runtime (llama.cpp)

Kiln runs the adopted base model locally through llama.cpp's `llama-server`
(OpenAI-compatible `/v1`). Chat and the coding agent both use this loopback
runtime. There is no hosted model fallback.

## Managed runtime (recommended)

```bash
npm run model:fetch-gguf                 # pinned Qwen3-14B Q4_K_M (~9 GB), SHA-256 checked
KILN_LLAMA_SERVER_PATH=/path/to/llama-server npm run runtime:doctor
KILN_LLAMA_SERVER_PATH=/path/to/llama-server npm run runtime:serve
```

`runtime/serve.mjs` starts `llama-server` on `127.0.0.1:18080` with a random
per-process API key, loopback binding, the pinned GGUF and configurable context,
parallel slots and GPU layers (`KILN_MANAGED_CTX`, `KILN_MANAGED_PARALLEL`,
`KILN_MANAGED_GPU_LAYERS`). `runtime/doctor.mjs` checks the binary, model file,
port and memory facts before starting.

## External local server

Any loopback OpenAI-compatible server also works (for example Ollama on
`http://127.0.0.1:11434/v1`). Configure:

| Variable | Purpose |
|---|---|
| `KILN_RUNTIME_URL` | Loopback base URL; default `http://127.0.0.1:18080/v1`. Non-loopback URLs are refused. |
| `KILN_RUNTIME_API_KEY` | Optional bearer token for the local server. |
| `KILN_RUNTIME_MAX_TOKENS`, `KILN_RUNTIME_CONTEXT_TOKENS` | Optional budget overrides. |

## Coding agent

The `local` adapter points at the Kiln runtime by default
(`http://127.0.0.1:18080/v1`, or `KILN_LOCAL_MODEL_BASE_URL`):

```bash
KILN_LOCAL_MODEL=kiln-local npm run agent -- run . --adapter local --brief "Add a settings page"
```

| Variable | Purpose |
|---|---|
| `KILN_LOCAL_MODEL` | Runtime model id (required; or `KILN_LOCAL_FAST_MODEL`). |
| `KILN_LOCAL_FAST_MODEL` / `KILN_LOCAL_STRONG_MODEL` | Optional separate tiers; strong defaults to fast. |
| `KILN_LOCAL_MODEL_BASE_URL` | Loopback base URL; defaults to `KILN_RUNTIME_URL` or port 18080. |
| `KILN_LOCAL_API_KEY` | Optional bearer token. |

The local adapter accepts only HTTP(S) on `127.0.0.1`, `::1` or `localhost`,
without credentials, query or fragment, and rejects redirects. The `managed`
adapter can start and stop `llama-server` itself (`runtime/managed-llama-server.mjs`).
`--adapter live` remains an explicit opt-in development comparison against
hosted providers; it is never used by the Worker or by default.

KACF, the in-process native adapter and the legacy `kiln_model/` path were
removed in the v0.0.1 reset (`docs/archive/LEGACY_RETRIEVAL.md`).
