# Gates: Kiln 20,000 chat and web/app pairs

OWNS: model/topics-web.json, model/topics-app.json, model/topics-chat.json, model/lessons/local-*.json, scripts/domains.mjs, scripts/topic-contexts.mjs, scripts/topic-coverage.mjs, scripts/corpus-domains.mjs, scripts/verify-corpus-goal.mjs, scripts/check-provenance.mjs, scripts/grow-corpus.mjs, scripts/grow-all.mjs, scripts/grow-daily.mjs, tests/grow-domains.test.mjs, docs/topic-coverage.md, package.json, GATES.md

Scope: grow `model/corpus.json` to 20,000 valid pairs split across general chat and website/application development, with domain-aware generation, an independently verified mix, rebuilt model artifacts, and a daily runner that continues past the free quota.

- [x] G1: the topic banks are valid and carry at least 20,000 unique teaching instances
  CHECK: node scripts/corpus-domains.mjs --check-banks 20000
  EXPECT: bank verification passed
  EVIDENCE: 2026-11-22 printed `bank verification passed: web 460 topics x 32 = 14720, app 140 topics x 32 = 4480, chat 450 topics x 24 = 10800; 30000 instances for target 20000.` exit 0.

- [x] G2: chat, app, and web topics reach the matching teacher prompt and store unambiguous resume keys
  CHECK: node --test tests/grow-domains.test.mjs
  EXPECT: pass 3
  EVIDENCE: 2026-11-22 `node --test tests/grow-domains.test.mjs` passed 3/3: chat prompt and `chat::` keys, app prompt and `app::` keys, web unprefixed keys plus a second domain appending to the same corpus.

- [ ] G3: the corpus holds 20,000 valid pairs with at least 30% chat and 30% web/app
  CHECK: node scripts/verify-corpus-goal.mjs --target 20000 --min-domain-share 0.3
  EXPECT: corpus goal passed
  EVIDENCE: UNMET 2026-11-22. At 9,086 pairs, the independent verifier passes schema, exact/near-duplicate, and domain-share checks (chat 3,186 = 35.1%, web/app 5,900 = 64.9%) and fails only `corpus has 9086 pairs; target is 20000`; 10,914 pairs remain. This turn added 233 reviewed pairs in two batches: 112 app (`local-app-03.json`, thinnest domain first) and 121 web (`local-web-05.json`, untouched web topics), all accepted; 14 other drafted pairs were exact or Jaccard-0.8 duplicates of existing prompts and were dropped before import. Earlier the same day: 186 pairs, then 1,031. Both free teacher sources remain exhausted for the 2026-11-22 UTC day: Workers AI spent 10,204.4 of 10,000 neurons and OpenRouter returns 429 free-models-per-day with 0 credits. The connected Cloudflare integration account is the same account id, so it offers no second allocation, and the local Qwen model is still rejected as a teacher. The running daily runner (pid 21252) is scheduled for 2026-11-23T00:05:00Z. This is not a completed 20,000-pair claim.

- [x] G4: the changed sources typecheck and the full suite passes
  CHECK: npm run typecheck && npm test
  EXPECT: fail 0
  EVIDENCE: 2026-11-22 on the final 9,086-pair corpus, `npm run typecheck && npm test` exit 0: typecheck passed, including the new `scripts/check-provenance.mjs`, and `pass 299, fail 0`. All eighteen lesson files, including the two new local batches, pass the existing lesson validator.

- [x] G5: the current corpus retrains, re-embeds, and holds the eval gate
  CHECK: npm run train && node scripts/embed-memory.mjs && npm run eval
  EXPECT: out-of-domain 6/6
  EVIDENCE: 2026-11-22 after the final 9,086-pair import: `npm run train`, `node scripts/embed-memory.mjs`, and `npm run eval` all exit 0. Train reports 9,086 pairs, 3,772 taught phrasings, 623 aliases, 25 cards, 3,756 vocabulary items, 3,739 KB weights; embed reports 9,086 memories, 21,944 phrasings, 11,459 KB vectors; eval 24/24 in-domain, 6/6 out-of-domain, 30/30 overall.

- [x] G6: the generated coverage report reconciles with the corpus domain mix
  CHECK: node scripts/topic-coverage.mjs --out docs/topic-coverage.md && node scripts/corpus-domains.mjs --check-report
  EXPECT: coverage verification passed
  EVIDENCE: 2026-11-22 exit 0 after the 9,086-pair regeneration: 9,086 pairs, 5,839 grower-recorded, 2,205 authored matches, 1,042 remainder, 5,900 web/app, 3,186 chat; report marker matched the corpus.

- [x] G7: the brain records the domain-mix decision and its links resolve
  CHECK: npm run brain -- lint-links
  EXPECT: lint-links: OK
  EVIDENCE: 2026-11-22 after the final `corpus-scale-plan` update, `node skills/brain-page/bin/brain.mjs lint-links` printed `lint-links: OK (39 pages, 6 root pages scanned, no broken links)`.

- [x] G8: the daily runner is alive and scheduled to resume at the next quota reset
  CHECK: node -e "const fs=require('fs');const pid=Number(fs.readFileSync('.kiln/grow-daily.lock','utf8').trim());process.kill(pid,0);const s=JSON.parse(fs.readFileSync('.kiln/grow-daily.json','utf8'));if(!s.nextWakeAt)throw new Error('no next wake');console.log('runner alive pid '+pid+' next wake '+s.nextWakeAt)"
  EXPECT: runner alive pid
  EVIDENCE: 2026-11-22 after the 9,086-pair import the recorded state was reconciled to the corpus: alive pid 21252, state `corpus 9086`, `target 20000`, `nextWakeAt 2026-11-23T00:05:00.001Z`. Its last pass logged Workers AI and OpenRouter both at quota; the next pass reads `model/corpus.json` directly, so the count it reports at 00:05Z will be the live one.

- [x] G9: no corpus pair claims editor authorship unless its answer matches a reviewed lesson exactly
  CHECK: node scripts/check-provenance.mjs
  EXPECT: provenance OK
  EVIDENCE: 2026-11-22 at 9,086 pairs, `node scripts/check-provenance.mjs` exit 0 printed `provenance OK: 9086 pairs, 1450 editor pairs match a reviewed lesson file, 7 in-session pairs labelled separately, no duplicate prompts`. The 7 pairs that previously claimed `human authored` without a matching lesson answer now carry `Kiln editor / in-session authored`, matching what the pre-import backup at `.kiln/backups/pre-local-lesson-2/corpus.json` recorded for that group; a pre-fix backup sits at `.kiln/backups/pre-provenance-fix/corpus.json`.
