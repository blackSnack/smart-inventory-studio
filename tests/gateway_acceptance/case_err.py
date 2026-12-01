from case_browser_contract import run_browser_case


def register(registry):
    for case in ("ERR-01", "ERR-02", "ERR-03"):
        for api in (232, 570):
            registry.add(case, api, lambda ctx, case=case, api=api: _run(ctx, case, api))


def _run(ctx, case, api):
    evidence = run_browser_case(ctx, case, api)
    if case == "ERR-01":
        ctx.equal("operation", {"kind": "receive-existing-part", "partId": 42, "quantity": 3}, evidence["operation"])
        ctx.equal("response", {"httpStatus": 502, "code": "INVENTORY_UPSTREAM_UNAVAILABLE"}, evidence["response"])
        ctx.equal("ui", {"errorVisible": True, "retryAvailable": True, "inventoryUnchanged": True}, evidence["ui"])
        ctx.equal("journal", {"state": "not-created", "writeReserved": False}, evidence["journal"])
        ctx.equal("readback", {"inventoryWrites": 0}, evidence["readback"])
    elif case == "ERR-02":
        ctx.equal("operation", {"kind": "transfer-stock", "stockItemId": 9, "sourceId": 2, "targetId": 3,
                                "quantity": 10, "lostAcknowledgement": True}, evidence["operation"])
        ctx.equal("response", {"state": "unknown", "recoveryState": "unknown", "transferWrites": 1}, evidence["response"])
        ctx.equal("ui", {"recoveryAction": "仅重新读回", "noReplay": True}, evidence["ui"])
        ctx.equal("journal", {"state": "unknown", "result": "unknown"}, evidence["journal"])
        ctx.equal("readback", {"transferWrites": 1, "inventoryWrites": 1}, evidence["readback"])
    else:
        ctx.equal("operation", {"kind": "batch-receipt", "items": 3,
                                "allocations": [{"locationId": 2, "quantity": 1},
                                                {"locationId": 3, "quantity": 2},
                                                {"locationId": 4, "quantity": 3}]}, evidence["operation"])
        ctx.equal("response", {"verifiedBeforeFailure": 1, "failedUpstreamStatus": 503, "remainingNotExecuted": 1}, evidence["response"])
        ctx.equal("ui", {"partialResultVisible": True, "remainingQueueStopped": True, "noReplay": True}, evidence["ui"])
        ctx.equal("journal", [{"state": "verified", "result": "verified"}, {"state": "unknown", "result": "unknown"}], evidence["journal"])
        ctx.equal("readback", {"inventoryWrites": 1, "createdStockItems": 1}, evidence["readback"])
