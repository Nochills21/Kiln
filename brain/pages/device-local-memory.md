---
id: device-local-memory
title: Device-local durable memory
category: decision
status: active
tags: [memory, local-first, research]
created: "2026-11-21T14:13:43"
updated: "2026-11-21T15:51:50"
---

<!-- compiled_truth -->
## What was decided

Kiln keeps a separate, per-device memory for durable facts and research findings. It is not chat history, not the trained corpus, and never a server-side profile.

- Storage is browser `localStorage` under `kiln.memory.v1:guest` or `kiln.memory.v1:acct:<sub>`, mirroring the account boundary used for chats.
- Facts are captured from explicit “remember…” commands and durable personal statements (“my name is”, “call me”, “I prefer”). Research findings are captured after a successful opt-in web research answer, with sources.
- Only a few relevant memories travel to the same-origin `/api/chat` request as `deviceMemory` documents. The Worker caps them at 4, tags them `teacher: this device`, and scores them through the existing local engine. Nothing is persisted server-side.
- Device memory outranks same-query automatic research when the user curated the fact; personal questions are not saved as web research findings.
- Replies answered from device memory are not copied into learned model examples or the opt-in shared-learning pool. This keeps “clear” meaningful and keeps device memory out of training.
- `/memories` provides search, add, delete one, and clear all. The studio shows the current count and labels recalled replies; settings export includes the memory bucket.

## Rationale

A local model that forgets every durable fact between chats is not useful for ongoing work, but silently training personal facts into shared weights would make them hard to inspect and remove. A separate bucket gives recall across chats while preserving local ownership, account isolation, and a visible clear action.

## Boundaries

- Device memory is per browser and account; it does not follow the user to another device.
- Memory is not a secret store. The UI says so; users should not put credentials in it.
- Normal chat summaries stay in chat history. Clearing memory leaves chats and trained models untouched, and the Memory page says so.
- Research capture is opt-in with web research; automatic local misses may still reach the private research service, but only findings from that path are stored locally.

See [[local-first-answer-path]], [[per-account-device-local-history]], and [[browser-service-boundary]].


## Timeline

- time: 2026-11-21T14:13:43
  kind: decision
  summary: "Created this page: Device-local durable memory"
  source: "User request; implemented and verified in the local worker"
  affects: [device-local-memory]

- time: 2026-11-21T14:13:55
  kind: decision
  summary: Established device-local durable memory for facts and research findings
  source: "public/device-memory.js, worker/index.js, worker/engine.js, public/app.js, tests"
  affects: [device-local-memory]

- time: 2026-11-21T14:14:00
  kind: evidence
  summary: "Verified 8 device-memory tests and 45 chat-route tests; browser-tested add, reload persistence, search, delete, clear, studio recall, count strip, and settings export. Fixed a missing contentSeq 500 and contraction matching for device facts."
  source: "node --test tests/device-memory.test.mjs tests/chat-route.test.mjs; http://127.0.0.1:8788/memories and /app"
  affects: [local-first-answer-path, per-account-device-local-history]

- time: 2026-11-21T15:51:50
  kind: evidence
  summary: "Curated facts keep kind=fact across memoryDocs -> /api/chat validation -> deviceDocs; an accepted device fact now beats a same-query research finding before reranking. The route test uses a paraphrased fact prompt and an exact research prompt."
  source: "public/device-memory.js, worker/index.js, worker/engine.js, tests/chat-route.test.mjs, tests/device-memory.test.mjs"
  affects: [device-local-memory, local-first-answer-path]
