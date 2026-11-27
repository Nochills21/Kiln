---
id: corpus-chat-and-build-domains
title: Corpus covers chat and web/app development
category: decision
status: active
tags: [corpus, domains, chat, web, app]
created: "2026-11-22T12:33:20"
updated: "2026-11-22T14:24:59"
---

<!-- compiled_truth -->
## What was decided

Kiln's 20,000-pair corpus is split across two product domains: general chat and everyday assistance, and website/web-application development. Growth is domain-aware rather than using one web-only teacher prompt.

- **Banks.** `model/topics-web.json` has 460 topics, `model/topics-app.json` has 140, and `model/topics-chat.json` has 450.
- **Contexts.** Web and app topics share `BUILD_CONTEXTS`: the original 24 web contexts plus 8 app contexts. Chat topics use the separate 24 `CHAT_CONTEXTS`.
- **Capacity.** The three banks provide 30,000 teaching instances. At the observed ~13 accepted pairs per covered instance, that is ample headroom for 20,000 pairs.
- **Routing.** `scripts/domains.mjs` owns the domain definitions, bank loading, instance keys, and classification. `scripts/grow-corpus.mjs` selects the matching system prompt and writes an explicit `domain` on every accepted pair.
- **Resume keys.** Web keeps its original `topic+context` keys so existing grower state stays valid. App keys are prefixed `app::` and chat keys `chat::`, so identical topic text cannot collide.
- **Verification.** `scripts/corpus-domains.mjs` validates the banks and reports the corpus mix. `scripts/verify-corpus-goal.mjs` independently applies the importer rules, rejects exact and Jaccard-0.8 prompt duplicates, and enforces the target plus a 30% minimum share for each domain.
- **Finalization.** `scripts/grow-daily.mjs` runs `train.mjs` and `embed-memory.mjs` when the corpus reaches the target, so the final pairs become searchable instead of remaining untrained text.

## Consequences

- The existing 3,919-pair corpus classified as 57.8% web/app and 42.2% chat using the build-vocabulary heuristic; pairs added after this decision carry an explicit domain.
- Free Workers AI measured 2.11 neurons per accepted pair at 32 pairs per request, so one daily allocation supports roughly 4,000-4,700 pairs. OpenRouter's free tier is exhausted and the account has no credits, so the full 20,000 takes multiple daily allocations unless credits are added.
- Serving 20,000 still needs the R2-backed index in [[corpus-scale-plan]]; the corpus can outgrow the in-bundle vector limit.

## Alternatives considered

- **Keep the web-only teacher prompt** — rejected: it cannot produce general chat pairs and would not satisfy the requested mix.
- **Separate chat and web corpora** — rejected: Kiln has one retrieval corpus and one eval; splitting would duplicate serving and training.
- **Enforce an exact 50/50 quota** — rejected: a 30% floor keeps both domains represented without starving either one when a bank's yield is temporarily lower.


## Timeline

- time: 2026-11-22T12:33:20
  kind: decision
  summary: "Created this page: Corpus covers chat and web/app development"
  source: "conversation: grow Kiln to 20,000 chat and website/app pairs"
  affects: [corpus-chat-and-build-domains]

- time: 2026-11-22T12:33:32
  kind: decision
  summary: Domain-aware growth added for chat and web/app banks
  source: "scripts/domains.mjs, scripts/grow-corpus.mjs, model/topics-*.json"
  affects: [corpus-chat-and-build-domains]

- time: 2026-11-22T12:45:32
  kind: evidence
  summary: "First mixed-domain run added 3,717 pairs: corpus 3,919 to 7,636; chat 35.9%, web/app 64.1%; no Jaccard-0.8 duplicates; eval 24/24 and 6/6; suite 287/287."
  source: "model/corpus.json, .kiln/grow-domains-2026-11-22.log, eval output"
  affects: [corpus-scale-plan]

- time: 2026-11-22T14:09:48
  kind: evidence
  summary: "Added 186 reviewed local pairs in two batches: 84 app (untouched app topics) and 102 web (untouched web topics), all accepted by the importer after 31 drafted pairs were dropped as exact or Jaccard-0.8 duplicates. Corpus 8,667 to 8,853; app 583 to 667, web 4,898 to 5,000; build share 64.0%, chat 36.0%."
  source: "model/lessons/local-app-02.json, model/lessons/local-web-04.json, scripts/grow-corpus.mjs, model/corpus.json"
  affects: [corpus-scale-plan]

- time: 2026-11-22T14:24:59
  kind: evidence
  summary: "Added 233 reviewed pairs in two batches weighted to the thinnest domain: 112 app from untouched app topics (app now 779, 8.6% of the corpus) and 121 web from untouched web topics (web now 5,121). Corpus 8,853 to 9,086; build 5,900 (64.9%), chat 3,186 (35.1%). 14 of 247 drafted pairs were dropped as exact or near duplicates before import."
  source: "model/lessons/local-app-03.json, model/lessons/local-web-05.json, model/corpus.json, docs/topic-coverage.md"
  affects: [corpus-scale-plan]
