# Kiln Flower SecAgg+ lab

Status: isolated, synthetic-only cryptographic proof-of-concept. This is not
production infrastructure and is not connected to Kiln's contribution
builder, privacy ledger, local memories, workspace, or any upload endpoint.

## Why Flower 1.46.0

This lab pins the official Flower 1.46.0 release and uses its maintained
`SecAggPlusWorkflow` on the server and `secaggplus_mod` on each client.
Flower's documented protocol executes setup/public-key exchange, encrypted
key sharing, masked-vector collection, and unmasking. The server-side workflow
exposes the aggregate parameter record to the strategy, not individual client
vectors.

Flower 1.46.0 includes a security hardening change that rejects reconstruction
thresholds below two and overlapping or duplicate unmask lists. This lab uses
a threshold of five. The chosen share and threshold values are experimental
simulation settings only, not a production threat-model recommendation.

## Synthetic workload

Exactly 50 synthetic clients each submit one four-element one-hot vector with
a fixed unit weight. The vector category is assigned from a synthetic
partition index. There are no Kiln outcomes or user-derived values. The server
checks only the final aggregate against the known cohort distribution
(13, 13, 12, 12) and emits one aggregate result line. It does not read or log
per-client results, identifiers, raw vectors, or masked packets.

The initial 50-client round passed in GitHub Actions with Flower 1.46.0.
The follow-on dropout suite injects controlled client failures at setup,
share-key exchange, masked-vector collection, and unmask. The verified
five-scenario matrix passed: setup and key-sharing failures abort without an
aggregate; masked-vector collection and unmask failures recover in the tested
one-client scenarios; and an all-50-client setup outage aborts without an
aggregate. These are synthetic protocol tests, not real network partitions or
a full adversarial fault-injection campaign.

A client that fails before masked-vector upload is excluded from the expected
aggregate. A client that fails during unmask has already uploaded its masked
vector; Flower reconstructs the necessary mask material using remaining
participants. The test server validates only the aggregate and never reads
individual client results.

## Aggregate integrity checks

The aggregate decoder accepts only a finite four-element numeric vector with
bounded proportions and a plausible sum. After converting the mean into
integer counts, it now also requires the rounded counts to sum to the exact
completed cohort size. This prevents tolerance-based rounding from silently
dropping or inventing participants. Contract tests cover under-counting,
over-counting, malformed values, and round trips for cohort sizes 1 through
200. This is a consistency check for this deterministic synthetic lab; it
does not prove that real clients reported truthful outcomes.

## Run locally

Python 3.11+ is required. From this directory:

```sh
python -m venv .venv
. .venv/bin/activate
python -m pip install -e .
python -m unittest discover -s tests -v
flwr run . --stream --federation-config="num-supernodes=50 client-resources-num-cpus=1 init-args-num-cpus=2 init-args-num-gpus=0"
```

On Windows, use a virtual environment activation command appropriate to your
shell; Flower's simulation runtime recommends WSL2 for Windows.

The normal run should print one `KILN_SECAGG_RESULT` line. To inject one
synthetic dropout at a protocol stage, override the run configuration, for
example:

```sh
flwr run . --stream --run-config="dropout-stage='share_keys' dropout-client-count=1" --federation-config="num-supernodes=50 client-resources-num-cpus=1 init-args-num-cpus=2 init-args-num-gpus=0"
```

Supported stages are `setup`, `share_keys`, `collect_masked_vectors`,
and `unmask`. The test-only client modifier fails the first N synthetic
partition IDs at the selected stage. Setup/key-sharing dropouts and the
all-client setup outage (`dropout-stage='setup' dropout-client-count=50`)
must print `KILN_SECAGG_ABORT` and must not publish an aggregate. Later-stage
recoverable scenarios must print `KILN_SECAGG_RESULT` with the expected
aggregate. Flower's Simulation Runtime uses Ray and can run synthetic clients
in batches according to available resources.

## Boundaries

- No server or network endpoint is started for real users.
- No contribution draft is imported or read.
- No persistent participant identity, client log, or raw contribution packet
  is created by this project.
- No uploader, scheduler, or background process is added to Kiln.
- Flower's secure aggregation does not establish client honesty, stop Sybil
  identities, provide global differential-privacy accounting, or prove the
  coordinator's external claims.
- A passing synthetic round is not a production security audit.

Before any deployment, independently review the threat model, share and
reconstruction thresholds, dropout/collusion assumptions, authenticated
transport, coordinator key management, privacy accounting, transcript
binding, malicious-client handling, and operational logging.
