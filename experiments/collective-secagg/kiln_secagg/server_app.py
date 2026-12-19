"""Flower ServerApp that emits only the final synthetic aggregate."""
from __future__ import annotations

import json

import numpy as np
from flwr.common import Context, ndarrays_to_parameters
from flwr.server import Grid, LegacyContext, ServerApp, ServerConfig
from flwr.server.strategy import FedAvg
from flwr.server.workflow import DefaultWorkflow, SecAggPlusWorkflow
from flwr.server.workflow.constant import MAIN_PARAMS_RECORD

from kiln_secagg.protocol import (
    DROPOUT_EXPECTATIONS,
    OUTCOME_LABELS,
    decode_aggregate_mean,
    expected_synthetic_counts,
)

class TrackingFedAvg(FedAvg):
    """Record whether Flower reached the final aggregate stage."""

    aggregate_completed = False

    def aggregate_fit(self, server_round, results, failures):
        aggregated = super().aggregate_fit(server_round, results, failures)
        self.aggregate_completed = aggregated[0] is not None
        return aggregated


app = ServerApp()


@app.main()
def main(grid: Grid, context: Context) -> None:
    cohort_size = context.run_config["num-clients"]
    rounds = context.run_config["num-server-rounds"]
    if cohort_size != 50:
        raise ValueError("the lab currently requires exactly 50 synthetic clients")
    if rounds != 1:
        raise ValueError("the lab currently permits exactly one round")

    initial_parameters = ndarrays_to_parameters(
        [np.zeros(len(OUTCOME_LABELS), dtype=np.float32)]
    )
    strategy = TrackingFedAvg(
        fraction_fit=1.0,
        min_fit_clients=cohort_size,
        min_available_clients=cohort_size,
        fraction_evaluate=0.0,
        initial_parameters=initial_parameters,
    )
    legacy_context = LegacyContext(
        context=context,
        config=ServerConfig(num_rounds=rounds),
        strategy=strategy,
    )
    secure_workflow = SecAggPlusWorkflow(
        num_shares=context.run_config["num-shares"],
        reconstruction_threshold=context.run_config["reconstruction-threshold"],
        max_weight=1.0,
        clipping_range=1.0,
        timeout=context.run_config["timeout"],
    )
    dropout_stage = context.run_config.get("dropout-stage", "none")
    dropout_count = context.run_config.get("dropout-client-count", 0)
    if dropout_stage not in {"none", "setup", "share_keys", "collect_masked_vectors", "unmask"}:
        raise ValueError("unsupported synthetic dropout stage")
    if isinstance(dropout_count, bool) or not isinstance(dropout_count, int):
        raise ValueError("dropout-client-count must be an integer")
    if not 0 <= dropout_count <= cohort_size:
        raise ValueError("dropout-client-count is outside the cohort")

    DefaultWorkflow(fit_workflow=secure_workflow)(grid, legacy_context)

    # A full setup-stage outage must halt before aggregate_fit. No aggregate
    # is emitted or interpreted as a zero-valued successful result.
    expected_abort = DROPOUT_EXPECTATIONS[dropout_stage] == "abort" and dropout_count > 0
    if not strategy.aggregate_completed:
        if not expected_abort:
            raise RuntimeError("SecAgg+ halted unexpectedly before aggregate completion")
        print(
            "KILN_SECAGG_ABORT "
            + json.dumps(
                {
                    "protocol": "flower-secagg-plus",
                    "flowerVersion": "1.46.0",
                    "syntheticOnly": True,
                    "expectedAbort": True,
                    "reason": f"{dropout_stage}-stage-insufficient-recovery-shares",
                    "aggregatePublished": False,
                },
                sort_keys=True,
            ),
            flush=True,
        )
        return
    if expected_abort:
        raise RuntimeError("below-threshold scenario unexpectedly produced an aggregate")

    # A client lost before masked-vector upload contributes no vector. A client
    # lost during unmask already uploaded its masked vector and remains in the
    # aggregate; Flower reconstructs the required mask material from peers.
    dropped_before_upload = (
        list(range(dropout_count))
        if dropout_stage in {"setup", "share_keys", "collect_masked_vectors"}
        else []
    )
    included_count = cohort_size - len(dropped_before_upload)
    if included_count < 1:
        raise RuntimeError("no clients remain for aggregate validation")

    # Flower exposes only the final aggregate parameter record after SecAgg+.
    # No per-client FitRes, node ID, masked packet, or individual vector is read.
    aggregate_arrays = legacy_context.state[MAIN_PARAMS_RECORD].to_numpy_ndarrays()
    if len(aggregate_arrays) != 1:
        raise RuntimeError("Flower returned an unexpected aggregate tensor count")
    aggregate_counts = decode_aggregate_mean(aggregate_arrays[0], included_count)
    expected_counts = expected_synthetic_counts(
        cohort_size, dropped_partition_ids=dropped_before_upload
    )
    if not np.array_equal(aggregate_counts, expected_counts):
        raise RuntimeError(
            "secure aggregate did not match the deterministic dropout cohort"
        )

    print(
        "KILN_SECAGG_RESULT "
        + json.dumps(
            {
                "protocol": "flower-secagg-plus",
                "flowerVersion": "1.46.0",
                "syntheticOnly": True,
                "cohortSize": cohort_size,
                "includedClients": included_count,
                "dropoutStage": dropout_stage,
                "dropoutClientCount": dropout_count,
                "outcomes": {
                    label: int(count)
                    for label, count in zip(OUTCOME_LABELS, aggregate_counts, strict=True)
                },
                "individualVectorsExposed": False,
            },
            sort_keys=True,
        ),
        flush=True,
    )
