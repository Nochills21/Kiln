# Kiln 3-Layer Browser Architecture

Kiln keeps the chat/product runtime on the Cloudflare Worker and moves every browser into a **separate private Node service**. A Worker cannot run Playwright, Chromium, SQLite files or background teachers; putting those in the Worker would either fail or expose the product to unbounded generated code.

## Diagram

```mermaid
flowchart TB
  subgraph User["User browser — public"]
    UI["Kiln workspace<br/>public/app.js"]
    Pane["KilnPreviewPane<br/>React/TS bundle"]
    Frame["Sandboxed iframe<br/>srcDoc or preview URL"]
    Bridge["__kiln_preview_bridge.js<br/>console / error / fetch / XHR / history / DOM"]
    UI -->|"Open workspace preview"| Pane
    Pane -->|"srcDoc / src"| Frame
    Frame --> Bridge
    Bridge -->|"postMessage source=kiln-preview"| Pane
    Pane -->|"Fix with Kiln<br/>error + route"| Service
  end

  subgraph Edge["Cloudflare Worker — public"]
    Chat["/api/chat · /api/status · assets"]
    UI --> Chat
  end

  subgraph Private["Private Node browser service — loopback / private network"]
    API["server.ts<br/>auth · CORS · body caps"]
    QA["QA browser<br/>separate Chromium process"]
    RB["Research browser<br/>separate Chromium process"]
    Gate["qaRunner.ts<br/>blank · console · network · a11y refs"]
    Tools["qaTools.ts<br/>qa_open_route / click / fill / assert"]
    Research["internetResearch.ts<br/>web_search · fetch_clean_docs"]
    Distiller["teacherDistiller.ts<br/>background queue"]
    Memory[("kiln_memory<br/>SQLite + local vectors")]
  end

  Pane -->|"/api/fix"| API
  UI -->|"/api/research/answer"| Chat
  Chat -->|"private proxy"| API
  API --> QA
  QA --> Gate
  Gate --> Tools
  API --> Research
  Research --> RB
  API --> Memory
  Distiller --> Research
  Distiller -->|"verified only"| Memory

  subgraph Teachers["Teacher APIs — off the request path"]
    DS["DeepSeek<br/>fast builder / patch loop"]
    NU["Nemotron Ultra<br/>research + distillation"]
  end

  DS -->|"qa_* tool calls"| API
  DS -->|"web_search / fetch_clean_docs<br/>only after 2 failures"| API
  NU -->|"web_search / fetch_clean_docs / browse"| API
  NU -->|"proposed fix + evidence"| Distiller
  API -->|"failures after 2 attempts"| Distiller
  Distiller -->|"recalled verified patterns"| DS
```

## Trust boundaries

| Boundary | Rule |
|---|---|
| User iframe → workspace | `sandbox="allow-scripts allow-forms allow-modals allow-popups"` always, with no `allow-same-origin`, for both inline `srcdoc` and served preview URLs. Generated HTML cannot read workspace storage. The bridge maps `pushState`/`replaceState` onto the hash so route sync works in the opaque frame. Parent accepts only `event.source === iframe.contentWindow` and `data.source === 'kiln-preview'`. |
| Workspace → browser service | Service bound to loopback/private network; exact-origin CORS (`KILN_APP_ORIGINS`); optional bearer token (`KILN_SERVICE_TOKEN`); 1 MB JSON cap. |
| QA browser → network | One request router allows only the preview origin. `data:`/`blob:` are inert and allowed. Every other request is aborted and reported as `EXTERNAL_REQUEST_BLOCKED`. Service workers and downloads are disabled. |
| QA browser → user/research | Its own Chromium process and fresh context. No `storageState`, no cookies, no shared profile. |
| Research browser → network | Its own Chromium process/context; only http(s) public hosts; no localhost, private, link-local, metadata or credential URLs; no downloads/service workers; no cookies or auth state. |
| Research fetch → model | `safeFetch` re-checks every redirect, caps response size, then Readability + sanitizer removes script/style/hidden/zero-width content, converts to Markdown, truncates, and wraps in `<untrusted_web_content>`. |
| Research answer → user | The service may use a private teacher only on the supplied, untrusted-wrapped evidence. The chat route's local-miss fallback sends `allowTeacher:false`, so it gets extractive evidence instead. Citations are built from the server's source list, not from model-supplied URLs; the Worker only proxies the final JSON. |
| Teacher → `kiln_memory` | Only a proposal that passed the external sandbox validator is stored. Unverified proposals are rejected and never recalled. |
| Worker → teachers | The Worker never calls DeepSeek/Nemotron at request time. The explicit research proxy and the chat route's local-miss fallback forward only to the private service; any teacher synthesis happens there, never in the Worker, and the fallback disables it. Known local `/api/chat` answers stay local. |
| Continuous loop → model | `scripts/knowledge-loop.mjs` runs outside the Worker, uses the private service for research, validates/dedupes pairs, retrains, and restores both corpus and weights if either eval set regresses. It never starts itself. |

