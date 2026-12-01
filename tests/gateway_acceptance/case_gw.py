from case_browser_contract import run_browser_case


def register(registry):
    for case in ("GW-01", "GW-02", "GW-03"):
        for api in (232, 570):
            registry.add(case, api, lambda ctx, case=case, api=api: _run(ctx, case, api))


def _run(ctx, case, api):
    evidence = run_browser_case(ctx, case, api)
    expected = {
        "GW-01": ({"setupCompleted": True, "tlsVerified": True},
                  {"health": "ok", "setupRequired": False},
                  {"setupFormCompleted": True, "providersVisible": True}),
        "GW-02": ({"configuredProviders": ["inventree", "ai"]},
                  {"inventreeVerified": True, "aiVerified": True},
                  {"inventreeReadOnly": True, "aiTextOnly": True}),
        "GW-03": ({"authFlow": "logout-invalid-login-valid-login"},
                  {"invalidLoginStatus": 401, "validLoginStatus": 200},
                  {"invalidLoginRejected": True, "validLoginRestored": True}),
    }[case]
    ctx.equal("operation", expected[0], evidence["operation"])
    ctx.equal("response", expected[1], evidence["response"])
    ctx.equal("ui", expected[2], evidence["ui"])
    ctx.equal("journal", None, evidence["journal"])
    ctx.equal("readback", {"inventoryWrites": 0}, evidence["readback"])
