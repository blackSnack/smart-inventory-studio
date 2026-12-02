"""Independent READ-02..READ-03 real-Gateway HTTPS browser adapters."""
from runner import VERSIONS
from case_browser_contract import run_browser_case

CASES = ("READ-02", "READ-03")


def register(registry):
    for api in VERSIONS:
        for case in CASES:
            registry.add(case, api, lambda ctx, case=case, api=api: run_browser_case(ctx, case, api))
