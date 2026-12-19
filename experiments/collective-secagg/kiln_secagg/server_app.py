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
    OUTCOME_LABELS,
    decode_aggregate_mean,
    expected_synthetic_counts,
)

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
    strategy = FedAvg(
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
    DefaultWorkflow(fit_workflow=secure_workflow)(grid, legacy_context)

    # Flower exposes the aggregate parameter record after SecAgg+ completes.
    # No per-client FitRes, node ID, masked packet, or individual vector is read.
    aggregate_arrays = legacy_context.state[MAIN_PARAMS_RECORD].to_numpy_ndarrays()
    if len(aggregate_arrays) != 1:
        raise RuntimeError("Flower returned an unexpected aggregate tensor count")
    aggregate_counts = decode_aggregate_mean(aggregate_arrays[0], cohort_size)
    expected_counts = expected_synthetic_counts(cohort_size)
    if not np.array_equal(aggregate_counts, expected_counts):
        raise RuntimeError(
            "secure aggregate did not match the deterministic synthetic cohort"
        )

    print(
        "KILN_SECAGG_RESULT "
        + json.dumps(
            {
                "protocol": "flower-secagg-plus",
                "flowerVersion": "1.46.0",
                "syntheticOnly": True,
                "cohortSize": cohort_size,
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
