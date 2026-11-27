---
id: knowledge-agent-skill
title: Knowledge Agent skill and its claude-mem dependency
category: reference
status: active
tags: [knowledge-agent, claude-mem, skills, tooling]
created: "2026-11-18T10:20:25"
updated: "2026-11-18T10:20:25"
---

<!-- compiled_truth -->
## What it is

`knowledge-agent` is an account skill for building focused AI knowledge bases from **claude-mem observations**. Its workflow is:

1. `build_corpus` — filter observations by project, type, concepts, files, semantic query, or date.
2. `prime_corpus` — load the corpus into a conversational session.
3. `query_corpus` — ask questions against that corpus; follow-ups keep context.
4. `list_corpora`, `rebuild_corpus`, `reprime_corpus` — manage and refresh the sessions.

The skill is a workflow over an observation store, not a new model or a replacement for `brain/`.

## Current status

The skill text is available through `cloud_read_skill`, but its required tools are **not connected in this workspace**. `search_mcp_tools` exposes only the local `cloudflare` and `supabase` servers; it has no `build_corpus`, `prime_corpus`, `query_corpus`, or `list_corpora` tools. A project search also found no claude-mem observation store.

Therefore the skill cannot build, prime, or query a corpus yet. No corpus was invented from unrelated project files.

## Why it is useful

A knowledge agent answers from a focused historical corpus, while `brain/` holds deliberately curated, durable decisions. They complement each other:

- **Brain** — slow-moving rationale, constraints, architecture, and decisions.
- **Knowledge agent** — broad recall over many observations, useful for patterns such as page-builder history, browser-service security fixes, or Worker/model training experiments.

Good first corpora once the store is connected: `kiln-page-builder`, `kiln-browser-security`, and `kiln-worker-model`.

## Next step

Connect the claude-mem MCP server or export its observations into a location this workspace can query. Then build a narrow corpus (not "everything"), prime it once, and ask questions. Rebuild and reprime after new observations arrive.


## Timeline

- time: 2026-11-18T10:20:25
  kind: decision
  summary: "Created this page: Knowledge Agent skill and its claude-mem dependency"
  source: user-supplied skill and MCP inspection
  affects: [knowledge-agent-skill]

- time: 2026-11-18T10:20:25
  kind: decision
  summary: Recorded what the skill does and why it cannot run yet
  source: "cloud_read_skill, search_mcp_tools, project search"
  affects: [knowledge-agent-skill]
