---
id: project-brain-toolkit
title: Project Brain toolkit for development memory
category: reference
status: active
tags: [brain, tooling, documentation]
created: "2026-11-18T10:16:08"
updated: "2026-11-18T10:17:41"
---

<!-- compiled_truth -->
## What it is

The attached `brain-install.js` is the self-contained installer for **brain.md v0.3.0** by MindMux: an Apache-2.0, zero-dependency toolkit for persistent project memory. A brain is plain Markdown under `brain/`, with six root pages and decision/concept/reference pages. Every read and write goes through the bundled `brain` CLI.

It is **not** a model, a runtime brain for Kiln's chat, or a replacement for `worker/engine.js`. It is memory for coding agents working on this repository.

## How it was installed

The raw installer writes its own root `package.json`, `README.md`, `LICENSE`, `bin/`, `skills/`, `BRAIN.md`, and `brain/`; running it blindly would have overwritten Kiln's package metadata. It was first run in a throwaway directory, then the toolkit source was vendored selectively:

- `skills/` — the four skills and the zero-dependency CLI (`skills/brain-page/bin/brain.mjs`)
- `skills/LICENSE` — Apache-2.0 notice
- `BRAIN.md` — the project protocol
- `brain/` — root pages and decision/reference pages
- `AGENTS.md` — the wired agent block plus a local-path note
- `package.json` — a `brain` script; no package metadata overwrite

## How to use it

From the project root:

```bash
npm run brain -- list-pages
npm run brain -- read-root architecture
npm run brain -- read-page page-builder-understand-plan-build
npm run brain -- create-page --id <id> --category decision --title "..."
npm run brain -- update-truth --id <id> --summary "..."   # body on stdin
npm run brain -- reindex && npm run brain -- lint-links
```

Read `BRAIN.md` before changing pages. Never hand-edit `brain/`; the CLI guarantees frontmatter and appends a timeline entry whenever understanding changes.

## Current state

The brain is seeded with Kiln's background, architecture, request flows, stack, feature map, roadmap, and four durable decision/reference pages. It is development memory only; the Worker does not read it at runtime. A future runtime integration would be a separate decision and would need a Worker-compatible storage/read path.


## Timeline

- time: 2026-11-18T10:16:08
  kind: decision
  summary: "Created this page: Project Brain toolkit for development memory"
  source: "brain-install (1).js from the user"
  affects: [project-brain-toolkit]

- time: 2026-11-18T10:16:36
  kind: decision
  summary: "Documented the vendored brain toolkit, its safe install, and its limits"
  source: "brain-install (1).js, skills/BRAIN.md, brain/ root pages"
  affects: [project-brain-toolkit]

- time: 2026-11-18T10:17:41
  kind: decision
  summary: Restored the complete toolkit page after a truncated write
  source: "brain-install (1).js, skills/BRAIN.md, brain/ root pages"
  affects: [project-brain-toolkit]
