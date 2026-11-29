"""Independent DEF-01..DEF-06 adapters and honest BLOCKED registration for DEF-07."""
from runner import Blocked, VERSIONS
from node_adapter import run_node_case

CASES = ("DEF-01", "DEF-02", "DEF-03", "DEF-04", "DEF-05", "DEF-06")


def _blocked_def07(_ctx):
    # Manufacturer/supplier relation writes and unrestricted category reparenting
    # are outside the current Gateway write adapter scope.
    raise Blocked("manufacturer/supplier relation write and category reparenting not yet implemented")


def register(registry):
    for api in VERSIONS:
        for case in CASES:
            registry.add(case, api, lambda ctx, case=case, api=api: run_node_case(ctx, case, api))
        registry.add("DEF-07", api, _blocked_def07)
