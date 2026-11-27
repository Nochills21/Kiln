---
id: studio-floor-landing-page
title: Kiln landing page uses the ronasit.com visual language
category: decision
status: active
tags: [ui, landing, marketing, design]
created: "2026-11-19T23:15:16"
updated: "2026-11-21T13:00:05"
---

<!-- compiled_truth -->
The marketing site is served at `/`; the Worker maps `/` to `/landing.html` and `/app` to the app shell, so the sign-in gate is only reached by opening the app. `run_worker_first` is enabled because static assets would otherwise answer `/` with the app's `index.html` before the Worker route runs. The landing page remains a plain static asset in `./public` with no build step and no app-shell CSS shared with it. It uses the visual language measured from ronasit.com's shipped CSS: ink `#03030f`, electric blue `#26a0f8` as a field colour, peach `#ffcf82` for the build band, white ground, 24-40px radii, and self-hosted Manrope 400-800 at `clamp(54px, 10vw, 132px)` for the hero. Blue is never used as text on white (2.83:1); links and marks use `#0a63ad` (6.31:1). The page has no gradients, shadows, backdrop filters, stock photography, or icon set.

Deliberate split: the app shell is still [[daylight-studio-ui]] (paper `#f8f8f4`, cobalt `#2547ff`, Archivo), so the landing page and the product do not share a palette today. The proposed follow-up `docs/superpowers/specs/2026-11-19-studio-floor-design.md` would move the shell onto the landing palette, but it was written after the user rejected Daylight studio as bland and was never approved or implemented. Do not assume the app matches the landing page.

Every number on the page is read from the repository, not invented: 1,197 training pairs and a 1,670-word vocabulary come from `model/weights.js`, and "no teacher called at request time" matches the documented answer path. The only imagery is a real transcript pair from the weight set; the `bakery-*.png` screenshots are not used because their copy is template placeholder text and they carry a Freebuff badge. Content is indexed 01 Chat, 02 Build, 03 Teach to match the three-word hero, which is also the page's navigation.

Evidence: `npm run typecheck` exit 0; `node --test tests/auth.test.mjs tests/chat-route.test.mjs` 51/51; live at `http://localhost:8788`, `/` returns the 7-section landing with three `/app` links and no auth gate, `/app` returns the app shell with the gate, and `/landing.css` plus the Manrope font return 200.


## Timeline

- time: 2026-11-19T23:15:16
  kind: decision
  summary: "Created this page: Kiln landing page uses the ronasit.com visual language"
  source: created via brain create-page
  affects: [studio-floor-landing-page]

- time: 2026-11-19T23:15:39
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "Landing page build, 2026-11-19"
  affects: [studio-floor-landing-page]

- time: 2026-11-19T23:15:40
  kind: evidence
  summary: "Landing page built and verified: gates G1-G6, 157/157 tests, browser review at 1440/1024/390 with no overflow."
  source: "npm run typecheck; npm test; preview review"
  affects: [studio-floor-landing-page]

- time: 2026-11-21T13:00:05
  kind: decision
  summary: "Moved the landing page to / and the gated app to /app; enabled run_worker_first so the Worker's routing is not bypassed by static assets."
  source: "worker/index.js, wrangler.jsonc, public/landing.html"
  affects: [studio-floor-landing-page]

- time: 2026-11-21T13:00:05
  kind: reversal
  summary: "Overturned the previous /landing.html-only decision: / now serves the site through the Worker, /app serves the gated app, and run_worker_first prevents the asset layer from bypassing the route."
  source: "worker/index.js, wrangler.jsonc, tests/chat-route.test.mjs"
  affects: [studio-floor-landing-page]
