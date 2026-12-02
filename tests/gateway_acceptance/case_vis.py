from runner import Blocked
from case_browser_contract import run_browser_case


def register(registry):
    for api in (232, 570):
        registry.add("VIS-01", api, lambda ctx, api=api: _run(ctx, api))


def _run(ctx, api):
    run_browser_case(ctx, "VIS-01", api)
    raise Blocked("Automated responsive screenshots captured; human visual sign-off remains")
