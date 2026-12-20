# Kiln Collective Intelligence: privacy and distribution

## Product contract

Kiln remains local-first. Normal inference, workspace access, conversation
history, files, memories, verified lessons and run traces stay on the user's
machine. A new installation receives only reviewed, versioned public
improvement releases. It does not receive another user's private memory or
workspace data.

Collective contribution is enabled by default for new installations. Users can
opt out at any time with `node agent/cli.mjs collective . off`, and re-enable
it with `node agent/cli.mjs collective . on`. Check the current setting with
`node agent/cli.mjs collective . status`. The preference is stored locally in
`.kiln/collective-preferences.json` with owner-only file permissions. The
contribution-draft builder reads this preference itself, so a saved opt-out
cannot be bypassed by a caller passing `enabled: true`. Missing
preferences resolve to enabled; malformed or unsafe saved preferences fail
closed (disabled). Opting out stops contribution generation but does not block
receiving public intelligence releases.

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

1. New installations default to enabled after clear disclosure; users can opt
   out at any time, and their local preference is checked before contribution.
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

This phase adds the local contribution-draft builder, a persistent default-on
preference with a manual opt-out CLI, and tests.
It does not add a server, uploader, secure aggregation, account tracking,
automatic model training, background telemetry or automatic update installer.
Those pieces remain blocked until the protocol, threat model, key management,
privacy accounting and release verification are independently reviewed.

## Signed intelligence release verification

The release-verification module validates an immutable manifest against an
operator-pinned Ed25519 public key. It checks the release schema, version
compatibility, monotonic sequence (anti-downgrade), artifact allowlists,
relative paths, sizes, SHA-256 digests, license/provenance fields and signature.
Structured tables and metadata must be JSON; model artifacts are restricted to
GGUF or safetensors rather than executable scripts.

`verifyIntelligenceReleaseArtifacts` re-verifies the signed manifest and then
checks supplied bytes against the manifest's size and SHA-256 before an artifact
can be considered verified. Neither function downloads, installs, unpacks,
executes or automatically activates anything. Trusted public keys must be
pinned by the application operator; a key included only inside an untrusted
manifest is never trusted.

This is a verification foundation, not a complete update service or secure
aggregation protocol. Key rotation, release hosting, rollback UX, reproducible
build attestations and independent cryptographic review remain required before
production distribution.

## Persistent release state and replay protection

The offline release-state store persists the highest accepted release sequence,
release identifier and manifest digest under `.kiln/intelligence-release-state.json`.
It starts at sequence zero when no state exists, uses private atomic writes, and
rejects malformed, oversized, symlinked or inconsistent state files. Once a
release is accepted, older or same-sequence manifests are rejected even after
Kiln restarts. The store is intentionally single-writer per installation; it
is not a distributed lock or tamper-proof hardware counter. A local attacker
with write access to the Kiln profile can still replace local state.

A rollback is represented by a new, higher-sequence signed release whose
`rollbackOf` field names the exact currently accepted release ID. The store
records acceptance only; it does not install, activate or delete artifacts.
Recovery from corrupted state requires explicit operator recovery.

## Local privacy budget and aggregate intake gate

Contribution drafts reserve a local privacy-budget entry before they are
returned. The ledger allows one contribution per release per installation and
uses sequential composition with a default cumulative epsilon ceiling of 3.
This is a local guardrail, not a global privacy accountant: deleting local state
or using multiple installations can reset or multiply the budget.

The aggregate intake gate accepts only a coordinator-signed, fixed-schema
aggregate report. Its signature authenticates the coordinator's statement; it
does not prove that secure aggregation actually ran or that the transcript is
valid. The `secagg-plus-v1` identifier is a policy label, not an attestation.

## SecAgg+ proof-of-concept

The optional synthetic Flower 1.46.0 experiment is under
`experiments/collective-secagg`. It exercises the actual Flower SecAgg+
workflow with synthetic clients and controlled dropout cases. It is not
connected to the contribution builder and does not enable uploads or real-user
participation. See [the protocol assessment](./collective-secagg-integration.md).

## Phase 19: aggregate poisoning and anomaly review

`agent/brain/collective-review.mjs` adds a deliberately conservative screen
for already verified, coordinator-signed aggregate reports. It checks the
fixed four-outcome schema, finite non-negative counts, a minimum cohort,
a configurable aggregate-total noise envelope, and extreme outcome
concentration. Suspicious aggregates are held for manual review.

A clean screen returns `manual-review-eligible`, **never release approval**.
The screen cannot identify which client caused an anomaly, prove client
honesty, detect well-shaped poisoning, prevent Sybil identities, or establish
collusion resistance. Because differential-privacy noise changes aggregate
counts, thresholds are explicit review policy rather than exact count
equalities. The review module is not wired to an uploader or automatic release
pipeline; there is no uploader.

A stronger poisoning defense requires a protocol-level threat model and
independent validation: authenticated but privacy-preserving eligibility,
Sybil-resistant enrollment or rate limits, malicious-client bounds, transcript
binding, coordinator transparency, global privacy accounting, and red-team
simulation. Secure aggregation intentionally prevents the operator from
inspecting individual vectors, so ordinary per-client outlier filtering cannot
simply be applied after aggregation. Do not claim that a statistical screen
solves this tension.


## Phase 20: anonymous eligibility and Sybil-resistance threat model

The design specification is in
[collective-eligibility-threat-model.md](./collective-eligibility-threat-model.md).
It distinguishes accidental duplicate prevention by the local ledger from
actual Sybil resistance. A copied or reset profile, or multiple installations,
can bypass a per-installation limit.

The candidate direction is a standardized Privacy Pass-style blind-token
architecture with separate client, attester, issuer, redemption and
SecAgg+ coordinator roles. No custom blind-signature scheme or client-chosen
stable nullifier is approved. Token issuance and redemption may still be
correlated through collusion, timing, IP/network metadata, TLS fingerprints or
small anonymity sets; the RFC's deployment assumptions must be addressed.

This phase is documentation only. No identity service, issuer, attester,
redemption endpoint, token implementation, telemetry, or contribution
transmission is added. The local ledger is not represented as proof of unique
people or devices.
