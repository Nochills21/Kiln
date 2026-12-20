"""Synthetic-only Flower client app using Flower's SecAgg+ modifier."""
from flwr.client import ClientApp, NumPyClient
from flwr.client.mod import secaggplus_mod
from flwr.common import Context

from kiln_secagg.dropout import inject_synthetic_dropout
from kiln_secagg.protocol import synthetic_outcome_vector


class SyntheticOutcomeClient(NumPyClient):
    """A client with no filesystem, network, Kiln profile, or user-data access."""

    def __init__(self, partition_id: int) -> None:
        self.vector = synthetic_outcome_vector(partition_id)

    def get_parameters(self, config: dict) -> list:
        del config
        return [self.vector.copy()]

    def fit(self, parameters: list, config: dict) -> tuple[list, int, dict]:
        del parameters, config
        # A fixed unit weight is required by the server's max_weight=1 policy.
        return [self.vector.copy()], 1, {}

    def evaluate(self, parameters: list, config: dict) -> tuple[float, int, dict]:
        del parameters, config
        return 0.0, 1, {}


def client_fn(context: Context):
    partition_id = context.node_config.get("partition-id")
    if isinstance(partition_id, bool) or not isinstance(partition_id, int):
        raise ValueError("Flower must supply an integer partition-id")
    return SyntheticOutcomeClient(partition_id).to_client()


app = ClientApp(
    client_fn=client_fn,
    mods=[inject_synthetic_dropout, secaggplus_mod],
)
