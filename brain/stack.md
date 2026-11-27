---
slug: stack
title: Tech stack
role: tech-stack choices
updated: "2026-11-18T10:15:51"
---

# Tech stack

## Technology choices

| domain | candidates | decision | rationale |
|---|---|---|---|
| Edge runtime | Cloudflare Worker, Node server | Cloudflare Worker for chat and assets | Cheap global serving, static assets, no container needed for the public surface |
| Local answer model | hosted API, local weights | Local weights and memory scoring in `worker/engine.js` | Owned, inspectable, no request-time outbound model call |
| Page generation | hosted LLM, deterministic composer | Understand → plan → compose in `worker/templates.js` | Testable, offline, preserves page contracts and refusals |
| Coding agent | in-Worker agent, separate Node runtime | Separate Node `agent/` runtime | Needs filesystem, process execution, build tools, and verification |
| Browser automation | Worker, private Node service | Playwright in private `browser/` service | Worker cannot run Chromium; isolation contains generated code |
| Preview | same-origin page, sandboxed iframe | Opaque sandboxed iframe + postMessage bridge | Generated HTML cannot read workspace storage |
| Research/web | direct fetch, isolated browser | Separate research browser + sanitizer | Blocks SSRF and prompt-injection content before it reaches a model |
| Memory | vector DB service, SQLite file | SQLite `kiln_memory` with local vectors | Local, verified-only, no external database dependency |
| Project memory | chat history, Markdown brain | Vendored brain.md v0.3.0 under `skills/` | Repo-native, agent-agnostic, durable across sessions |
| Studio UI | plain JS, React | React/TypeScript built by Vite into `public/preview` | Componentized preview pane without changing the Worker |

## Open items

- Deploy and harden the private browser service (egress policy, token, exact origins).
- Expand page-plan evaluation beyond the current brief sets.
- Validate any future native integration of the brain files; the current use is development memory, not a Worker runtime feature.
