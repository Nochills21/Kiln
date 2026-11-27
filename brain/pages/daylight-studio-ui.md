---
id: daylight-studio-ui
title: Daylight studio UI system
category: decision
status: active
tags: [ui, design, frontend]
created: "2026-11-19T13:09:34"
updated: "2026-11-19T13:09:55"
---

<!-- compiled_truth -->
Kiln's app surface uses the approved Daylight studio visual system: near-white paper (#f8f8f4), near-black ink (#141518), one cobalt signal (#2547ff), self-hosted Archivo, 1px rules, flat transcript turns, black pill primary actions, and white side sheets. The old dark ember palette, Instrument Serif, all-caps mono labels, gradients, glows, and rounded card kit are retired from the app shell.

Boundaries: this is a visual/layout change, so chat streaming, page and app building, training, memory inspection, auth, and per-account local history keep their behavior. Generated pages and apps keep their own CSS; the shell tokens do not leak into sandboxed output. Dark mode is deferred. The design doc lives at docs/superpowers/specs/2026-11-19-daylight-studio-design.md.

Evidence: the full suite passed 157/157 after the shell rewrite; typecheck passed including browser and studio projects; browser review covered desktop, the training sheet, the inspector, the account popover, and the 390px layout.


## Timeline

- time: 2026-11-19T13:09:34
  kind: decision
  summary: "Created this page: Daylight studio UI system"
  source: "UI redesign conversation, 2026-11-19"
  affects: [daylight-studio-ui]

- time: 2026-11-19T13:09:53
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "UI redesign conversation, 2026-11-19"
  affects: [daylight-studio-ui]

- time: 2026-11-19T13:09:55
  kind: evidence
  summary: "Daylight studio shell implemented and the full suite passed 157/157; typecheck and desktop/mobile browser review passed."
  source: "npm run typecheck; npm test; preview review"
  affects: [daylight-studio-ui]
