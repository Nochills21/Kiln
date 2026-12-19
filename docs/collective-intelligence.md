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
with write access to the Kiln profile can still replace local state, so the
store must not be described as protection against a fully compromised host.

A rollback is represented by a *new, higher-sequence signed release* whose
`rollbackOf` field names the exact currently accepted release ID. This keeps
sequence numbers monotonic while allowing maintainers to publish previously
known-good artifact contents as a new release. The store records acceptance
only; it does not install, activate or delete artifacts. Recovery from a
corrupted local state requires an explicit operator recovery procedure rather
than silently resetting the sequence.


## Local privacy budget and aggregate intake gate

Contribution drafts now reserve a local privacy-budget entry before they are
returned to a caller. The ledger is stored at
`.kiln/collective-privacy-ledger.json`, allows one contribution per release
per installation, and uses conservative sequential composition with a default
cumulative epsilon ceiling of 3. A malformed or unsafe ledger blocks further
contribution generation. This is a local guardrail, not a global privacy
accountant: reinstalling, deleting local state, or using multiple installations
can reset or multiply the budget. A future coordinator must enforce identity
and composition limits across the actual protocol without collecting stable
personal identifiers.

The aggregate intake gate accepts only a coordinator-signed, fixed-schema
aggregate report with an allowlisted outcome vector, a cohort size at or above
the configured minimum (50 by default), declared DP parameters within policy,
a transcript digest, and an audit-report reference. Unknown fields (including
raw packet fields) are rejected. Its signature authenticates the coordinator's
statement; it does **not** prove that secure aggregation actually ran or that
the transcript is valid. The `secagg-plus-v1` protocol identifier is a policy
label, not a cryptographic attestation.

No secure aggregation client, server, network uploader, coordinator, or
participant identity system is implemented in this phase. Do not send
individual contribution drafts to a service. Before production, select and
independently review a maintained SecAgg/SecAgg+ implementation, define the
threat model and dropout handling, bind signed reports to verifiable protocol
transcripts, and audit the end-to-end privacy accounting.


Privacy-ledger reservations use an exclusive lock file to serialize the local
read-modify-write operation across concurrent Kiln processes. If a process
crashes while holding the lock, later reservations fail closed; an operator
must inspect and remove a confirmed stale lock before retrying. This avoids
silently racing the per-installation budget, but it is not a distributed or
global privacy accountant.


## SecAgg+ candidate assessment

See [collective-secagg-integration.md](./collective-secagg-integration.md) for the protocol mapping, threat-model gaps, and implementation gates. The document is design-only; it does not enable contribution transmission.


## Synthetic collective-round lifecycle simulation

The optional control-plane simulation in
[`collective-round-simulation.md`](./collective-round-simulation.md) exercises
synthetic setup, key-sharing, masked-vector and unmasking checkpoints. It tests
dropouts, malformed message shapes, the cohort floor and replay rejection.
It performs no cryptography, does not aggregate vector values, and is not a
substitute for the multi-process Flower SecAgg+ simulation required before
any contribution service can be enabled.


## Flower SecAgg+ proof-of-concept

The optional, synthetic-only Flower 1.46.0 experiment is documented in
[`collective-secagg-integration.md`](./collective-secagg-integration.md)
and implemented under `experiments/collective-secagg`. It exercises Flower's
actual SecAgg+ workflow with 50 synthetic clients. It is not connected to the
Kiln contribution builder and does not enable uploads or real-user
participation. Production use remains blocked on independent security and
privacy review.
