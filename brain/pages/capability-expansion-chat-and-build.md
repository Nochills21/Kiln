---
id: capability-expansion-chat-and-build
title: "Capability expansion: local tools, custom pages and data apps"
category: decision
status: active
tags: [chat, builder, pages, apps, local]
created: "2026-11-21T15:19:54"
updated: "2026-11-21T15:19:57"
---

<!-- compiled_truth -->
## What was decided

Kiln's deterministic capability layer was widened without adding a request-time model:

- **Chat tools.** `worker/tools.js` answers arithmetic, percentage, common unit-conversion and word-count requests exactly, without `eval`, a model, or the network. `worker/index.js` gives these replies `mode: computed`, `via: tool`; `worker/thinking.js` exposes the `local-tool` route. Exact user-authored persona examples still win.
- **Custom content pages.** A page type with no taught template (FAQ, team, services, brand and similar) is composed as a `custom` page using the landing stylesheet. It keeps the page type and requested sections instead of being refused or relabelled as a landing page. Writing and software briefs are still not pages.
- **Generic data apps.** Requests for collection-shaped tools (inventory, CRM, bookings, reading list, job applications, recipes, workouts, projects, or a generic tracker/dashboard) build a self-contained data app with an add form, list, totals for numeric fields and delete controls. Explicit fields such as "item, quantity and price" are honoured; otherwise the kind supplies sensible defaults.
- **Existing named tools remain first.** Task list, notes, calculator, timer, expense tracker and habit tracker keep their purpose-built controls. Pages still win over apps so "a website for my app" stays a page.
- **Boundary.** Games, invoices, login/onboarding flows and other unsupported software still return a clarification or honest miss. This is a broader deterministic builder, not a claim that any software artifact can be generated; that requires a generative engine and a different architecture.

## Consequences

- Custom pages are composed, not recalled: no filler taught body is copied into a brief-specific page.
- Generic data apps use browser-native controls and textContent for user values; the generated inventory app is exercised in the sandboxed browser test.
- Numeric fields get a running total; money fields use two decimals.
- `createApps().size` now reports 15 shapes (6 named + 8 collection kinds + 1 generic collection), and the public status/count fallbacks reflect that.
- The capability line and app-clarification copy describe the wider builder surface.


## Timeline

- time: 2026-11-21T15:19:54
  kind: decision
  summary: "Created this page: Capability expansion: local tools, custom pages and data apps"
  source: "conversation: give Kiln full chat and website/app building capabilities"
  affects: [capability-expansion-chat-and-build]

- time: 2026-11-21T15:19:57
  kind: decision
  summary: "Recorded the local tool layer, custom content-page fallback and generic data-app builder"
  source: "worker/tools.js, worker/templates.js, worker/apps.js, tests"
  affects: [capability-expansion-chat-and-build]
