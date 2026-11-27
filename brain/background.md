---
slug: background
title: Project background
role: project background
updated: "2026-11-18T10:15:50"
---

# Project background

## Why

Kiln is a small model and product that runs locally: a Cloudflare Worker answers chat from weights and page templates this repository owns, while heavier coding, browser verification, research, and teacher distillation run outside the request path.

The project exists so the answer path is inspectable and owned rather than a thin proxy to a hosted model. A prompt should be understood and planned, not merely matched against a remembered phrase.

## Goals

- Answer chat from Kiln's own local weights and behaviour rules, with no outbound model call at request time.
- Turn a page brief into complete, self-contained HTML and CSS, with the plan visible to the user.
- Support a coding loop that plans, executes, verifies, and heals real projects in the Node agent runtime.
- Keep browsers, SQLite, research keys, and teacher calls in a private Node service, never in the Worker.
- Keep the evaluation and training loop honest: offline teachers, held-out sets, and verified-only memory.

## Non-goals

- The Worker is not a general Node container. It does not run Playwright, Chromium, SQLite, or a background teacher.
- The page builder is not an arbitrary application generator; unsupported page types still refuse rather than invent markup.
- Teacher models are not called while a user waits for an answer.
- Generated code is not trusted until verification passes; previews are sandboxed.

## Target user

Someone who wants a small, owned model they can train, inspect, and run locally, and who wants page generation and coding help that stay understandable instead of disappearing into a hosted black box.
