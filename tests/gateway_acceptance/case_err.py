from case_browser_contract import run_browser_case


def register(registry):
    for case in ("ERR-01", "ERR-02", "ERR-03"):
        for api in (232, 570):
            registry.add(case, api, lambda ctx, case=case, api=api: run_browser_case(ctx, case, api))
