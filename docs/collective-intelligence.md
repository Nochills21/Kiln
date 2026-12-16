# Kiln Collective Intelligence: privacy and distribution

## Product contract

Kiln remains local-first. Normal inference, workspace access, conversation
history, files, memories, verified lessons and run traces stay on the user's
machine. A new installation receives only reviewed, versioned public
improvement releases. It does not receive another user's private memory or
workspace data.

Collective contribution is optional and disabled by default. A user who never
opts in receives public releases without contributing telemetry.

## Allowed contribution shape

The initial protocol permits only one coarse outcome category per user per
release: `verified-success`, `verified-repair`, `verified-failure`, or
`regression`. It does not accept arbitrary strings, prompts, code, file paths,
diagnostic messages, lesson text, model outputs, stable user identifiers or
timestamps.

`agent/brain/collective-contribution.mjs` creates a local, content-free
contribution draft. It uses a Laplace mechanism with epsilon 1, delta 0 and
L1 sensitivity 2 under one-outcome-replacement adjacency. This is a per-draft
mechanism, not a complete system-wide privacy guarantee. Repeated contributions
compose privacy loss; the future coordinator must enforce one contribution per
user per release and account for all releases.

The module performs no network access, persistence or automatic upload. It is
not a secure aggregation implementation. Do not transmit individual drafts to
a public endpoint. A future contribution service must use a reviewed secure
aggregation protocol, enforce a minimum cohort threshold, prevent replay and
Sybil abuse, publish a privacy budget, and release only aggregate results.
Differential privacy does not make a tiny cohort safe to publish.

## Improvement release pipeline

1. A user explicitly opts in to a clearly described contribution program.
2. Kiln derives only approved coarse statistics locally. Raw user data is
   excluded before the contribution boundary.
3. A future secure aggregation service combines contributions without
   exposing individual packets to the operator.
4. Cohort-size and privacy-budget checks run before an aggregate can be used.
5. Candidate strategies or model artifacts are built from aggregate evidence,
   never private lesson stores.
6. Candidates run public tests, held-out evaluations, privacy review and
   regression checks.
7. Maintainers sign immutable release manifests. Clients verify signatures,
   pin trusted signing keys, support rollback and never execute arbitrary
   downloaded code as an update.

## Release contents

A public improvement release may contain versioned strategy tables, retrieval
weights, benchmarked routing thresholds, compatible local model metadata, or
model artifacts with documented provenance and license. It must not contain
private user lessons, prompts, source code, repository maps, trace excerpts,
identifiers or raw contribution packets.

Updates are downloaded as explicit, signed artifacts. They do not require a
hosted inference service. Kiln's normal runtime remains usable offline after
the release has been installed.

## Current implementation boundary

This phase adds only the local opt-in contribution-draft builder and its tests.
It does not add a server, uploader, secure aggregation, account tracking,
automatic model training, background telemetry or automatic update installer.
Those pieces remain blocked until the protocol, threat model, key management,
privacy accounting and release verification are independently reviewed.
