---
slug: flow
title: Key flows
role: key flows
updated: "2026-11-18T10:15:51"
---

# Key flows

## End-to-end chat answer

```mermaid
sequenceDiagram
  participant U as User
  participant W as Worker
  participant B as Behaviour/page layer
  participant E as Local engine
  U->>W: POST /api/chat
  W->>B: page brief?
  alt page brief
    B-->>W: plan + composed HTML
  else question
    W->>E: score against local memories
    E-->>W: recalled answer or unknown
  end
  W-->>U: streamed text + meta
```

The page branch understands the brief first, returns a plan (summary, five steps, page type, name, kind, sections), then streams the built-page message. The question branch never leaves the Worker for an answer.

## Coding and healing flow

```mermaid
sequenceDiagram
  participant A as Node agent
  participant P as Planner
  participant V as Verify
  participant D as Debugger
  A->>P: brief + recalled verified patterns
  P-->>A: blueprint and ordered actions
  A->>V: execute and verify
  alt verification passes
    V-->>A: green
  else failure
    V-->>D: structured diagnostics
    D-->>A: patch
    A->>V: verify again (bounded attempts)
  end
```

A QA failure becomes diagnostics and enters the same heal loop. A green QA gate skips the debugger. After the second failure the failure queue is notified; only a verified proposal can later be stored in `kiln_memory`.

## Preview and fix flow

The browser renders a built page in an opaque sandboxed iframe. A dependency-free bridge reports console errors, runtime exceptions, network errors, route changes, and DOM readiness. “Fix with Kiln” posts the exact error, stack, route, and preview URL to the Worker's same-origin proxy, which forwards it to the private browser service. The user is never blocked while the service works.

## Project memory flow

At task start a coding agent runs `brain list-pages` and reads the relevant root page or decision page. When a durable decision settles, it writes through the `brain` CLI. Pure implementation detail stays in code and commits; the brain holds rationale, constraints, and context that would otherwise be lost between sessions.
