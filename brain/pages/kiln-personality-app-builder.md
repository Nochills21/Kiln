---
id: kiln-personality-app-builder
title: Kiln has a personality and builds small apps
category: decision
status: active
tags: [personality, app-builder, worker]
created: "2026-11-19T10:10:37"
updated: "2026-11-25T16:33:15"
---

<!-- compiled_truth -->
## What was decided

Kiln has one explicit personality, defined in `worker/personality.js` and used by every reply that is product behavior rather than trained recall.

- Name and role: Kiln-1, a small local model that chats, writes, and builds.
- Traits: curious, direct, practical, honest about limits.
- Voice: start with the answer, plain English, no hype or exclamation marks, plan before building, admit a miss plainly.
- The module owns the greeting, thanks, identity, capability, AI-identity, model-switch, no-echo, clarify and miss lines, plus the page and app handoff sentences.
- `worker/behavior.js` uses the conversational lines; `worker/engine.js` uses the miss line; `worker/index.js` uses the build handoff lines. No teacher is called at request time.

Kiln builds two kinds of artifact:

1. **Pages** stay deterministic and template-based in `worker/templates.js` (landing, portfolio, restaurant, pricing, contact, product, blog, 404, navbar/hero, footer). Page briefs and their eval are unchanged.
2. **Apps** are a separate path in `worker/apps.js`: task list, notes, calculator, timer, expense tracker and habit tracker. Each app is one self-contained HTML file with inline CSS and vanilla JavaScript, no outside files, no network, and no account. It runs in the existing sandboxed preview (`allow-scripts allow-forms allow-modals allow-popups`, never `allow-same-origin`).

Pages win over apps in `/api/chat` so "a website for my app" stays a website. A generic "build me an app" asks which app instead of inventing one. Unknown app shapes (mobile onboarding, card game, PDF invoice generator) remain refused.

The product surface now presents the personality: the empty state reads "Talk it through. Build the thing.", suggestions include an app brief, `/api/status` exposes `personality` and `apps`, and the transcript labels app replies as `built · app`.

## Alternatives considered

- **Give the memory engine a generative persona prompt** — rejected: the engine is retrieval, and rewriting recalled answers would weaken the honest trained-answer contract and the eval.
- **Add apps as page templates** — rejected: pages carry sections and are graded by the brief eval; an app has controls, state and behavior. A separate module keeps both paths honest.
- **Load an app framework or external script** — rejected: the Worker and preview stay self-contained; inline vanilla JavaScript is enough for these shapes.

## Why

The user asked for a chatbot with a personality that also builds websites and apps. A single voice module keeps the character consistent across chat, misses and handoffs, while a separate app builder adds working tools without turning every page brief into a scripted page.

## Blast radius

- `worker/personality.js` — new source of truth for voice and handoffs.
- `worker/apps.js` — six app shapes and their matcher.
- `worker/behavior.js` — conversational rules now use personality lines.
- `worker/engine.js` — the unknown reply uses the personality miss line.
- `worker/index.js` — app routing, app handoff, richer `/api/status`.
- `worker/thinking.js` — visible `app-builder` route.
- `public/index.html`, `public/app.js`, `public/styles.css` — surface, suggestions, app label, script-enabled sandbox.
- `tests/apps.test.mjs`, `tests/personality.test.mjs`, `tests/chat-route.test.mjs`, `tests/thinking.test.mjs` — coverage.


## Timeline

- time: 2026-11-19T10:10:37
  kind: decision
  summary: "Created this page: Kiln has a personality and builds small apps"
  source: "conversation: give Kiln a personality, websites and apps"
  affects: [kiln-personality-app-builder]

- time: 2026-11-19T10:10:38
  kind: decision
  summary: "Kiln's voice lives in worker/personality.js and its app path lives in worker/apps.js, separate from the page templates."
  source: "worker/personality.js, worker/apps.js, worker/index.js"
  affects: [kiln-personality-app-builder]

- time: 2026-11-19T10:10:38
  kind: evidence
  summary: "Verification: 128/128 tests, typecheck green, eval 30/30, page briefs 12/12 and 16/16 with every out-of-domain brief refused; live server at 127.0.0.1:8788 returned the task app with plan route app-builder and the new greeting."
  source: "npm test, npm run typecheck, npm run eval, npm run eval:briefs, /api/chat smoke test"
  affects: [kiln-personality-app-builder]

- time: 2026-11-19T11:29:59
  kind: note
  summary: "Generated app controls are now exercised in the real sandboxed browser; the notes long-text bug is fixed. See generated-app-browser-verification."
  source: "tests/apps-browser.test.mjs, worker/apps.js"
  affects: [kiln-personality-app-builder, generated-app-browser-verification]

- time: 2026-11-21T10:36:22
  kind: decision
  summary: "Suggestion citations are links inside a role=button div, not a button; citation clicks open the source and never send the suggestion"
  source: session 2026-11-21
  affects: [kiln-personality-app-builder]

- time: 2026-11-21T14:38:37
  kind: decision
  summary: "Composed local recall now uses the personality copy layer (recallOpener/recallTransition); facts stay verbatim. See composed-recall-voice."
  source: "worker/personality.js, worker/synthesis.js, tests/copy.test.mjs"
  affects: [composed-recall-voice, grounded-synthesis-and-web-fallback]

- time: 2026-11-25T16:33:15
  kind: decision
  summary: "Chat/messaging is now a seventh app shape (id chat, default title Messages): three seeded conversations, per-thread send, empty message ignored, Enter sends, aria-pressed picker. The generic-name filter had to learn ui/chat/dm or 'build a chat UI' titled the app 'UI'"
  source: "worker/apps.js, tests/apps.test.mjs, tests/apps-browser.test.mjs, 2026-11-25"
  affects: [kiln-personality-app-builder]
