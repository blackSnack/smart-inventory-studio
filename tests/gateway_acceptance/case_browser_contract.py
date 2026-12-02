"""Independent real-PWA/Gateway browser adapters for the currently delivered core cases.

These adapters invoke the same HTTPS browser contract used by the dual-version
CI slices. They do not mock the PWA or Gateway and retain the full 42 x 2
acceptance denominator; all other cases remain NOT RUN until independently
implemented and registered.
"""
import json
import os
import re
import subprocess
import sys
from copy import deepcopy

from runner import ROOT, VERSIONS

CASES = ("READ-01", "AI-01", "STOCK-01")


def initial_state(api, case):
    legacy = api == 232
    if case in ("GW-01", "GW-02", "GW-03", "ERR-01", "ERR-02", "ERR-03", "UPG-01", "VIS-01", "READ-02", "READ-03"):
        state = initial_state(api, "DEF-06")
        state["categories"] = state["categories"][:2]
        if case == "ERR-03":
            state["locations"].append({"pk": 4, "name": "A-03", "parent": 1,
                                       "structural": False, "external": False})
        elif case == "READ-02":
            lifecycle = {
                "supplier_part": None, "purchase_order": None, "sales_order": None,
                "owner": None, "customer": None, "parent": None, "belongs_to": None,
                "consumed_by": None, "packaging": "", "expiry_date": None,
                "allocated": 0 if legacy else "0", "in_stock": True, "is_building": False,
                "child_items": 0 if legacy else "0", "installed_items": 0 if legacy else "0",
            }
            state["parts"].extend([
                {"pk": 43, "name": "Fixture resistor 47k", "description": "synthetic 47k",
                 "IPN": "R-02", "category": 11, "active": True,
                 "trackable": False, "virtual": False},
                {"pk": 44, "name": "Fixture resistor unknown", "description": "synthetic unmeasured",
                 "IPN": "R-03", "category": 11, "active": True,
                 "trackable": False, "virtual": False},
            ])
            state["stock"].extend([
                {"pk": 10, "part": 43, "location": 2,
                 "quantity": 5 if legacy else "5", "batch": "B1",
                 "serial": None, "status": 10, **lifecycle, "build": None},
                {"pk": 11, "part": 44, "location": 3,
                 "quantity": 2 if legacy else "2", "batch": "B1",
                 "serial": None, "status": 10, **lifecycle, "build": None},
            ])
            state["parameters"][0]["data"] = "10kΩ"
            state["parameters"].append(
                {"pk": 8, "template": 5, "data": "47kΩ",
                 **({"part": 43} if legacy else {"model_type": "part.part", "model_id": 43, "note": ""})}
            )
        elif case == "READ-03":
            state["metadata"] = {
                "unrelated": "preserve",
                "smart_inventory": {
                    "cabinet": {
                        "schemaVersion": 1, "revision": 0,
                        "layout": {
                            "schemaVersion": 1, "id": "cab-read", "name": "Cab-Read",
                            "revision": 0, "dimensions": {"layers": 1, "rows": 1, "cols": 1},
                            "cells": [{
                                "id": "cab-read:0/0/0", "layer": 0, "row": 0, "col": 0,
                                "name": "A-L1-R1-C1", "locationId": None,
                                "drawer": {
                                    "id": "cab-read:0/0/0", "width": 12, "height": 12, "revision": 0,
                                    "compartments": [
                                        {"id": "cab-read:0/0/0:initial:0", "x": 0, "y": 0, "width": 6, "height": 12},
                                        {"id": "cab-read:0/0/0:initial:1", "x": 6, "y": 0, "width": 6, "height": 12},
                                    ],
                                },
                            }],
                        },
                        "leafBindings": [
                            {"compartmentId": "cab-read:0/0/0:initial:0", "locationId": "2"},
                            {"compartmentId": "cab-read:0/0/0:initial:1", "locationId": "3"},
                        ],
                    }
                },
            }
        return state
    if case == "DEF-06":
        lifecycle = {
            "supplier_part": None, "purchase_order": None, "sales_order": None,
            "owner": None, "customer": None, "parent": None, "belongs_to": None,
            "consumed_by": None, "packaging": "", "expiry_date": None,
            "allocated": 0 if legacy else "0", "in_stock": True, "is_building": False,
            "child_items": 0 if legacy else "0", "installed_items": 0 if legacy else "0",
        }
        value = {"pk": 7, "template": 5, "data": "10k",
                 **({"part": 42} if legacy else {"model_type": "part.part", "model_id": 42, "note": ""})}
        return {
            "stock": [{"pk": 9, "part": 42, "location": 2,
                       "quantity": 10 if legacy else "10", "batch": "B1",
                       "serial": None, "status": 10, **lifecycle, "build": None}],
            "parts": [{"pk": 42, "name": "Fixture resistor", "description": "synthetic",
                       "IPN": "R-01", "category": 11, "active": True,
                       "trackable": False, "virtual": False}],
            "locations": [
                {"pk": 1, "name": "Cabinet", "parent": None, "structural": True, "external": False},
                {"pk": 2, "name": "A-01", "parent": 1, "structural": False, "external": False},
                {"pk": 3, "name": "A-02", "parent": 1, "structural": False, "external": False},
            ],
            "categories": [
                {"pk": 1, "name": "Root", "parent": None, "description": "", "structural": True},
                {"pk": 11, "name": "Resistors", "parent": 1, "description": "", "structural": False},
                {"pk": 12, "name": "Fixture components", "parent": 1, "description": "", "structural": False},
            ],
            "templates": [{"pk": 5, "name": "Resistance", "units": "Ω", "description": "",
                           "checkbox": False, "choices": "",
                           **({} if legacy else {"model_type": "part.part", "enabled": True, "selectionlist": None})}],
            "relations": [],
            "parameters": [value],
            "attachments": [],
            "companies": [
                {"pk": 1, "name": "Fixture Manufacturer", "currency": "USD",
                 "is_manufacturer": True, "is_supplier": False,
                 "website": "https://manufacturer.example", "description": ""},
                {"pk": 2, "name": "Fixture Supplier", "currency": "USD",
                 "is_manufacturer": False, "is_supplier": True,
                 "website": "https://supplier.example", "description": ""},
            ],
            "manufacturerParts": [],
            "supplierParts": [],
            "metadata": {"unrelated": "preserve"},
        }
    return {
        "stock": [{"pk": 9, "part": 42, "location": 2,
                   "quantity": 10 if legacy else "10",
                   "batch": None, "serial": None, "status": 10}],
        "parts": [{"pk": 42, "name": "Fixture resistor", "description": "synthetic",
                   "IPN": "R-01", "category": 11, "active": True,
                   "trackable": False, "virtual": False}],
        "locations": [
            {"pk": 1, "name": "Cabinet", "parent": None, "structural": True, "external": False},
            {"pk": 2, "name": "A-01", "parent": 1, "structural": False, "external": False},
        ],
        "categories": [{"pk": 11, "name": "Resistors", "parent": None}],
    }