## Data flows

1. **Build preview.** The user opens a built page. `KilnPreviewPane` injects the bridge into the self-contained HTML, renders it in a sandboxed iframe, and shows route/viewport chrome.
2. **Telemetry.** The bridge emits `CONSOLE_ERROR`, `CONSOLE_WARN`, `RUNTIME_EXCEPTION`, `NETWORK_ERROR`, `ROUTE_CHANGE`, and `DOM_READY`. The pane keeps a bounded issue list and shows the drawer/badge.
3. **Fix.** “Fix with Kiln” posts the exact error, stack, route and preview URL to `/api/fix`. The service queues it and optionally forwards to `KILN_FIX_WEBHOOK` (the DeepSeek patch-loop entry). The user is never blocked.
4. **Post-build gate.** After typecheck/bundle success, the orchestrator calls the QA gate. A green report returns immediately; no debugger call. A failure becomes diagnostics and enters the existing max-3 heal loop.
5. **Interactive QA.** DeepSeek uses `qa_open_route`, `qa_click`, `qa_fill`, `qa_assert_text`. Refs come from the latest snapshot; text is the primary representation, not screenshots.
6. **Research.** After two failures on an unfamiliar signature, the agent can call `web_search` and `fetch_clean_docs`. Evidence is sanitized and untrusted-wrapped.
7. **Research answer.** The user can opt into Web research in the composer on a deployment that has a research service connected. This repository's deployment has none, so there the toggle stays off and the composer answers from local weights. The Worker proxies `POST /api/research/answer` to the private service; the service searches, fetches at most three clean docs, and returns an answer with server-selected citations. A configured Nemotron teacher may summarize inside the private service; otherwise the service returns an extractive, citation-bearing answer. The Worker never receives a search key or teacher key.
8. **Distillation.** The failure queue is drained in the background. Nemotron researches, proposes JSON, the external sandbox validates, and only then is `(error_signature, library_versions, root_cause, verified_fix_pattern)` stored.
9. **Recall.** Before planning and re-planning, the orchestrator asks `kiln_memory` for matches and passes them to the planner as verified patterns.
10. **Continuous teaching.** A private host process alternates teacher batches and private web research, validates new pairs, retrains Kiln, and runs the main/fresh eval gate. A regression rolls back both files; a clean pass advances the baseline. The loop records PID/status/log files and stops on three consecutive failures or a stop file. It cannot hot-reload a deployed Worker; a rebuild is required for new weights.
11. **Front planning.** A turn with independent questions is split into at most three parts, answered from separate local memories, and combined only when every part clears the local confidence gate. The UI exposes a compact high-level route plan, not hidden reasoning.

## Deployment shape

- **Cloudflare Worker:** existing `worker/index.js`, static assets, chat product. No browser code, no Playwright, no teacher keys.
- **Browser service:** Node 26 process with Chromium/Chrome, Playwright, SQLite and research keys. Run it on a private host/container, bind to loopback and put it behind the app's authenticated reverse proxy. If it is exposed publicly, set `KILN_SERVICE_TOKEN` and keep `KILN_APP_ORIGINS` exact.
- **Egress:** for a hardened deployment, force the research browser through an egress proxy that enforces the public-IP rule; the in-process route guard is defense in depth, not a replacement for network policy.
