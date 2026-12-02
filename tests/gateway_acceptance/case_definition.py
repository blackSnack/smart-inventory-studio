"""Independent dual-version browser E2E for CSV identity lookup and reviewed Part creation."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PART_BODY = {
    "IPN": "FIX-CSV-1", "name": "CSV accepted", "description": "a,b",
    "category": 12, "units": "pcs", "active": True, "virtual": False,
    "trackable": False, "is_template": False, "assembly": False,
    "component": True, "copy_category_parameters": False,
}


def _run(ctx):
    command = [sys.executable, str(ROOT / "tests/issue200-browser-contract.py"),
               "--api", str(ctx.version), "--case", "DEF-06"]
    try:
        proc = subprocess.run(command, cwd=ROOT, env={**os.environ, "STUDIO_CASE_ARTIFACT_DIR": str(ctx.artifacts)}, capture_output=True,
                              text=True, encoding="utf-8", timeout=300)
    except subprocess.TimeoutExpired:
        raise AssertionError("independent CSV import browser case timed out") from None
    lines = [line.removeprefix("ISSUE200_BROWSER ")
             for line in proc.stdout.splitlines() if line.startswith("ISSUE200_BROWSER ")]
    if not lines:
        raise AssertionError("independent CSV import browser evidence missing")
    evidence = json.loads(lines[-1])
    if proc.returncode != 0 or evidence.get("status") != "PASS":
        ctx.browser_diagnostic(evidence)
        raise AssertionError("independent CSV import browser case failed")

    initial_parts = [{"pk": 42, "IPN": "R-01", "name": "Fixture resistor",
                      "category": 11, "description": "synthetic"}]
    final_parts = initial_parts + [{"pk": 43, "IPN": "FIX-CSV-1", "name": "CSV accepted",
                                    "category": 12, "description": "a,b"}]
    actual_initial = [{"pk": p["pk"], "IPN": p["IPN"], "name": p["name"],
                       "category": p["category"], "description": p.get("description", "")}
                      for p in evidence["initial"]["parts"]]
    initial_stock = [{"pk": 9, "part": 42, "location": 2, "quantity": "10", "batch": "B1"}]
    actual_initial_stock = [{"pk": row["pk"], "part": row["part"], "location": row["location"],
                             "quantity": str(row["quantity"]), "batch": row.get("batch")}
                            for row in evidence["initial"]["stock"]]
    actual_final_stock = [{"pk": row["pk"], "part": row["part"], "location": row["location"],
                           "quantity": str(row["quantity"]), "batch": row.get("batch")}
                          for row in evidence["final"]["stock"]]
    actual_final = evidence["readback"]
    actual_lookups = {}
    for row in evidence["inventory"]:
        if row["method"] == "GET" and row["path"] == "/api/part/" and ("search" in row["query"] or "IPN" in row["query"]):
            key = row["query"].get("search", row["query"].get("IPN"))
            actual_lookups[key] = {"method": "GET", "path": "/api/part/",
                                   "query": {"search": key}, "status": row["status"]}
    expected_lookups = [
        {"method": "GET", "path": "/api/part/", "query": {"search": "R-01"}, "status": 200},
        {"method": "GET", "path": "/api/part/", "query": {"search": "FIX-CSV-1"}, "status": 200},
        {"method": "GET", "path": "/api/part/", "query": {"search": "FIX-CSV-2"}, "status": 200},
        {"method": "GET", "path": "/api/part/", "query": {"search": "FAIL-LOOKUP"}, "status": 503},
    ]
    actual_lookup_rows = [actual_lookups[key] for key in sorted(actual_lookups)]
    expected_lookup_rows = sorted(expected_lookups, key=lambda row: row["query"]["search"])
    actual_writes = evidence["sideEffects"]
    expected_write = {"method": "POST", "path": "/api/part/", "status": 201,
                      "body": {**PART_BODY, **({"minimum_stock": 0} if ctx.version == 232 else {})}, "query": {}}
    actual_write_rows = [{**row, "query": {}} for row in actual_writes]

    gateway = []
    for row in evidence["gateway"]:
        if row["method"] == "POST" and (
            row["path"] == "/api/v1/native/prepare" or
            re.fullmatch(r"/api/v1/native/[^/]+/execute", row["path"])
        ):
            gateway.append({"method": row["method"], "path": row["path"], "status": row["status"]})
    expected_gateway = [
        {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
        {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
    ]
    actual_gateway_for_compare = [
        {"method": row["method"],
         "path": "/api/v1/native/:redacted/execute" if row["path"].endswith("/execute") else row["path"],
         "status": row["status"]}
        for row in gateway
    ]

    ctx.equal("initial", {"parts": initial_parts, "stock": initial_stock},
              {"parts": actual_initial, "stock": actual_initial_stock})
    ctx.equal("operation", {"kind": "csv-import", "selectedRows": [6], "categoryId": 12},
              evidence["operation"])
    ctx.equal("requests", {"gateway": expected_gateway,
                           "ipnLookups": expected_lookup_rows,
                           "upstreamWrite": [expected_write]},
              {"gateway": actual_gateway_for_compare,
               "ipnLookups": actual_lookup_rows,
               "upstreamWrite": actual_write_rows})
    ctx.equal("response", {"httpStatus": 200, "state": "verified", "result": "verified"},
              evidence["response"])
    ctx.equal("state", {"parts": final_parts, "stock": initial_stock},
              {"parts": actual_final, "stock": actual_final_stock})
    ctx.equal("journal", {"state": "verified", "result": "verified"}, evidence["journal"])
    ctx.equal("readback", final_parts, actual_final)
    ctx.equal("ui", {"acceptedPart": "FIX-CSV-1", "duplicateRowDisabled": True}, evidence["ui"])
    ctx.equal("side_effects", [expected_write], actual_write_rows)

    for row in gateway:
        ctx.observe("gateway", row["method"], row["path"], row["status"])
    for row in actual_lookup_rows:
        ctx.observe("upstream", row["method"], row["path"], row["status"], query=row["query"])
    for row in actual_write_rows:
        ctx.observe("upstream", row["method"], row["path"], row["status"],
                    query=row["query"], body=row["body"])
    ctx.expect_http("gateway", expected_gateway)
    ctx.expect_http("upstream", expected_lookup_rows + [expected_write])


def _browser_evidence(ctx, case):
    command = [sys.executable, str(ROOT / "tests/issue200-browser-contract.py"),
               "--api", str(ctx.version), "--case", case]
    proc = subprocess.run(command, cwd=ROOT, env={**os.environ, "STUDIO_CASE_ARTIFACT_DIR": str(ctx.artifacts)}, capture_output=True,
                          text=True, encoding="utf-8", timeout=360)
    lines = [line.removeprefix("ISSUE200_BROWSER ")
             for line in proc.stdout.splitlines() if line.startswith("ISSUE200_BROWSER ")]
    if not lines:
        raise AssertionError(case + " browser evidence missing")
    evidence = json.loads(lines[-1])
    if proc.returncode != 0 or evidence.get("status") != "PASS":
        ctx.browser_diagnostic(evidence)
        raise AssertionError(case + " browser case failed")
    return evidence


def _gateway_events(evidence, count):
    rows = [row for row in evidence["gateway"] if row["method"] == "POST" and (
        row["path"] == "/api/v1/native/prepare" or
        re.fullmatch(r"/api/v1/native/[^/]+/execute", row["path"]))]
    if len(rows) != count * 2:
        raise AssertionError("unexpected " + str(len(rows)) + " native prepare/execute requests")
    actual = [{"method": row["method"],
               "path": "/api/v1/native/:redacted/execute" if row["path"].endswith("/execute") else row["path"],
               "status": row["status"]} for row in rows]
    expected = []
    for _ in range(count):
        expected.extend([
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
        ])
    return rows, actual, expected


def _observe_writes(ctx, gateway, writes, expected_gateway, expected_writes):
    for row in gateway:
        ctx.observe("gateway", row["method"], row["path"], row["status"])
    for row in writes:
        ctx.observe("upstream", row["method"], row["path"], row["status"],
                    query=row.get("query", {}), body=row.get("body"))
    ctx.expect_http("gateway", expected_gateway)
    ctx.expect_http("upstream", expected_writes)


def _run_category(ctx):
    e = _browser_evidence(ctx, "DEF-01")
    initial = [
        {"pk": 1, "name": "Root", "parent": None, "description": "", "structural": True},
        {"pk": 11, "name": "Resistors", "parent": 1, "description": "", "structural": False},
    ]
    final = initial + [{"pk": 12, "name": "Fixture components", "parent": 1,
                        "description": "", "structural": False}]
    expected_write = {"method": "POST", "path": "/api/part/category/", "status": 201,
                      "body": {"name": "Fixture components", "parent": 1,
                               "description": "", "structural": False}, "query": {}}
    writes = [{**row, "query": {}} for row in e["sideEffects"]]
    gateway, actual_gateway, expected_gateway = _gateway_events(e, 1)
    ctx.equal("initial", initial, e["initial"]["categories"])
    ctx.equal("operation", {"kind": "create-category", "parentId": 1,
                            "name": "Fixture components"}, e["operation"])
    ctx.equal("requests", {"gateway": expected_gateway, "upstream": [expected_write]},
              {"gateway": actual_gateway, "upstream": writes})
    ctx.equal("response", {"httpStatus": 200, "state": "verified", "result": "verified"}, e["response"])
    ctx.equal("state", final, e["final"]["categories"])
    ctx.equal("journal", {"state": "verified", "result": "verified"}, e["journal"])
    ctx.equal("readback", final, e["readback"])
    ctx.equal("ui", {"createdCategoryVisible": True}, e["ui"])
    ctx.equal("side_effects", [expected_write], writes)
    _observe_writes(ctx, gateway, writes, expected_gateway, [expected_write])


def _run_association(ctx):
    e = _browser_evidence(ctx, "DEF-04")
    body = ({"category": 12, "parameter_template": 5, "default_value": ""}
            if ctx.version == 232 else
            {"category": 12, "template": 5, "default_value": ""})
    expected_write = {"method": "POST", "path": "/api/part/category/parameters/",
                      "status": 201, "body": body, "query": {}}
    expected_relation = {"pk": 20, **body}
    writes = [{**row, "query": {}} for row in e["sideEffects"]]
    gateway, actual_gateway, expected_gateway = _gateway_events(e, 1)
    initial_categories = [
        {"pk": 1, "name": "Root", "parent": None, "description": "", "structural": True},
        {"pk": 11, "name": "Resistors", "parent": 1, "description": "", "structural": False},
        {"pk": 12, "name": "Fixture components", "parent": 1, "description": "", "structural": False},
    ]
    ctx.equal("initial", {"categories": initial_categories,
                          "templates": [{"pk": 5, "name": "Resistance", "units": "Ω",
                                         "description": "", "checkbox": False, "choices": "",
                                         **({"model_type": "part.part", "enabled": True, "selectionlist": None}
                                            if ctx.version == 570 else {})}],
                          "relations": []},
              {"categories": e["initial"]["categories"], "templates": e["initial"]["templates"],
               "relations": e["initial"]["relations"]})
    ctx.equal("operation", {"kind": "associate-category-template", "categoryId": 12,
                            "templateId": 5, "categoryKey": "resistor.smd",
                            "fieldKey": "resistance"}, e["operation"])
    ctx.equal("requests", {"gateway": expected_gateway, "upstream": [expected_write]},
              {"gateway": actual_gateway, "upstream": writes})
    ctx.equal("response", {"httpStatus": 200, "state": "verified", "result": "verified"}, e["response"])
    ctx.equal("state", [expected_relation], e["final"]["relations"])
    ctx.equal("journal", {"state": "verified", "result": "verified"}, e["journal"])
    ctx.equal("readback", [expected_relation], e["readback"])
    ctx.equal("ui", {"associationVerified": True}, e["ui"])
    ctx.equal("side_effects", [expected_write], writes)
    _observe_writes(ctx, gateway, writes, expected_gateway, [expected_write])


def _run_template(ctx):
    e = _browser_evidence(ctx, "DEF-02")
    path = "/api/part/parameter/template/" if ctx.version == 232 else "/api/parameter/template/"
    base = {"name": "Fixture rating", "units": "V", "description": "",
            "checkbox": False, "choices": ""}
    if ctx.version == 570:
        base.update({"model_type": "part.part", "enabled": True, "selectionlist": None})
    expected_write = {"method": "POST", "path": path, "status": 201,
                      "body": base, "query": {}}
    templates = e["readback"]
    actual_template = templates[-1]
    expected_template = {"pk": 6, **base}
    projection_keys = ["pk", "name", "units", "description", "checkbox", "choices"]
    if ctx.version == 570:
        projection_keys += ["model_type", "enabled", "selectionlist"]
    actual_projection = [{key: row[key] for key in projection_keys if key in row} for row in templates]
    expected_projection = [{key: row[key] for key in projection_keys if key in row}
                           for row in e["initial"]["templates"]] + [
        {key: expected_template[key] for key in projection_keys if key in expected_template}]
    writes = [{**row, "query": {}} for row in e["sideEffects"]]
    gateway, actual_gateway, expected_gateway = _gateway_events(e, 1)
    initial_template = {"pk": 5, "name": "Resistance", "units": "Ω",
                        "description": "", "checkbox": False, "choices": ""}
    if ctx.version == 570:
        initial_template.update({"model_type": "part.part", "enabled": True, "selectionlist": None})
    actual_initial = [{key: row[key] for key in projection_keys if key in row}
                      for row in e["initial"]["templates"]]
    ctx.equal("initial", [initial_template], actual_initial)
    ctx.equal("operation", {"kind": "create-parameter-template",
                            "name": "Fixture rating", "units": "V"}, e["operation"])
    ctx.equal("requests", {"gateway": expected_gateway, "upstream": [expected_write]},
              {"gateway": actual_gateway, "upstream": writes})
    ctx.equal("response", {"httpStatus": 200, "state": "verified", "result": "verified"}, e["response"])
    ctx.equal("state", expected_projection, actual_projection)
    ctx.equal("journal", {"state": "verified", "result": "verified"}, e["journal"])
    ctx.equal("readback", expected_projection, actual_projection)
    ctx.equal("ui", {"createdTemplateVisible": True}, e["ui"])
    ctx.equal("side_effects", [expected_write], writes)
    _observe_writes(ctx, gateway, writes, expected_gateway, [expected_write])


def _run_batch(ctx):
    e = _browser_evidence(ctx, "DEF-03")
    initial_parts = [{"pk": 42, "IPN": "R-01", "name": "Fixture resistor",
                      "category": 11, "description": "synthetic"}]
    final_parts = initial_parts + [
        {"pk": 43, "IPN": "FIX-BATCH-0", "name": "Fixture part 0", "category": 12, "description": ""},
        {"pk": 44, "IPN": "FIX-BATCH-1", "name": "Fixture part 1", "category": 12, "description": ""},
    ]
    initial_stock = [{"pk": 9, "part": 42, "location": 2, "quantity": "10", "batch": "B1"}]
    actual_initial_parts = [{"pk": row["pk"], "IPN": row["IPN"], "name": row["name"],
                             "category": row["category"], "description": row.get("description", "")}
                            for row in e["initial"]["parts"]]
    actual_final_stock = [{"pk": row["pk"], "part": row["part"], "location": row["location"],
                           "quantity": str(row["quantity"]), "batch": row.get("batch")}
                          for row in e["final"]["stock"]]
    expected_body = {
        "IPN": "", "name": "", "description": "", "category": 12, "units": "pcs",
        "active": True, "virtual": False, "trackable": False, "is_template": False,
        "assembly": False, "component": True, "copy_category_parameters": False,
    }
    expected_writes = []
    for ipn, name in (("FIX-BATCH-0", "Fixture part 0"), ("FIX-BATCH-1", "Fixture part 1")):
        body = {**expected_body, "IPN": ipn, "name": name,
                **({"minimum_stock": 0} if ctx.version == 232 else {})}
        expected_writes.append({"method": "POST", "path": "/api/part/", "status": 201,
                                "body": body, "query": {}})
    writes = [{**row, "query": {}} for row in e["sideEffects"]]
    gateway, actual_gateway, expected_gateway = _gateway_events(e, 2)
    actual_final_parts = e["readback"]
    ctx.equal("initial", {"parts": initial_parts, "stock": initial_stock},
              {"parts": actual_initial_parts,
               "stock": [{"pk": row["pk"], "part": row["part"], "location": row["location"],
                          "quantity": str(row["quantity"]), "batch": row.get("batch")}
                         for row in e["initial"]["stock"]]})
    ctx.equal("operation", {"kind": "batch-create-parts", "categoryId": 12,
                            "parts": [{"IPN": "FIX-BATCH-0", "name": "Fixture part 0"},
                                      {"IPN": "FIX-BATCH-1", "name": "Fixture part 1"}]},
              e["operation"])
    ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_writes},
              {"gateway": actual_gateway, "upstream": writes})
    ctx.equal("response", {"httpStatus": 200, "executions": 2}, e["response"])
    ctx.equal("state", {"parts": final_parts, "stock": initial_stock},
              {"parts": actual_final_parts, "stock": actual_final_stock})
    ctx.equal("journal", [{"state": "verified", "result": "verified"}] * 2, e["journal"])
    ctx.equal("readback", final_parts, actual_final_parts)
    ctx.equal("ui", {"queueCleared": True, "createdParts": 2}, e["ui"])
    ctx.equal("side_effects", expected_writes, writes)
    _observe_writes(ctx, gateway, writes, expected_gateway, expected_writes)


def _run_single_part(ctx):
    e = _browser_evidence(ctx, "DEF-05")
    part_body = {"IPN": "DEF05-NEW", "name": "Synthetic new partial Part",
                 "description": "Created only after exact IPN absence review", "category": 12,
                 "units": "pcs", "active": True, "virtual": False, "trackable": False,
                 "is_template": False, "assembly": False, "component": True,
                 "copy_category_parameters": False}
    if ctx.version == 232:
        part_body["minimum_stock"] = 0
    expected_writes = [
        {"method": "POST", "path": "/api/part/", "status": 201, "body": part_body, "query": {}},
        {"method": "POST", "path": "/api/stock/", "status": 201,
         "body": {"part": 43, "location": 3, "quantity": 4}, "query": {}},
    ]
    writes = [{**row, "query": {}} for row in e["sideEffects"]]
    gateway = [row for row in e["gateway"] if row["method"] == "POST" and (
        row["path"] == "/api/v1/native/prepare" or
        re.fullmatch(r"/api/v1/native/[^/]+/execute", row["path"]))]
    expected_gateway = [
        {"method": "POST", "path": "/api/v1/native/prepare", "status": 409},
        {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
        {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
        {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
        {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
    ]
    actual_gateway = [{"method": row["method"],
                       "path": "/api/v1/native/:redacted/execute" if row["path"].endswith("/execute") else row["path"],
                       "status": row["status"]} for row in gateway]
    parts = e["final"]["parts"]
    part_projection = {"pk": parts[-1]["pk"], "IPN": parts[-1]["IPN"], "name": parts[-1]["name"],
                       "description": parts[-1]["description"], "category": parts[-1]["category"],
                       "units": parts[-1]["units"], "active": parts[-1]["active"], "virtual": parts[-1]["virtual"],
                       "trackable": parts[-1]["trackable"], "is_template": parts[-1]["is_template"],
                       "assembly": parts[-1]["assembly"], "component": parts[-1]["component"]}
    stock_projection = [{"pk": row["pk"], "part": row["part"], "location": row["location"],
                         "quantity": str(row["quantity"])} for row in e["final"]["stock"]]
    initial_parts = [{"pk": 42, "IPN": "R-01", "name": "Fixture resistor",
                      "category": 11, "description": "synthetic"}]
    initial_stock = [{"pk": 9, "part": 42, "location": 2, "quantity": "10", "batch": "B1"}]
    assert len(e["initial"]["parts"]) == 1 and len(e["initial"]["stock"]) == 1
    assert len(parts) == 2 and len(e["final"]["stock"]) == 2
    assert part_projection["IPN"] == "DEF05-NEW"
    assert stock_projection[-1] == {"pk": 10, "part": 43, "location": 3, "quantity": "4"}
    ctx.equal("initial", {"parts": initial_parts, "stock": initial_stock},
              {"parts": [{"pk": row["pk"], "IPN": row["IPN"], "name": row["name"],
                          "category": row["category"], "description": row.get("description", "")}
                         for row in e["initial"]["parts"]],
               "stock": [{"pk": row["pk"], "part": row["part"], "location": row["location"],
                          "quantity": str(row["quantity"]), "batch": row.get("batch")}
                         for row in e["initial"]["stock"]]})
    ctx.equal("operation", {"kind": "create-part-and-receipt", "ipn": "DEF05-NEW",
                            "categoryId": 12, "locationId": 3, "quantity": 4}, e["operation"])
    ctx.equal("response", {"verifiedOperations": 2, "duplicateAttemptStatus": 409},
              {k: e["response"][k] for k in ("verifiedOperations", "duplicateAttemptStatus")})
    ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_writes},
              {"gateway": actual_gateway, "upstream": writes})
    ctx.equal("journal", [{"state": "verified", "result": "verified"}] * 2, e["journal"])
    expected_new_part = {"pk": 43, "IPN": "DEF05-NEW", "name": "Synthetic new partial Part",
                          "description": "Created only after exact IPN absence review",
                          "category": 12, "units": "pcs", "active": True, "virtual": False,
                          "trackable": False, "is_template": False, "assembly": False, "component": True}
    expected_new_stock = {"pk": 10, "part": 43, "location": 3, "quantity": "4"}
    actual_new_part = {key: part_projection[key] for key in expected_new_part}
    actual_new_stock = stock_projection[-1]
    ctx.equal("state", {"newPart": expected_new_part, "newStock": expected_new_stock},
              {"newPart": actual_new_part, "newStock": actual_new_stock})
    ctx.equal("readback", {"newPart": expected_new_part, "newStock": expected_new_stock}, e["readback"])
    ctx.equal("ui", {"duplicateIpnRejected": True, "duplicateWritePrevented": True,
                     "newPartCreated": True, "partIdBoundToReceipt": True,
                     "receiptReadback": True, "singleNewPart": True}, e["ui"])
    ctx.equal("side_effects", expected_writes, writes)
    _observe_writes(ctx, gateway, writes, expected_gateway, expected_writes)


def _run_multi_location_receipt(ctx):
    e = _browser_evidence(ctx, "STOCK-06")
    expected_writes = [
        {"method": "POST", "path": "/api/stock/", "status": 201,
         "body": {"part": 42, "location": 2, "quantity": 3}, "query": {}},
        {"method": "POST", "path": "/api/stock/", "status": 201,
         "body": {"part": 42, "location": 3, "quantity": 7}, "query": {}},
    ]
    writes = [{**row, "query": {}} for row in e["sideEffects"]]
    gateway = [row for row in e["gateway"] if row["method"] == "POST" and (
        row["path"] == "/api/v1/native/prepare" or
        re.fullmatch(r"/api/v1/native/[^/]+/execute", row["path"]))]
    expected_gateway = []
    for _ in range(2):
        expected_gateway.extend([
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
        ])
    actual_gateway = [{"method": row["method"],
                       "path": "/api/v1/native/:redacted/execute" if row["path"].endswith("/execute") else row["path"],
                       "status": row["status"]} for row in gateway]
    initial_stock = [{"pk": row["pk"], "part": row["part"], "location": row["location"],
                      "quantity": str(row["quantity"])} for row in e["initial"]["stock"]]
    final_stock = [{"pk": row["pk"], "part": row["part"], "location": row["location"],
                    "quantity": str(row["quantity"])} for row in e["final"]["stock"]]
    assert len(final_stock) == len(initial_stock) + 2
    added = final_stock[len(initial_stock):]
    ctx.equal("operation", {"kind": "multi-location-receipt", "partId": 42, "totalQuantity": 10,
                            "allocations": [{"locationId": 2, "quantity": 3},
                                            {"locationId": 3, "quantity": 7}]}, e["operation"])
    ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_writes},
              {"gateway": actual_gateway, "upstream": writes})
    ctx.equal("response", {"verifiedOperations": 2},
              {"verifiedOperations": e["response"]["verifiedOperations"]})
    expected_initial = [{"pk": 9, "part": 42, "location": 2, "quantity": "10"}]
    expected_added = [{"pk": 10, "part": 42, "location": 2, "quantity": "3"},
                      {"pk": 11, "part": 42, "location": 3, "quantity": "7"}]
    ctx.equal("initial", expected_initial, initial_stock)
    ctx.equal("state", {"initialStock": expected_initial, "added": expected_added},
              {"initialStock": initial_stock, "added": added})
    ctx.equal("journal", [{"state": "verified", "result": "verified"}] * 2, e["journal"])
    ctx.equal("readback", {"addedStock": expected_added}, e["readback"])
    ctx.equal("ui", {"missingLocationRejected": True, "sumMismatchRejected": True,
                     "perItemApproval": True, "twoLocationsReadBack": True,
                     "totalQuantityPreserved": True}, e["ui"])
    ctx.equal("side_effects", expected_writes, writes)
    _observe_writes(ctx, gateway, writes, expected_gateway, expected_writes)


def _run_relations(ctx):
    e = _browser_evidence(ctx, "DEF-07")
    expected_writes = [
        {"method": "POST", "path": "/api/part/category/", "status": 201,
         "body": {"name": "Synthetic Component Group", "parent": 1,
                  "description": "Structural parent for category migration", "structural": True}, "query": {}},
        {"method": "PATCH", "path": "/api/part/category/11/", "status": 200,
         "body": {"parent": 13}, "query": {}},
        {"method": "POST", "path": "/api/company/", "status": 201,
         "body": {"name": "Synthetic New Manufacturer", "currency": "USD",
                  "is_manufacturer": True, "is_supplier": False,
                  "website": "https://manufacturer.example/official",
                  "description": "Synthetic manufacturer"}, "query": {}},
        {"method": "POST", "path": "/api/company/", "status": 201,
         "body": {"name": "Synthetic New Supplier", "currency": "USD",
                  "is_manufacturer": False, "is_supplier": True,
                  "website": "https://supplier.example/official",
                  "description": "Synthetic supplier"}, "query": {}},
        {"method": "POST", "path": "/api/company/part/manufacturer/", "status": 201,
         "body": {"part": 42, "manufacturer": 3, "MPN": "SYN-MPN-42",
                  "link": "https://manufacturer.example/parts/SYN-MPN-42",
                  "description": "Synthetic manufacturer part"}, "query": {}},
        {"method": "POST", "path": "/api/company/part/", "status": 201,
         "body": {"part": 42, "supplier": 4, "SKU": "SYN-SKU-42",
                  "link": "https://supplier.example/SYN-SKU-42",
                  "description": "Synthetic supplier part"}, "query": {}},
    ]
    writes = [{**row, "query": {}} for row in e["sideEffects"]]
    gateway = [row for row in e["gateway"] if row["method"] == "POST" and (
        row["path"] == "/api/v1/native/prepare" or
        re.fullmatch(r"/api/v1/native/[^/]+/execute", row["path"]))]
    expected_gateway = []
    for _ in range(6):
        expected_gateway.extend([
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
        ])
    expected_gateway.extend([{"method": "POST", "path": "/api/v1/native/prepare", "status": 409},
                             {"method": "POST", "path": "/api/v1/native/prepare", "status": 409}])
    actual_gateway = [{"method": row["method"],
                       "path": "/api/v1/native/:redacted/execute" if row["path"].endswith("/execute") else row["path"],
                       "status": row["status"]} for row in gateway]

    initial_categories = [
        {"pk": 1, "name": "Root", "parent": None, "structural": True, "description": ""},
        {"pk": 11, "name": "Resistors", "parent": 1, "structural": False, "description": ""},
        {"pk": 12, "name": "Fixture components", "parent": 1, "structural": False, "description": ""},
    ]
    final_categories = [
        initial_categories[0],
        {"pk": 11, "name": "Resistors", "parent": 13, "structural": False, "description": ""},
        initial_categories[2],
        {"pk": 13, "name": "Synthetic Component Group", "parent": 1, "structural": True,
         "description": "Structural parent for category migration"},
    ]
    initial_parts = [{"pk": 42, "IPN": "R-01", "category": 11}]
    final_parts = initial_parts
    initial_companies = [
        {"pk": 1, "name": "Fixture Manufacturer", "currency": "USD",
         "is_manufacturer": True, "is_supplier": False,
         "website": "https://manufacturer.example", "description": ""},
        {"pk": 2, "name": "Fixture Supplier", "currency": "USD",
         "is_manufacturer": False, "is_supplier": True,
         "website": "https://supplier.example", "description": ""},
    ]
    expected_companies = initial_companies + [
        {"pk": 3, "name": "Synthetic New Manufacturer", "currency": "USD",
         "is_manufacturer": True, "is_supplier": False,
         "website": "https://manufacturer.example/official", "description": "Synthetic manufacturer"},
        {"pk": 4, "name": "Synthetic New Supplier", "currency": "USD",
         "is_manufacturer": False, "is_supplier": True,
         "website": "https://supplier.example/official", "description": "Synthetic supplier"},
    ]
    expected_stock = [{"pk": 9, "part": 42, "location": 2, "quantity": "10", "batch": "B1"}]
    project_stock = lambda rows: [{"pk": row["pk"], "part": row["part"], "location": row["location"],
                                   "quantity": str(row["quantity"]), "batch": row.get("batch")}
                                  for row in rows]
    actual_stock_initial, actual_stock_final = project_stock(e["initial"]["stock"]), project_stock(e["final"]["stock"])
    expected_manufacturer = [{"pk": 1, "part": 42, "manufacturer": 3, "MPN": "SYN-MPN-42",
                              "link": "https://manufacturer.example/parts/SYN-MPN-42",
                              "description": "Synthetic manufacturer part"}]
    expected_supplier = [{"pk": 1, "part": 42, "supplier": 4, "SKU": "SYN-SKU-42",
                          "link": "https://supplier.example/SYN-SKU-42",
                          "description": "Synthetic supplier part"}]
    actual_manufacturer = [{"pk": row["pk"], "part": row["part"], "manufacturer": row["manufacturer"],
                            "MPN": row["MPN"], "link": row["link"], "description": row["description"]}
                           for row in e["final"]["manufacturerParts"]]
    actual_supplier = [{"pk": row["pk"], "part": row["part"], "supplier": row["supplier"],
                        "SKU": row["SKU"], "link": row["link"], "description": row["description"]}
                       for row in e["final"]["supplierParts"]]
    actual_parts = [{"pk": row["pk"], "IPN": row["IPN"], "category": row["category"]}
                    for row in e["final"]["parts"]]
    actual_categories = [{"pk": row["pk"], "name": row["name"], "parent": row["parent"],
                          "structural": row["structural"], "description": row["description"]}
                         for row in e["final"]["categories"]]
    ctx.equal("initial", {"categories": initial_categories, "parts": initial_parts,
                          "companies": initial_companies, "manufacturerParts": [], "supplierParts": [],
                          "stock": expected_stock},
              {"categories": e["initial"]["categories"],
               "parts": [{"pk": row["pk"], "IPN": row["IPN"], "category": row["category"]}
                         for row in e["initial"]["parts"]],
               "companies": e["initial"]["companies"], "manufacturerParts": e["initial"]["manufacturerParts"],
               "supplierParts": e["initial"]["supplierParts"], "stock": actual_stock_initial})
    ctx.equal("operation", {"kind": "category-migration-and-company-relations", "verifiedOperations": 6,
                            "movedCategoryId": 11, "newParentId": 13, "preservedPartId": 42,
                            "duplicateAttemptStatuses": [409, 409]}, e["operation"])
    ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_writes},
              {"gateway": actual_gateway, "upstream": writes})
    ctx.equal("response", {"verifiedOperations": 6, "duplicateAttemptStatuses": [409, 409]},
              {k: e["response"][k] for k in ("verifiedOperations", "duplicateAttemptStatuses")})
    ctx.equal("state", {"categories": final_categories, "parts": final_parts, "companies": expected_companies,
                        "manufacturerParts": expected_manufacturer, "supplierParts": expected_supplier,
                        "stock": expected_stock},
              {"categories": actual_categories, "parts": actual_parts, "companies": e["final"]["companies"],
               "manufacturerParts": actual_manufacturer, "supplierParts": actual_supplier,
               "stock": actual_stock_final})
    ctx.equal("journal", [{"state": "verified", "result": "verified"}] * 6, e["journal"])
    ctx.equal("readback", {"categories": final_categories, "parts": final_parts, "companies": expected_companies,
                           "manufacturerParts": expected_manufacturer, "supplierParts": expected_supplier},
              e["readback"])
    ctx.equal("ui", {"categoryCreated": True, "categoryMoved": True, "partCategoryReferencePreserved": True,
                     "manufacturerCreated": True, "supplierCreated": True,
                     "manufacturerPartReadback": True, "supplierPartReadback": True,
                     "duplicateManufacturerPartRejected": True, "duplicateSupplierSkuRejected": True,
                     "duplicateWritePrevented": True}, e["ui"])
    ctx.equal("side_effects", expected_writes, writes)
    _observe_writes(ctx, gateway, writes, expected_gateway, expected_writes)


def register(registry):
    registry.add("DEF-01", 232, _run_category)
    registry.add("DEF-01", 570, _run_category)
    registry.add("DEF-02", 232, _run_template)
    registry.add("DEF-02", 570, _run_template)
    registry.add("DEF-03", 232, _run_batch)
    registry.add("DEF-03", 570, _run_batch)
    registry.add("DEF-04", 232, _run_association)
    registry.add("DEF-04", 570, _run_association)
    registry.add("DEF-05", 232, _run_single_part)
    registry.add("DEF-05", 570, _run_single_part)
    registry.add("DEF-06", 232, _run)
    registry.add("DEF-06", 570, _run)
    registry.add("DEF-07", 232, _run_relations)
    registry.add("DEF-07", 570, _run_relations)
    registry.add("STOCK-06", 232, _run_multi_location_receipt)
    registry.add("STOCK-06", 570, _run_multi_location_receipt)