def http_rows(events):
    rows = []
    for event in events:
        row = {key: event[key] for key in ("method", "path", "status", "count", "body", "query")
               if key in event}
        rows.append(row)
    return rows


def required_events(events, required):
    actual = []
    for method, pattern, status, normalized in required:
        matches = [event for event in events if event.get("method") == method
                   and re.fullmatch(pattern, event.get("path", ""))
                   and event.get("status") == status]
        if not matches:
            raise AssertionError("required browser HTTP event missing")
        actual.append({"method": method, "path": normalized, "status": status})
    return actual


def run_browser_case(ctx, case, api):
    screenshot = ctx.artifacts / "failure.png"
    command = [sys.executable, str(ROOT / "tests/issue200-browser-contract.py"),
               "--api", str(api), "--case", case]
    proc = subprocess.run(command, cwd=ROOT, capture_output=True, text=True,
                          encoding="utf-8", timeout=240,
                          env={**os.environ, "STUDIO_CASE_FAILURE_SCREENSHOT": str(screenshot), "STUDIO_CASE_ARTIFACT_DIR": str(ctx.artifacts)})
    records = []
    for line in proc.stdout.splitlines():
        if line.startswith("ISSUE200_BROWSER "):
            records.append(json.loads(line.removeprefix("ISSUE200_BROWSER ")))
    if len(records) != 1:
        raise AssertionError("targeted browser adapter did not emit exactly one case record")
    evidence = records[0]
    if evidence.get("caseId") != case or evidence.get("apiVersion") != api:
        raise AssertionError("targeted browser evidence identity mismatch")
    if proc.returncode != 0 or evidence.get("status") != "PASS":
        failure = evidence.get("failure") if isinstance(evidence.get("failure"), dict) else {}
        diagnostic = {
            "caseId": case, "apiVersion": api, "returnCode": proc.returncode,
            "status": evidence.get("status"), "errorType": failure.get("type"),
            "sourceLines": failure.get("lines", []),
            "gateway": [{"method": row.get("method"), "path": row.get("path"), "status": row.get("status")}
                        for row in evidence.get("gateway", [])],
            "upstream": [{"method": row.get("method"), "path": row.get("path"), "status": row.get("status")}
                         for row in evidence.get("inventory", [])],
        }
        (ctx.artifacts / "browser-child-diagnostic.json").write_text(
            json.dumps(diagnostic, ensure_ascii=False, sort_keys=True), encoding="utf-8")
        ctx.browser_diagnostic(evidence)
        raise AssertionError("targeted real Gateway browser case failed")
    if screenshot.is_file():
        # The child process already wrote a masked synthetic failure screenshot.
        ctx.screenshot = lambda: None

    gateway = http_rows(evidence.get("gateway", []))
    for event in gateway:
        event["path"] = re.sub(
            r"^(/api/v1/native/)[^/]+(/(?:execute|recover))$",
            r"\1:redacted\2",
            event.get("path", ""),
        )
    upstream = http_rows(evidence.get("inventory", []))
    for event in gateway:
        ctx.observe("gateway", event["method"], event["path"], event["status"],
                    count=event.get("count", 1),
                    **{key: event[key] for key in ("body", "query") if key in event})
    for event in upstream:
        ctx.observe("upstream", event["method"], event["path"], event["status"],
                    count=event.get("count", 1),
                    **{key: event[key] for key in ("body", "query") if key in event})
    ctx.expect_http("gateway", gateway)
    ctx.expect_http("upstream", upstream)

    initial = initial_state(api, case)
    final = deepcopy(initial)
    inventory_writes = sum(event["method"] != "GET" for event in upstream)
    ai_events = evidence.get("ai", [])
    if case == "GW-01":
        expected_gateway = [
            ("GET", r"/api/v1/health", 200, "/api/v1/health"),
            ("GET", r"/api/v1/setup/status", 200, "/api/v1/setup/status"),
        ]
        expected_upstream = []
        operation = {"setupCompleted": True, "tlsVerified": True}
        response = {"healthStatus": 200, "setupStatus": 200}
        ui = {"setupFormCompleted": True, "providersVisible": True}
        journal = None
        readback = {"inventoryWrites": 0}
        side_effects = 0
        if evidence.get("final") != initial:
            raise AssertionError("Gateway health/setup changed inventory")
    elif case == "GW-02":
        expected_gateway = [
            ("PUT", r"/api/v1/admin/connections/inventree", 200, "/api/v1/admin/connections/inventree"),
            ("PUT", r"/api/v1/admin/connections/ai", 200, "/api/v1/admin/connections/ai"),
            ("POST", r"/api/v1/admin/connections/inventree/test", 200, "/api/v1/admin/connections/inventree/test"),
            ("POST", r"/api/v1/admin/connections/ai/test", 200, "/api/v1/admin/connections/ai/test"),
        ]
        expected_upstream = [
            ("GET", r"/api/", 200, "/api/"),
            ("GET", r"/api/schema/", 200, "/api/schema/"),
            ("GET", r"/api/stock/location/", 200, "/api/stock/location/"),
        ]
        operation = {"configuredProviders": ["inventree", "ai"]}
        response = {"inventreeVerified": True, "aiVerified": True}
        ui = {"inventreeReadOnly": True, "aiTextOnly": True}
        journal = None
        readback = {"inventoryWrites": 0}
        side_effects = 0
        if evidence.get("final") != initial:
            raise AssertionError("connection configuration changed inventory")
    elif case == "GW-03":
        expected_gateway = [
            ("POST", r"/api/v1/auth/logout", 200, "/api/v1/auth/logout"),
            ("POST", r"/api/v1/auth/login", 401, "/api/v1/auth/login"),
            ("POST", r"/api/v1/auth/login", 200, "/api/v1/auth/login"),
        ]
        expected_upstream = []
        operation = {"authFlow": "logout-invalid-login-valid-login"}
        response = {"invalidLoginStatus": 401, "validLoginStatus": 200}
        ui = {"invalidLoginRejected": True, "validLoginRestored": True}
        journal = None
        readback = {"inventoryWrites": 0}
        side_effects = 0
        if evidence.get("final") != initial:
            raise AssertionError("authentication flow changed inventory")
    elif case == "ERR-01":
        expected_gateway = [("POST", r"/api/v1/native/prepare", 502, "/api/v1/native/prepare")]
        expected_upstream = [("GET", r"/api/stock/", 503, "/api/stock/")]
        operation = {"kind": "receive-existing-part", "partId": 42, "quantity": 3}
        response = evidence.get("response")
        ui = {"errorVisible": True, "retryAvailable": True, "inventoryUnchanged": True}
        journal = {"state": "not-created", "writeReserved": False}
        readback = {"inventoryWrites": 0}
        side_effects = 0
        if evidence.get("final") != initial:
            raise AssertionError("upstream read failure changed inventory")
    elif case == "ERR-02":
        expected_gateway = [
            ("POST", r"/api/v1/native/prepare", 201, "/api/v1/native/prepare"),
            ("POST", r"/api/v1/native/[0-9a-f-]+/execute", 200, "/api/v1/native/:operation/execute"),
            ("POST", r"/api/v1/native/[0-9a-f-]+/recover", 200, "/api/v1/native/:operation/recover"),
        ]
        expected_upstream = [("POST", r"/api/stock/transfer/", None, "/api/stock/transfer/")]
        operation = {"kind": "transfer-stock", "stockItemId": 9, "sourceId": 2,
                     "targetId": 3, "quantity": 10, "lostAcknowledgement": True}
        response = {"state": "unknown", "recoveryState": "unknown", "transferWrites": 1}
        ui = {"recoveryAction": "仅重新读回", "noReplay": True}
        journal = {"state": "unknown", "result": "unknown"}
        final["stock"][0]["location"] = 3
        readback = {"transferWrites": 1, "inventoryWrites": 1}
        side_effects = 1
        if evidence.get("final") != final:
            raise AssertionError("lost acknowledgement recovery replayed or lost the transfer")
    elif case == "ERR-03":
        expected_gateway = [
            ("POST", r"/api/v1/native-context/queue", 200, "/api/v1/native-context/queue"),
            ("POST", r"/api/v1/native/prepare", 201, "/api/v1/native/prepare"),
            ("POST", r"/api/v1/native/[0-9a-f-]+/execute", 200, "/api/v1/native/:operation/execute"),
            ("POST", r"/api/v1/native-context/queue", 200, "/api/v1/native-context/queue"),
            ("POST", r"/api/v1/native/prepare", 201, "/api/v1/native/prepare"),
            ("POST", r"/api/v1/native/[0-9a-f-]+/execute", 200, "/api/v1/native/:operation/execute"),
        ]
        expected_upstream = [
            ("POST", r"/api/stock/", 201, "/api/stock/"),
            ("POST", r"/api/stock/", 503, "/api/stock/"),
        ]
        operation = {"kind": "batch-receipt", "items": 3,
                     "allocations": [{"locationId": 2, "quantity": 1},
                                     {"locationId": 3, "quantity": 2},
                                     {"locationId": 4, "quantity": 3}]}
        response = {"verifiedBeforeFailure": 1, "failedUpstreamStatus": 503, "remainingNotExecuted": 1}
        ui = {"partialResultVisible": True, "remainingQueueStopped": True, "noReplay": True}
        journal = [{"state": "verified", "result": "verified"}, {"state": "unknown", "result": "unknown"}]
        final["stock"].append({**final["stock"][0], "pk": 10, "location": 2,
                               "quantity": 1 if api == 232 else "1", "batch": None})
        readback = {"inventoryWrites": 1, "createdStockItems": 1}
        side_effects = 2
        if evidence.get("final") != final:
            raise AssertionError("batch rejection executed more than the verified first receipt")
    elif case == "UPG-01":
        expected_gateway = [
            ("POST", r"/api/v1/native/prepare", 201, "/api/v1/native/prepare"),
            ("POST", r"/api/v1/native/[0-9a-f-]+/execute", 200, "/api/v1/native/:operation/execute"),
            ("GET", r"/api/v1/setup/status", 200, "/api/v1/setup/status"),
        ]
        expected_upstream = [
            ("POST", r"/api/stock/", 201, "/api/stock/"),
            ("GET", r"/api/stock/", 200, "/api/stock/"),
        ]
        operation = {"kind": "receive-existing-part", "partId": 42, "quantity": 3,
                     "gatewayRestarted": True}
        response = {"stateBeforeRestart": "verified", "stateAfterRestart": "verified"}
        ui = {"preparedOperationRestored": True, "verifiedReadbackVisible": True}
        journal = {"state": "verified", "result": "verified"}
        final["stock"].append({**final["stock"][0], "pk": 10, "location": 2,
                               "quantity": 3 if api == 232 else "3", "batch": None})
        readback = {"inventoryWrites": 1, "quantity": 13}
        side_effects = 1
        if evidence.get("final") != final:
            raise AssertionError("Gateway restart lost or duplicated a verified receipt")
    elif case == "VIS-01":
        expected_gateway = [("GET", r"/api/v1/setup/status", 200, "/api/v1/setup/status")]
        expected_upstream = []
        operation = {"screenshots": ["mobile", "desktop"]}
        response = evidence.get("response")
        ui = {"mobileNoOverflow": True, "desktopNoOverflow": True, "workspaceVisible": True}
        journal = None
        readback = {"inventoryWrites": 0}
        side_effects = 0
        if evidence.get("final") != initial:
            raise AssertionError("visual screenshot case changed inventory")
    elif case == "READ-01":
        expected_gateway = [
            ("GET", r"/api/v1/parts", 200, "/api/v1/parts"),
            ("GET", r"/api/v1/parts/42", 200, "/api/v1/parts/42"),
            ("GET", r"/api/v1/stock", 200, "/api/v1/stock"),
        ]
        expected_upstream = [
            ("GET", r"/api/part/", 200, "/api/part/"),
            ("GET", r"/api/stock/", 200, "/api/stock/"),
        ]
        operation = {"part": 42, "stock": 9, "writeEnabled": False}
        response = {"partFound": True, "stockId": 9, "quantity": 10}
        ui = {"locationStockVisible": True, "partDetailVisible": True, "writeDisabled": True}
        journal = None
        readback = {"stock": initial["stock"], "inventoryWrites": 0}
        side_effects = 0
        if evidence.get("final") != initial:
            raise AssertionError("read-only browser case changed fixture state")
    elif case == "READ-02":
        parameter_path = r"/api/part/parameter/" if api == 232 else r"/api/parameter/"
        parameter_template_path = r"/api/part/parameter/template/" if api == 232 else r"/api/parameter/template/"
        expected_gateway = [
            ("GET", r"/api/v1/parameters", 200, "/api/v1/parameters"),
            ("GET", r"/api/v1/parts", 200, "/api/v1/parts"),
            ("GET", r"/api/v1/stock", 200, "/api/v1/stock"),
        ]
        expected_upstream = [
            ("GET", parameter_template_path, 200, parameter_template_path),
            ("GET", r"/api/part/", 200, "/api/part/"),
            ("GET", parameter_path, 200, parameter_path),
            ("GET", r"/api/stock/", 200, "/api/stock/"),
        ]
        operation = {"templateId": 5, "operator": "gte", "value": "20kΩ", "numeric": True}
        response = {"matchedPartIds": [43], "unknownCount": 1}
        ui = {"matchedOnlyVisible": True, "unknownNoticeVisible": True}
        journal = None
        readback = {"matchedPartIds": [43], "inventoryWrites": 0}
        side_effects = 0
        if evidence.get("final") != initial:
            raise AssertionError("parameter filter changed fixture state")
    elif case == "READ-03":
        metadata_path = r"/api/stock/location/1/metadata/" if api == 232 else r"/api/metadata/stocklocation/1/"
        expected_gateway = [
            ("GET", r"/api/v1/metadata", 200, "/api/v1/metadata"),
            ("GET", r"/api/v1/stock", 502, "/api/v1/stock"),
            ("GET", r"/api/v1/stock", 200, "/api/v1/stock"),
        ]
        expected_upstream = [
            ("GET", metadata_path, 200, metadata_path),
            ("GET", r"/api/stock/", 503, "/api/stock/"),
            ("GET", r"/api/stock/", 200, "/api/stock/"),
        ]
        operation = {"rootId": 1, "degradedStockRead": True, "recoveredStockRead": True}
        response = {"cabinetName": "Cab-Read", "leafCount": 2, "stockId": 9, "quantity": 10}
        ui = {"layoutPreservedOnFailure": True, "unknownAlertVisible": True, "writeDisabled": True}
        journal = None
        readback = {"cabinet": initial["metadata"], "stock": initial["stock"], "inventoryWrites": 0}
        side_effects = 0
        if evidence.get("final") != initial:
            raise AssertionError("cabinet layout/stock read changed fixture state")
    elif case == "AI-01":
        expected_gateway = [
            ("POST", r"/api/v1/photo-intake/recognize", 200, "/api/v1/photo-intake/recognize"),
        ]
        expected_upstream = []
        operation = {"hasImage": True, "writeEnabled": False}
        response = {"requiresReview": True, "writeEnabled": False, "quantity": 10}
        ui = {"draftVisible": True, "reviewUnchecked": True}
        journal = None
        readback = {"stock": initial["stock"], "inventoryWrites": 0}
        side_effects = 0
        if evidence.get("final") != initial or len(ai_events) != 1 or ai_events[0].get("hasImage") is not True:
            raise AssertionError("AI photo draft did not preserve zero-write inventory boundary")
    elif case == "STOCK-01":
        expected_gateway = [
            ("POST", r"/api/v1/native/prepare", 201, "/api/v1/native/prepare"),
            ("POST", r"/api/v1/native/[0-9a-f-]+/execute", 200, "/api/v1/native/:operation/execute"),
            ("POST", r"/api/v1/native-context/queue", 200, "/api/v1/native-context/queue"),
        ]
        expected_upstream = [
            ("POST", r"/api/stock/", 201, "/api/stock/"),
            ("GET", r"/api/stock/", 200, "/api/stock/"),
        ]
        operation = {"part": 42, "location": 2, "quantity": 3}
        response = {"journalState": "verified", "operationStatus": "verified"}
        ui = {"reviewVisible": True, "executeInitiallyDisabled": True,
              "verifiedNotice": True, "refreshedQuantity": 13}
        journal = {"state": "verified", "result": "verified"}
        final["stock"].append({**final["stock"][0], "pk": 10,
                               "quantity": 3 if api == 232 else "3"})
        readback = {"stock": final["stock"], "inventoryWrites": 1}
        side_effects = 1
        if evidence.get("journal") != journal or evidence.get("final") != final:
            raise AssertionError("approved receipt did not produce exact verified readback")
    elif case == "DEF-06":
        expected_gateway = [
            ("POST", r"/api/v1/native/prepare", 201, "/api/v1/native/prepare"),
            ("POST", r"/api/v1/native/[0-9a-f-]+/execute", 200, "/api/v1/native/:operation/execute"),
            ("POST", r"/api/v1/native-context/queue", 200, "/api/v1/native-context/queue"),
        ]
        expected_upstream = [
            ("POST", r"/api/part/", 201, "/api/part/"),
            ("GET", r"/api/part/", 200, "/api/part/"),
        ]
        operation = {"kind": "csv-import", "selectedRows": [6], "categoryId": 12}
        response = {"httpStatus": 200, "state": "verified", "result": "verified"}
        ui = {"acceptedPart": "FIX-CSV-1", "duplicateRowDisabled": True}
        journal = {"state": "verified", "result": "verified"}
        final["parts"].append({"pk": 43, "name": "CSV accepted", "description": "a,b",
                               "IPN": "FIX-CSV-1", "category": 12, "units": "", "component": True})
        readback = [
            {"pk": 42, "IPN": "R-01", "name": "Fixture resistor", "category": 11, "description": "synthetic"},
            {"pk": 43, "IPN": "FIX-CSV-1", "name": "CSV accepted", "category": 12, "description": "a,b"},
        ]
        side_effects = 1
        if evidence.get("journal") != journal or evidence.get("final") != final:
            raise AssertionError("CSV Part creation did not produce exact verified readback")
    else:
        raise AssertionError("unsupported browser case")

    actual_gateway = required_events(evidence.get("gateway", []), expected_gateway)
    actual_upstream = required_events(evidence.get("inventory", []), expected_upstream)
    expected_gateway_rows = [{"method": method, "path": normalized, "status": status}
                             for method, _pattern, status, normalized in expected_gateway]
    expected_upstream_rows = [{"method": method, "path": normalized, "status": status}
                              for method, _pattern, status, normalized in expected_upstream]
    ctx.equal("initial", initial, evidence.get("initial"))
    ctx.equal("operation", operation, evidence.get("operation"))
    ctx.equal("requests", {"gateway": expected_gateway_rows, "upstream": expected_upstream_rows},
              {"gateway": actual_gateway, "upstream": actual_upstream})
    ctx.equal("response", response, evidence.get("response"))
    ctx.equal("state", final, evidence.get("final"))
    ctx.equal("journal", journal, evidence.get("journal"))
    ctx.equal("readback", readback, evidence.get("readback"))
    ctx.equal("ui", ui, evidence.get("ui"))
    ctx.equal("side_effects", side_effects, inventory_writes)
    return evidence


def register(registry):
    for api in VERSIONS:
        for case in CASES:
            registry.add(case, api, lambda ctx, case=case, api=api: run_browser_case(ctx, case, api))
