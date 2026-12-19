# Local collective-round simulation

Status: synthetic control-plane tests only. This is not a secure-aggregation
implementation and must never be described as one.

## What this phase verifies

`agent/brain/collective-round-simulation.mjs` models the lifecycle checkpoints
that a future SecAgg+ adapter must survive:

1. setup;
2. key sharing;
3. masked-vector submission;
4. unmasking.

It checks synthetic participant counts, fixed four-value message shape,
bounded finite values, duplicate participant identities, declared dropouts,
the hard minimum cohort floor of 50, and replay rejection using a coordinator
round-history snapshot. The returned result contains counts and stage outcomes
only; participant identifiers and vector values are not returned or stored.

## What it deliberately does not do

- No cryptography, masks, key exchange, aggregation, or unmasking is performed.
- No Flower package, Python runtime, server, socket, uploader, or network call
  is added.
- No real Kiln contribution, prompt, source file, memory, or user data is read.
- The `nextState` value is a test snapshot, not durable production storage.
- Passing this simulation does not establish protocol security, dropout
  privacy, coordinator honesty, or differential-privacy guarantees.

The four-value vector is inspected only for shape and bounds. Its contents are
never summed, averaged, persisted, or included in results. A production
implementation must use a maintained and independently reviewed SecAgg+
library and must bind replay protection to authenticated protocol transcripts.

## Running

The test is included in the repository's normal test discovery:

```sh
npm test
```

This phase is a lifecycle contract test, not the multi-process Flower
simulation required by the integration gates in
[collective-secagg-integration.md](./collective-secagg-integration.md).
