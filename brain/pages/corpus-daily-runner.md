---
id: corpus-daily-runner
title: "Daily corpus runner: resumable growth across quota resets"
category: decision
status: active
tags: [growth, quota, operations]
created: "2026-11-21T12:12:20"
updated: "2026-11-21T12:52:47"
---

<!-- compiled_truth -->
## Purpose

`scripts/grow-daily.mjs` keeps corpus growth moving toward 20,000 without a human starting a run each morning. It runs `grow-all` (Workers AI, then OpenRouter, then authored lessons), and when every provider reports quota it sleeps until the next UTC reset before trying again.

## Control surfaces

| Surface | Path | Meaning |
|---|---|---|
| Stop file | `.kiln/grow.stop` | Stops after the current pass, or wakes the sleep early. |
| Log | `.kiln/grow-daily.log` | Timestamped runner lines plus the child's full stdout and stderr. |
| State | `.kiln/grow-daily.json` | `cycles`, `lastExit`, `lastGain`, `corpus`, `nextWakeAt`. Observability only. |
| Lock | `.kiln/grow-daily.lock` | One runner per project; a dead pid is reclaimed. |

`npm run grow:daily` is the shorthand. `--once` does one pass and reports the next reset window; `--max-cycles` bounds the loop; `--reset-buffer-min` (default 5) keeps a retry from racing the provider's clock.

## Loop semantics

- Corpus at or above target: exit 0 and stop.
- Pass exit 3 (every source quota): sleep to `nextResetDelay()` and retry. Nothing can be gained before then.
- Pass gained pairs: run again immediately. A per-run neuron budget stop leaves daily allocation unspent, so the next pass is worth it now.
- Pass exit 0 with no gain: treat as exhausted, sleep to the reset rather than spin.
- Pass failed with any other code: retry after 5 minutes; three in a row with no progress exit 1 for a human, so a bad key does not loop for days.

## Resume

The corpus is the source of truth, and `grow-corpus` keeps per-topic state, so a killed runner loses nothing: start it again and the pass continues from the corpus. The lock is advisory; it exists to stop two runners from writing at once, which the corpus lock would serialize anyway.

## Verified 2026-11-21

- `nextResetDelay` unit cases: 09:00Z → 15h05m; 23:58Z → 7m; 00:03Z → 2m; 00:06Z → 23h59m.
- Stop file present before a pass: exit 0, no pass started.
- Live single pass with both providers exhausted: exit 3, corpus 3,811 → 3,811, "next reset window in 14.89h".
- Started for real (pid 1048): state recorded `nextWakeAt: 2026-11-22T00:05:00.002Z`, log ended with the sleep line, lock held and pid alive.

## Limits

The runner is a process, not a service: it survives tool calls but not a reboot. A scheduled task would be needed for that. The stop file is checked between passes and during sleep, so a run already inside a provider call finishes before exit.


## Timeline

- time: 2026-11-21T12:12:20
  kind: decision
  summary: "Created this page: Daily corpus runner: resumable growth across quota resets"
  source: scripts/grow-daily.mjs
  affects: [corpus-daily-runner]

- time: 2026-11-21T12:12:20
  kind: decision
  summary: "Defined the daily runner's loop, stop file, log, lock and resume semantics, and verified each surface."
  source: brain update-truth
  affects: [corpus-daily-runner]

- time: 2026-11-21T12:12:21
  kind: decision
  summary: "Started the runner for real: pass 1 exited 3 with no gain and it is sleeping until 2026-11-22T00:05Z, lock pid 1048."
  source: "scripts/grow-daily.mjs, .kiln/grow-daily.log"
  affects: [corpus-daily-runner]

- time: 2026-11-21T12:52:47
  kind: decision
  summary: "The Workers AI neuron ledger rolls to a new UTC-day file mid-run: a response after midnight is charged to the new day, and the run continues on that day's allocation. The next process reads the new day's spent total, never a fresh one."
  source: "scripts/grow-corpus.mjs, tests/neuron-budget.test.mjs"
  affects: [corpus-daily-runner]
