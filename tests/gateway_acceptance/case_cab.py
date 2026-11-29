"""Independent CAB-01..CAB-07 real-Gateway HTTPS adapters (API 232 & 570)."""
from runner import VERSIONS
from node_adapter import run_node_case

CASES = ("CAB-01", "CAB-02", "CAB-03", "CAB-04", "CAB-05", "CAB-06", "CAB-07")


def register(registry):
    for api in VERSIONS:
        for case in CASES:
            registry.add(case, api, lambda ctx, case=case, api=api: run_node_case(ctx, case, api))
