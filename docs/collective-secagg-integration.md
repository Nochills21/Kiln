# Kiln SecAgg+ integration assessment

Status: design only. No network client, coordinator, Flower dependency, or
contribution upload is enabled by this document.

## Candidate implementation

Flower currently documents a maintained SecAgg+ workflow and client modifier.
The server uses `SecAggPlusWorkflow`; clients use `secaggplus_mod`. The
documented protocol has four stages: setup/public-key exchange, encrypted key
sharing, collection of masked vectors, and unmasking. The server receives the
aggregate vector rather than individual client vectors.

Primary references:
- https://flower.ai/docs/framework/main/en/explanation-ref-secure-aggregation-protocols.html
- https://flower.ai/docs/framework/main/en/ref-api/flwr.server.workflow.SecAggPlusWorkflow.html
- https://flower.ai/docs/examples/flower-secure-aggregation.html

Flower is a Python federated-learning framework, not a small Node library.
Kiln should not import it into the Node runtime or make Python a requirement
for normal local inference. If adopted, it belongs in an isolated, optional
Python sidecar/service with a narrow versioned interface. The sidecar must
not be able to read Kiln workspaces, conversations, lesson stores, or model
files.

## Mapping Kiln's contribution

The current Kiln draft is a four-element, one-hot outcome vector with local
Laplace noise. A SecAgg+ client could submit that bounded vector as a model
parameter vector with a fixed per-client weight of one. Flower's weighted
average can then be multiplied by the verified number of completed
participants to recover a noisy aggregate count vector.

This mapping is only a candidate. Before implementation, a proof-of-concept
must verify:
- the client API accepts this fixed-size vector without pulling in model
  training, arbitrary datasets, or workspace access;
- all client weights are fixed to one and cannot be chosen by a caller;
- the chosen clipping and quantization parameters preserve useful count
  accuracy without allowing unbounded values;
- quantization, clipping, dropout and rounding are included in the privacy
  and accuracy analysis;
- the reported cohort is the number of clients that completed the protocol,
  not merely the number selected or connected initially.

Do not use Flower's defaults as Kiln's privacy policy. Its documented
parameters include `num_shares`, `reconstruction_threshold`,
`max_weight`, `clipping_range`, `quantization_range`,
`modulus_range`, and timeout. Share and reconstruction thresholds trade
dropout tolerance against privacy; they must be selected from an explicit
collusion/dropout threat model, not guessed.

## Security boundaries that remain external

SecAgg+ protects individual vectors during aggregation under its protocol
assumptions. It does not by itself:
- prove that a client ran Kiln or that its reported outcome is truthful;
- prevent Sybil identities or multiple installations from contributing;
- make a coordinator's claimed participant count or transcript digest true;
- provide global differential-privacy accounting across releases;
- prevent a coordinator from aborting, withholding, replaying or selectively
  scheduling rounds;
- protect transport or deployment credentials without separately configured
  authenticated, encrypted communication.

The deployment must separately define TLS, authenticated SuperNodes,
coordinator key rotation, replay prevention, anonymous or privacy-preserving
eligibility/rate limiting, malicious-client bounds, dropout handling, audit
evidence, and global privacy-budget enforcement. Do not publish an aggregate
unless the *completed* protocol cohort meets the minimum threshold.

The current local epsilon ledger is only a per-installation guardrail. It can
be reset or duplicated and cannot enforce a global budget. A production
coordinator needs a privacy accountant and abuse controls that do not expose
stable user identifiers in public aggregate outputs.

## Integration gates

1. Pin a reviewed Flower release and Python runtime in an isolated optional
   component; record dependency hashes and licenses.
2. Build a local-only multi-process simulation with synthetic participants.
3. Test successful rounds, dropouts at every protocol stage, below-threshold
   aborts, malformed vectors, duplicate/replayed rounds, coordinator restart,
   and key rotation.
4. Verify only a fixed-size aggregate reaches the Kiln Node boundary; no
   individual packet or per-client result is logged or persisted by Kiln.
5. Independently review protocol assumptions, deployment authentication,
   privacy composition, and side-channel/logging behavior.
6. Keep the uploader disabled until all gates pass and users receive clear
   contribution disclosure and a reliable opt-out.

## Current decision

Flower SecAgg+ is the leading candidate for a controlled proof-of-concept,
not an approved production dependency. This phase adds no Python package,
server, uploader, endpoint, background task, or automatic contribution
transmission. Kiln inference remains fully local.


## Phase 16: pinned Flower proof-of-concept

The isolated experiment now lives in
[`experiments/collective-secagg`](../experiments/collective-secagg/README.md).
It pins Flower 1.46.0 and uses the upstream-supported
`SecAggPlusWorkflow` server workflow and `secaggplus_mod` client modifier.
It deliberately avoids the Flower example's PyTorch/CIFAR workload and uses
a four-element synthetic outcome vector instead.

The lab runs exactly 50 synthetic clients, each with a fixed unit weight. The
server receives the final aggregate parameter record, converts the mean to
synthetic counts, and checks the expected cohort distribution. It does not
read individual client results or print client identifiers, vectors, or masked
packets. The Python environment is optional and is not part of Kiln's Node
runtime or normal CI job.

The dedicated GitHub Actions workflow installed pinned Flower 1.46.0, passed
the Python contract tests, and completed the actual 50-client Flower
Simulation Runtime round successfully (run 49862600308). This validates the
baseline synthetic protocol round only; it is not a production deployment or
privacy audit.

## Phase 17: tested dropout behavior

The five-scenario GitHub Actions matrix passed against Flower 1.46.0 on
commit `1561ec3573124a444363f38f1d9f459d4e065d77` (run 49863930820). The
scenarios verified that one setup dropout and one share-key dropout abort
without publishing an aggregate; one masked-vector collection dropout and
one unmask dropout complete with the expected cohort semantics; and an
all-50-client setup outage aborts without publishing an aggregate. Main Kiln
CI also passed on that commit (run 49863922610).

These are controlled synthetic ClientApp failures, not arbitrary real network
partitions or malicious-client simulations. They do not establish collusion
resistance, DP composition, key rotation, authenticated deployment, or
coordinator restart/replay across real protocol sessions.

## Phase 18: aggregate count integrity

The aggregate decoder now checks that the integer counts reconstructed from
Flower's mean sum to the exact completed cohort size. A vector can satisfy
loose floating-point bounds and a near-one sum while rounding to too few or
too many clients; such an aggregate is rejected rather than silently accepted.
Malformed numeric values are normalized to a clear validation error. Tests
cover under-counting, over-counting, malformed inputs, and exact round trips
for cohort sizes 1 through 200.

This is a consistency guard for the synthetic lab. It cannot establish that
real participants reported truthful outcomes, prevent Sybil identities, or
replace independent privacy/security review.
