from case_browser_contract import run_browser_case


def register(registry):
    for api in (232, 570):
        registry.add("UPG-01", api, lambda ctx, api=api: run_browser_case(ctx, "UPG-01", api))
