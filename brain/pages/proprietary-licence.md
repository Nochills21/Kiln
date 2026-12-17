---
id: proprietary-licence
title: "Kiln code is proprietary (all rights reserved)"
category: decision
status: active
tags: [licence, legal]
created: "2026-12-17T14:28:59"
updated: "2026-12-17T14:28:59"
---

<!-- compiled_truth -->
Kiln will ship inside the owner's own operating system and as a desktop app with its own model, so the code is proprietary: `LICENSE` states all rights reserved, and `package.json` declares `UNLICENSED` (the desktop package already did).

- Chosen because it keeps every option open: an open licence can be granted later, but a published open licence cannot be withdrawn for code already released.
- Third-party parts keep their own licences (vendored `skills/` Apache 2.0, `kiln-convio-research/skills/*`, OFL fonts, dependencies). Any Kiln model release must carry the base model's and datasets' licence texts and notices.


## Timeline

- time: 2026-12-17T14:28:59
  kind: decision
  summary: "Created this page: Kiln code is proprietary (all rights reserved)"
  source: owner delegated decision 2026-12-17
  affects: [proprietary-licence]

- time: 2026-12-17T14:28:59
  kind: decision
  summary: "Repo licensed all-rights-reserved; can be opened later"
  source: owner delegated decision 2026-12-17
  affects: [proprietary-licence]
