from case_browser_contract import run_browser_case


def register(registry):
    for api in (232, 570):
        registry.add("UPG-01", api, lambda ctx, api=api: _run(ctx, api))


def _run(ctx, api):
    evidence = run_browser_case(ctx, "UPG-01", api)
    ctx.equal("operation", {"kind": "receive-existing-part", "partId": 42, "quantity": 3,
                            "gatewayRestarted": True}, evidence["operation"])
    ctx.equal("response", {"stateBeforeRestart": "prepared", "stateAfterRestart": "verified"}, evidence["response"])
    ctx.equal("ui", {"preparedOperationRestored": True, "verifiedReadbackVisible": True}, evidence["ui"])
    ctx.equal("journal", {"state": "verified", "result": "verified"}, evidence["journal"])
    ctx.equal("readback", {"inventoryWrites": 1, "quantity": 3}, evidence["readback"])
