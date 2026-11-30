"""Independent ERR-01..ERR-03 real-Gateway HTTPS adapters (API 232 & 570)."""
from runner import VERSIONS
from node_adapter import run_node_case

CASES = ("ERR-01", "ERR-02", "ERR-03")


def register(registry):
    for api in VERSIONS:
        for case in CASES:
            registry.add(case, api, lambda ctx, case=case, api=api: run_node_case(ctx, case, api))
