---
id: page-builder-understand-plan-build
title: "Page builder understands, plans, then composes"
category: decision
status: active
tags: [page-builder, worker, planning]
created: "2026-11-18T10:16:08"
updated: "2026-11-25T16:55:16"
---

<!-- compiled_truth -->
## What was decided

The Worker page path is deterministic and runs in three explicit stages:

1. **Understand** — `understandBrief` reads the request, separates a page request from a writing or software request, extracts a business name, business kind, and requested sections, and returns a structured plan.
2. **Plan** — the plan carries a one-line summary, five ordered steps, page type, name, kind, and sections. `worker/index.js` streams it before the built-page message and exposes it as SSE meta.
3. **Compose** — `createTemplates.match` selects a taught page shape and fills it from the understanding: title, hero copy, navigation, section copy, accent, and HTML. The page object carries `plan.templateId`.

Names come from introductions such as `called`, `named`, `my name is`, `I run`, and `we are`; lowercase names are normalized. Kinds come from the same introductions, subject phrases, and first-person work verbs. Section aliases and natural content words supplement—but never replace—an explicit section list. Unsupported page types remain refused.

This is page-shape composition, not arbitrary application generation. The Node `agent/` runtime remains the path for repository-level coding and verification. See `[[local-first-answer-path]]` and `[[browser-service-boundary]]`.

## Alternatives considered

- **Exact prompt/template matching** — rejected because unseen but clear briefs were refused or assigned the wrong page.
- **Call a hosted model from the Worker** — rejected because the product contract forbids request-time outbound model calls and teacher keys stay outside the Worker.
- **Run the Node agent inside the Worker** — rejected because the Worker cannot run the filesystem, build tools, or a persistent process.

## Why

The user's goal was for Kiln to understand a prompt, plan actions, and then build, rather than look up whether the exact prompt was trained. A deterministic layer is testable offline, keeps refusals honest, and fits the owned/local model constraint.

## Blast radius

- `worker/templates.js` — understanding, planning, section parsing, page composition.
- `worker/index.js` — plan in the chat text and SSE meta.
- `tests/pages.test.mjs`, `tests/chat-route.test.mjs` — natural briefs, lowercase names, proper adjectives, refusals, plan structure.
- Unsupported page types still return no page. The general question engine remains separate.


## Timeline

- time: 2026-11-18T10:16:08
  kind: decision
  summary: "Created this page: Page builder understands, plans, then composes"
  source: "conversation: teach Kiln to understand unseen page briefs"
  affects: [page-builder-understand-plan-build]

- time: 2026-11-18T10:16:35
  kind: decision
  summary: Recorded the understand-plan-build layer and its scope
  source: "worker/templates.js, worker/index.js, tests/pages.test.mjs"
  affects: [page-builder-understand-plan-build]

- time: 2026-11-18T12:39:57
  kind: note
  summary: "Business-kind heads take the generic-website fallback only for site/website (for example bakery website); an untrained page type such as brand page or service page remains refused."
  source: "worker/templates.js, tests/pages.test.mjs"
  affects: [page-builder-understand-plan-build]

- time: 2026-11-25T16:13:45
  kind: decision
  summary: "Section copy is now written page copy instead of 'This section covers …' meta-description (tests updated); a build request with no matching page or app returns the capability list rather than the 'not trained' miss"
  source: "worker/templates.js sectionCopy, worker/behavior.js, tests/pages.test.mjs, 2026-11-25"
  affects: [page-builder-understand-plan-build]

- time: 2026-11-25T16:33:22
  kind: note
  summary: "The app-browser tests only pass on recent Chrome/Edge with --disable-site-isolation-trials: sandboxed srcdoc frames abort with 'Check failed: has_site_' in site_instance_impl.cc. Without it all 8 checks die at the first page.evaluate, which reads like a missing Playwright install but is not"
  source: "tests/apps-browser.test.mjs, 2026-11-25"
  affects: [page-builder-understand-plan-build]

- time: 2026-11-25T16:40:20
  kind: decision
  summary: "A landing page with no named sections now composes Features, About and Contact instead of About and Contact. The features section carries a 'Start a conversation' call to action whose href is computed from the contact section's real index, and composed pages render a labelled name/email/message form on their contact section. Taught templates are untouched: extras are emitted only when compose is true and only where a contact section exists, and pageDone now says the form is markup only"
  source: "worker/templates.js, worker/personality.js, tests/pages.test.mjs, 2026-11-25"
  affects: [page-builder-understand-plan-build]

- time: 2026-11-25T16:49:41
  kind: decision
  summary: "The contact form intercepts its own submit: preventDefault, an aria-live status saying nothing was sent and the text is still there to copy, and a disabled 'Not connected yet' button. The features CTA became a button that scrolls to the contact section and focuses the name field, because an in-page hash link blanks the sandboxed srcdoc preview"
  source: "worker/templates.js, tests/pages-browser.test.mjs, 2026-11-25"
  affects: [page-builder-understand-plan-build]

- time: 2026-11-25T16:55:16
  kind: decision
  summary: "The composed features section shows up to three short items taken verbatim from the brief's own offer clause ('offering espresso, pour-over and beans'), capitalised only; the paragraph stays as the fallback when the brief lists nothing usable (no trigger, fewer than three items, or section words). Items never introduce a word the brief did not write"
  source: "worker/templates.js, tests/pages.test.mjs, 2026-11-25"
  affects: [page-builder-understand-plan-build]
