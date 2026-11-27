---
id: package-rules-telemetry
title: "Package guard, project rules and pipeline telemetry"
category: decision
status: active
tags: [security, memory, telemetry, orchestration]
created: "2026-11-23T14:59:50"
updated: "2026-11-23T15:03:45"
---

<!-- compiled_truth -->
## What was decided

Three local-first hardening modules now share the existing core runtime + declarations + typed-facade pattern:

- `src/core/security/package-guard.mjs` (`PackageInstallGuard`) parses `npm i|install`, `pnpm add|i|install`, `yarn add` and `bun add|i|install` commands, including `-D`/`--save-dev`, `-E`/`--save-exact`, `--workspace`, registry flags and scoped/versioned specs. It skips packages already satisfied in `package.json` unless the request is a major bump. New packages are checked against `registry.npmjs.org` and `api.npmjs.org/downloads/point/last-week` with a 5-second timeout and session caches. The result keeps the public `PackageAuditResult` shape (`packageName`, `requestedVersion`, `decision`, `reasons`, optional `latestVersion`, `weeklyDownloads`, `createdDaysAgo`, `typosquatTarget`, `peerWarnings`). Likely typosquats, missing packages, global installs and registry/network failures fail closed as `block`; old, low-download, deprecated or peer-conflicting packages become `warn_confirm` or `block`. The guard never installs anything.
- `src/core/memory/project-rules.mjs` (`ProjectRulesMemory`) distills recurring user corrections and auditor-verified fixes into `.kiln/rules.md`. The file is plain Markdown with one bullet per rule and metadata embedded at the end of the bullet, so the escalation circuit breaker can read it without knowing this module. Rules dedupe by normalized rule + mistake, increment `seen`, preserve the strongest source (`user` over `auditor` over `verifier`), cap the file, and expose relevant/prompt text for planning.
- `src/core/telemetry/pipeline-store.mjs` (`PipelineTelemetryStore`) appends per-task JSONL under `.kiln/telemetry/pipeline.jsonl`, bounded to a maximum record count. Records normalize cost, input/output tokens, cache hits/misses, duration, QA score/status, success, files, tags, prompt/completion and messages. `summary()` reports totals, average cost, cache hit rate, QA pass rate and per-phase breakdowns; `exportJSONL()` writes OpenAI-style chat trajectories after scrubbing API keys, tokens, emails, private keys and home-directory usernames. Secrets are scrubbed before persistence as well as export.

## Constraints

- The package guard is a preflight decision API, not a shell sandbox. The repository has no generic model shell executor to wrap; callers must audit an install command before running it. `install_packages` actions only return package names and do not install.
- Registry verification failures are decisions, not exceptions: a timeout or non-OK response returns `block` with a reason. Local/alias specs are skipped.
- `.kiln/rules.md` must stay breaker-compatible: every non-heading, non-blank line is a rule bullet; no HTML metadata comments.
- Telemetry records contain prompts/completions for training export, so scrubbing is mandatory and bounded. `.kiln/` is runtime state, not project source.
- The two existing `tests/model.test.mjs` corpus-weight assertions (`9086 !== 20120`) remain the known baseline failures; they are unrelated to these modules.

## Why

Install commands are the easiest supply-chain entry point, repeated mistakes should survive a single session without bloating the prompt, and cost/cache/QA evidence is only useful if it can be summarized and trained on without leaking credentials. Keeping all three behind injectable fetch/filesystem boundaries makes them testable offline and usable by the CLI and orchestration layer without adding a service dependency.

See [[ast-repo-map-and-task-dag]], [[escalation-packet-contract]] and [[agent-cognitive-runtime]].


## Timeline

- time: 2026-11-23T14:59:50
  kind: decision
  summary: "Created this page: Package guard, project rules and pipeline telemetry"
  source: "src/core/security/package-guard.mjs, src/core/memory/project-rules.mjs, src/core/telemetry/pipeline-store.mjs"
  affects: [package-rules-telemetry]

- time: 2026-11-23T15:00:28
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "src/core/security/package-guard.mjs, src/core/memory/project-rules.mjs, src/core/telemetry/pipeline-store.mjs, tests/supply-chain.test.mjs"
  affects: [package-rules-telemetry]

- time: 2026-11-23T15:00:34
  kind: evidence
  summary: "Focused supply-chain/rules/telemetry and circuit-breaker tests pass 14/14; full typecheck passes; full suite is 367/369 with only the two known tests/model.test.mjs corpus-weight failures (9086 !== 20120)."
  source: "node --test tests/supply-chain.test.mjs tests/circuit-breaker.test.mjs, npm run typecheck, npm test"
  affects: [package-rules-telemetry]

- time: 2026-11-23T15:03:45
  kind: decision
  summary: "Wired the ProjectRulesMemory prompt into planner, builder and debugger context; the circuit breaker reads the same .kiln/rules.md bullets."
  source: "agent/orchestrator.mjs, agent/adapters/models.mjs, src/core/orchestration/circuit-breaker.mjs"
  affects: [package-rules-telemetry]
