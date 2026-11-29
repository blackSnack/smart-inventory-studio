"""Independent READ-02..READ-03 real-Gateway HTTPS adapters (READ-01 is in case_browser_contract)."""
from runner import VERSIONS
from node_adapter import run_node_case

CASES = ("READ-02", "READ-03")


def register(registry):
    for api in VERSIONS:
        for case in CASES:
            registry.add(case, api, lambda ctx, case=case, api=api: run_node_case(ctx, case, api))
