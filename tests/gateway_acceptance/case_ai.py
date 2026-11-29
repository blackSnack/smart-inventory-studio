"""Independent AI-02..AI-06, AI-08 adapters and honest BLOCKED registration for AI-07."""
from runner import Blocked, VERSIONS
from node_adapter import run_node_case

CASES = ("AI-02", "AI-03", "AI-04", "AI-05", "AI-06", "AI-08")


def _blocked_ai07(_ctx):
    # Binary image/datasheet upload and verified official vendor datasheet retrieval
    # are outside the current Gateway adapter scope.
    raise Blocked("binary image/datasheet upload and vendor retrieval not yet implemented")


def register(registry):
    for api in VERSIONS:
        for case in CASES:
            registry.add(case, api, lambda ctx, case=case, api=api: run_node_case(ctx, case, api))
        registry.add("AI-07", api, _blocked_ai07)
