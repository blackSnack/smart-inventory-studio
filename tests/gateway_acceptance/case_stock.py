"""Independent STOCK-02..STOCK-09 real-Gateway HTTPS adapters (STOCK-01 is in case_browser_contract)."""
from runner import VERSIONS
from node_adapter import run_node_case

CASES = ("STOCK-02", "STOCK-03", "STOCK-04", "STOCK-05", "STOCK-06", "STOCK-07", "STOCK-08", "STOCK-09")


def register(registry):
    for api in VERSIONS:
        for case in CASES:
            registry.add(case, api, lambda ctx, case=case, api=api: run_node_case(ctx, case, api))
