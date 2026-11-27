---
slug: architecture
title: System architecture
role: system architecture
updated: "2026-11-22T16:03:58"
---

# System architecture

## Overview

Kiln has four cooperating runtimes:

1. **Cloudflare Worker** — `worker/index.js` serves the chat API and static assets. It contains the local answer engine, the deterministic page builder, and the same-origin `/api/fix` proxy. It has no browser, SQLite, or teacher keys.
2. **Local model and page layer** — `worker/engine.js` scores a prompt against trained memories; `worker/templates.js` understands a page brief, produces a plan, and composes one of the taught page shapes.
3. **Node agent with a cognitive runtime** — `agent/` perceives a brief, routes effort, grounds itself in the workspace, plans, applies surgical patches, verifies, heals or re-plans, and synthesizes an honest report. `agent/brain/` owns the state machine, routing, workspace index, context budget, verified-lesson memory, loop guard, acceptance checks and synthesis. It is run by developers, not by the Worker. See [[agent-cognitive-runtime]].
4. **Private browser service** — `browser/` owns Playwright/Chromium, QA, internet research, SQLite `kiln_memory`, and offline teacher distillation. The Worker reaches it only through its private URL and optional bearer token.

The development brain in `brain/` is project memory for coding agents. It is Markdown plus the zero-dependency CLI in `skills/brain-page`; it is not a runtime dependency of Kiln.

## Module graph

```mermaid
flowchart TB
  Browser[User browser] -->|/api/chat| Worker[Cloudflare Worker]
  Worker --> Engine[local engine + weights]
  Worker --> Pages[understand / plan / compose]
  Worker -->|/api/fix proxy| Service[Private Node browser service]
  Browser --> Preview[Studio preview pane]
  Preview -->|sandboxed iframe| Generated[Generated page]
  Agent[Node agent] --> Cognition[Cognitive runtime]
  Cognition --> Perceive[perceive / route]
  Cognition --> Ground[workspace index + context budget]
  Cognition --> Planning[plan / execute]
  Cognition --> Verify[verify + acceptance + runtime probe]
  Cognition --> Lessons[(verified lessons JSONL)]
  Verify -->|failure| Heal[bounded heal / re-plan]
  Verify -->|green| Speak[synthesis]
  Verify -->|QA opt-in| Service
  Service --> QA[Playwright QA]
  Service --> Research[research + sanitizer]
  Service --> KMemory[(kiln_memory SQLite)]
  Teachers[Offline teachers] -->|verified only| KMemory
  KMemory --> Agent
  DevBrain[brain/ Markdown memory] --> Agent
```

## Agent cognitive loop

`agent/brain/machine.mjs` is the authority for phase order:

```mermaid
stateDiagram-v2
  [*] --> perceive
  perceive --> route
  route --> recall
  recall --> plan
  plan --> execute
  execute --> verify
  verify --> heal: red
  heal --> verify
  verify --> plan: stuck, re-plan budget left
  verify --> synthesize: green or exhausted
  synthesize --> done
  synthesize --> failed
```

- Routing is a pure function of perception and adapter capabilities; attempts and replans are fixed at run start.
- A blueprint is checked against the real workspace before any edit; impossible paths are repaired once or rejected.
- Verification is layered: project stages (typecheck, build, headless runtime probe), plan conformance, export-regression and relative-import checks, then optional browser QA through the private service.
- Only a fix that passed verification is written to `.kiln/brain/lessons.jsonl`; a newer verified fix supersedes the older belief for the same signature.

## Constraints

- Worker request time must not call a teacher API or launch a browser.
- `worker/` must not import `browser/` or `public/`; it must not import `agent/` either.
- `agent/brain/` is Node tooling and never enters the Worker bundle.
- Preview iframes keep the opaque sandbox: `allow-scripts allow-forms allow-modals allow-popups`, never `allow-same-origin`.
- QA and research browsers use separate Chromium processes and contexts; research blocks private, loopback, metadata, credential, and non-HTTP destinations.
- Only externally verified fixes enter `kiln_memory`; unverified proposals are rejected.
- Agent runtime state is additive local JSONL under `.kiln/`; no D1 schema migration is involved.
- `brain/` is written only through the `brain` CLI, never hand-edited.
