"""Deterministic, synthetic-only client dropout injection for protocol tests."""
from __future__ import annotations

from flwr.app import Context, Message
from flwr.clientapp.typing import ClientAppCallable
from flwr.common.secure_aggregation.secaggplus_constants import (
    RECORD_KEY_CONFIGS,
    Key,
    Stage,
)

from kiln_secagg.protocol import DROPOUT_STAGES


def inject_synthetic_dropout(
    msg: Message,
    context: Context,
    call_next: ClientAppCallable,
) -> Message:
    """Return a failed reply at one configured SecAgg+ stage for test clients.

    This intentionally simulates a client becoming unavailable for one protocol
    request. It never inspects or changes model vectors, keys, shares, or data.
    """
    stage_name = context.run_config.get("dropout-stage", "none")
    dropout_count = context.run_config.get("dropout-client-count", 0)
    partition_id = context.node_config.get("partition-id")

    if stage_name not in DROPOUT_STAGES:
        raise ValueError("unsupported synthetic dropout stage")
    if isinstance(dropout_count, bool) or not isinstance(dropout_count, int):
        raise ValueError("dropout-client-count must be an integer")
    if not 0 <= dropout_count <= 50:
        raise ValueError("dropout-client-count must be between 0 and 50")
    if isinstance(partition_id, bool) or not isinstance(partition_id, int):
        raise ValueError("Flower must supply an integer partition-id")

    if stage_name == "none" or partition_id >= dropout_count:
        return call_next(msg, context)

    configs = msg.content.config_records.get(RECORD_KEY_CONFIGS)
    if configs is None:
        return call_next(msg, context)

    stage_value = configs.get(Key.STAGE)
    if stage_value == DROPOUT_STAGES[stage_name]:
        raise RuntimeError("synthetic SecAgg+ dropout injection")

    return call_next(msg, context)
