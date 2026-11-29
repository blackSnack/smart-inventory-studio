"""Independent UPG-01 real-Gateway local-CA restart/persistence adapter (API 232 & 570)."""
from runner import VERSIONS
from node_adapter import run_node_case


def register(registry):
    for api in VERSIONS:
        registry.add("UPG-01", api, lambda ctx, api=api: run_node_case(ctx, "UPG-01", api))
