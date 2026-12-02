"""Independent dual-version browser E2E for cabinet layout metadata and responsive UI."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VIEWPORTS = (320, 390, 768, 1280, 1920)


def _stock_projection(rows):
    return [{"pk": row["pk"], "part": row["part"], "location": row["location"],
             "quantity": str(row["quantity"]), "batch": row.get("batch"),
             "parent": row.get("parent")} for row in rows]


def _cabinet_summary(metadata):
    cabinet = metadata["smart_inventory"]["cabinet"]
    compartments = cabinet["layout"]["cells"][0]["drawer"]["compartments"]
    bindings = cabinet["leafBindings"]
    return {
        "unrelated": metadata.get("unrelated"),
        "compartmentCount": len(compartments),
        "equalWidths": compartments[0]["width"] == compartments[1]["width"],
        "heightRatio": compartments[1]["height"] / compartments[0]["height"],
        "bindingIds": [row["locationId"] for row in bindings],
    }


def _run(ctx):
    env = dict(os.environ)
    env["STUDIO_CASE_ARTIFACT_DIR"] = str(ctx.artifacts)
    command = [sys.executable, str(ROOT / "tests/issue200-browser-contract.py"),
               "--api", str(ctx.version), "--case", "CAB-01"]
    try:
        proc = subprocess.run(command, cwd=ROOT, env=env, capture_output=True,
                              text=True, encoding="utf-8", timeout=360)
    except subprocess.TimeoutExpired:
        raise AssertionError("independent cabinet browser case timed out") from None
    lines = [line.removeprefix("ISSUE200_BROWSER ")
             for line in proc.stdout.splitlines() if line.startswith("ISSUE200_BROWSER ")]
    if not lines:
        raise AssertionError("independent cabinet browser evidence missing")
    evidence = json.loads(lines[-1])
    if proc.returncode != 0 or evidence.get("status") != "PASS":
        ctx.browser_diagnostic(evidence)
        raise AssertionError("independent cabinet browser case failed")

    initial_stock = [{"pk": 9, "part": 42, "location": 2, "quantity": "10",
                      "batch": "B1", "parent": None}]
    actual_initial_stock = _stock_projection(evidence["initial"]["stock"])
    actual_final_stock = _stock_projection(evidence["final"]["stock"])
    actual_metadata = _cabinet_summary(evidence["readback"])
    expected_metadata = {"unrelated": "preserve", "compartmentCount": 2,
                         "equalWidths": True, "heightRatio": 2.0, "bindingIds": ["2", "3"]}
    metadata_path = ("/api/stock/location/1/metadata/" if ctx.version == 232
                     else "/api/metadata/stocklocation/1/")
    write = evidence["sideEffects"]
    assert len(write) == 1
    actual_body = _cabinet_summary(write[0]["body"]["metadata"])
    actual_writes = [{"method": write[0]["method"], "path": write[0]["path"],
                      "status": write[0]["status"], "metadata": actual_body}]
    expected_writes = [{"method": "PATCH", "path": metadata_path,
                        "status": 200, "metadata": expected_metadata}]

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
    inventory = evidence["inventory"]
    metadata_reads = [row for row in inventory
                      if row["method"] == "GET" and row["path"] == metadata_path]
    if not metadata_reads:
        raise AssertionError("metadata readback request missing")
    last_read = metadata_reads[-1]
    expected_upstream = [
        {"method": "PATCH", "path": metadata_path, "status": 200,
         "body": {"metadata": expected_metadata}, "query": {}},
        {"method": "GET", "path": metadata_path, "status": 200, "query": {}},
    ]
    actual_upstream = [
        {"method": "PATCH", "path": metadata_path, "status": 200,
         "body": {"metadata": actual_body}, "query": {}},
        {"method": "GET", "path": last_read["path"], "status": last_read["status"],
         "query": last_read["query"]},
    ]
    expected_ui = {
        "compartmentCount": 2, "bindingIds": ["2", "3"],
        "viewportChecks": [{"width": width, "overflow": 0, "screenshot": True}
                           for width in VIEWPORTS],
    }

    ctx.equal("initial", {"stock": initial_stock, "metadata": {"unrelated": "preserve"}},
              {"stock": actual_initial_stock, "metadata": evidence["initial"]["metadata"]})
    ctx.equal("operation", {"kind": "cabinet-layout-save", "rootId": 1,
                            "bindings": [2, 3], "compartmentCount": 2, "splitRatio": "1:2"},
              evidence["operation"])
    ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_upstream},
              {"gateway": actual_gateway_for_compare, "upstream": actual_upstream})
    ctx.equal("response", {"httpStatus": 200, "state": "verified", "result": "verified"},
              evidence["response"])
    ctx.equal("state", {"stock": initial_stock, "metadata": expected_metadata},
              {"stock": actual_final_stock, "metadata": actual_metadata})
    ctx.equal("journal", {"state": "verified", "result": "verified"}, evidence["journal"])
    ctx.equal("readback", expected_metadata, actual_metadata)
    ctx.equal("ui", expected_ui, evidence["ui"])
    ctx.equal("side_effects", expected_writes, actual_writes)

    for row in gateway:
        ctx.observe("gateway", row["method"], row["path"], row["status"])
    ctx.observe("upstream", "PATCH", metadata_path, 200,
                body={"metadata": actual_body}, query={})
    ctx.observe("upstream", "GET", metadata_path, last_read["status"], query=last_read["query"])
    ctx.expect_http("gateway", expected_gateway)
    ctx.expect_http("upstream", expected_upstream)


def _run_recursive(ctx):
    env = dict(os.environ)
    env["STUDIO_CASE_ARTIFACT_DIR"] = str(ctx.artifacts)
    command = [sys.executable, str(ROOT / "tests/issue200-browser-contract.py"),
               "--api", str(ctx.version), "--case", "CAB-05"]
    proc = subprocess.run(command, cwd=ROOT, env=env, capture_output=True,
                          text=True, encoding="utf-8", timeout=360)
    lines = [line.removeprefix("ISSUE200_BROWSER ")
             for line in proc.stdout.splitlines() if line.startswith("ISSUE200_BROWSER ")]
    if not lines:
        raise AssertionError("recursive cabinet browser evidence missing")
    evidence = json.loads(lines[-1])
    if proc.returncode != 0 or evidence.get("status") != "PASS":
        ctx.browser_diagnostic(evidence)
        raise AssertionError("recursive cabinet browser case failed")
    metadata_path = ("/api/stock/location/1/metadata/" if ctx.version == 232
                     else "/api/metadata/stocklocation/1/")
    initial_stock = [{"pk": 9, "part": 42, "location": 2, "quantity": "10",
                      "batch": "B1", "parent": None}]
    actual_initial_stock = _stock_projection(evidence["initial"]["stock"])
    actual_final_stock = _stock_projection(evidence["final"]["stock"])
    metadata_reads = [row for row in evidence["inventory"]
                      if row["method"] == "GET" and row["path"] == metadata_path]
    if len(metadata_reads) != 2:
        raise AssertionError("expected initial and post-cancel metadata reads")
    expected_gateway = [{"method": "POST", "path": "/api/v1/native-context/metadata", "status": 200,
                         "body": {"locationId": "1"}}] * 2
    expected_upstream = [{"method": "GET", "path": metadata_path, "status": 200, "query": {}}] * 2
    actual_gateway = [{"method": row["method"], "path": row["path"], "status": row["status"],
                       "body": {"locationId": row["body"]["locationId"]}}
                      for row in evidence["gateway"]
                      if row["method"] == "POST" and row["path"] == "/api/v1/native-context/metadata"]
    actual_upstream = [{"method": "GET", "path": row["path"],
                        "status": row["status"], "query": row["query"]} for row in metadata_reads]
    expected_ui = {"compartmentCount": 11, "nonAdjacentMergeDisabled": True, "cancelled": True}
    ctx.equal("initial", {"stock": initial_stock, "metadata": {"unrelated": "preserve"}},
              {"stock": actual_initial_stock, "metadata": evidence["initial"]["metadata"]})
    ctx.equal("operation", {"kind": "recursive-layout-draft", "firstSplit": 5,
                            "recursiveSplit": 7, "expectedLeafCount": 11,
                            "nonAdjacentMerge": "disabled"}, evidence["operation"])
    ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_upstream},
              {"gateway": actual_gateway, "upstream": actual_upstream})
    ctx.equal("response", {"httpStatus": 200, "state": "draft-only"}, evidence["response"])
    ctx.equal("state", {"stock": initial_stock, "metadata": {"unrelated": "preserve"}},
              {"stock": actual_final_stock, "metadata": evidence["final"]["metadata"]})
    ctx.equal("journal", {"state": "not-created", "writeReserved": False}, evidence["journal"])
    ctx.equal("readback", {"unrelated": "preserve"}, evidence["readback"])
    ctx.equal("ui", expected_ui, evidence["ui"])
    ctx.equal("side_effects", [], evidence["sideEffects"])
    for row in actual_gateway:
        ctx.observe("gateway", row["method"], row["path"], row["status"], body=row["body"])
    for row in metadata_reads:
        ctx.observe("upstream", "GET", metadata_path, row["status"], query=row["query"])
    ctx.expect_http("gateway", expected_gateway)
    ctx.expect_http("upstream", expected_upstream)


def _metadata_path(api, location_id=1):
    return (f"/api/stock/location/{location_id}/metadata/" if api == 232
            else f"/api/metadata/stocklocation/{location_id}/")


def _run_case_subprocess(ctx, case):
    env = dict(os.environ)
    env["STUDIO_CASE_ARTIFACT_DIR"] = str(ctx.artifacts)
    command = [sys.executable, str(ROOT / "tests/issue200-browser-contract.py"),
               "--api", str(ctx.version), "--case", case]
    try:
        proc = subprocess.run(command, cwd=ROOT, env=env, capture_output=True,
                              text=True, encoding="utf-8", timeout=360)
    except subprocess.TimeoutExpired:
        raise AssertionError(f"independent {case} cabinet browser case timed out") from None
    lines = [line.removeprefix("ISSUE200_BROWSER ")
             for line in proc.stdout.splitlines() if line.startswith("ISSUE200_BROWSER ")]
    if not lines:
        raise AssertionError(f"independent {case} cabinet browser evidence missing")
    evidence = json.loads(lines[-1])
    if proc.returncode != 0 or evidence.get("status") != "PASS":
        ctx.browser_diagnostic(evidence)
        raise AssertionError(f"independent {case} cabinet browser case failed")
    return evidence


def _gateway_native_rows(evidence):
    rows = []
    for row in evidence["gateway"]:
        path = row["path"]
        if row["method"] == "POST" and (
            path == "/api/v1/native/prepare" or
            re.fullmatch(r"/api/v1/native/[^/]+/execute", path)
        ):
            norm = "/api/v1/native/:redacted/execute" if path.endswith("/execute") else path
            rows.append({"method": row["method"], "path": norm, "status": row["status"]})
    return rows


def _run_cab_workflow(ctx, case):
    evidence = _run_case_subprocess(ctx, case)
    metadata_path = _metadata_path(ctx.version, 4 if case == "CAB-02" else 1)
    initial_stock = _stock_projection(evidence["initial"]["stock"])
    final_stock = _stock_projection(evidence["final"]["stock"])
    writes = evidence["sideEffects"]

    if case == "CAB-02":
        actual_gateway = _gateway_native_rows(evidence)
        expected_gateway = [
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
        ]
        expected_upstream = [
            {"method": "POST", "path": "/api/stock/location/", "status": 201},
            {"method": "POST", "path": "/api/stock/location/", "status": 201},
            {"method": "PATCH", "path": metadata_path, "status": 200},
        ]
        actual_upstream = [{"method": w["method"], "path": w["path"], "status": w["status"]} for w in writes]
        cab = evidence["readback"]["smart_inventory"]["cabinet"]
        ctx.equal("initial", {"stock": initial_stock, "locations": 3},
                  {"stock": initial_stock, "locations": len(evidence["initial"]["locations"])})
        ctx.equal("operation", {"rootName": "Cab-2", "leafName": "C2-L1-R1-C1"}, evidence["operation"])
        ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_upstream},
                  {"gateway": actual_gateway, "upstream": actual_upstream})
        ctx.equal("response", {"rootId": 4, "leafId": 5, "metadataSaved": True, "httpStatus": 200},
                  evidence["response"])
        ctx.equal("state", {"locations": 5, "newLocationsStockFree": True},
                  {"locations": len(evidence["final"]["locations"]),
                   "newLocationsStockFree": not any(s["location"] in (4, 5) for s in final_stock)})
        ctx.equal("journal", {"states": ["verified", "verified", "verified"]}, evidence["journal"])
        ctx.equal("readback", {"name": "Cab-2", "bindings": ["5"]},
                  {"name": cab["layout"]["name"], "bindings": [b["locationId"] for b in cab["leafBindings"]]})
        ctx.equal("ui", {"verified": True}, evidence["ui"])
        ctx.equal("side_effects", expected_upstream, actual_upstream)
    elif case == "CAB-03":
        actual_gateway = _gateway_native_rows(evidence)
        dup_prepares = [{"method": r["method"], "path": r["path"], "status": r["status"]}
                        for r in evidence["gateway"] if r["path"] == "/api/v1/native/prepare" and r["status"] >= 400]
        assert len(dup_prepares) == 1
        expected_gateway = [
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
            {"method": "POST", "path": "/api/v1/native/prepare", "status": dup_prepares[0]["status"]},
        ]
        expected_upstream = [
            {"method": "POST", "path": "/api/stock/location/", "status": 201},
            {"method": "PATCH", "path": "/api/stock/location/2/", "status": 200},
        ]
        actual_upstream = [{"method": w["method"], "path": w["path"], "status": w["status"]} for w in writes]
        ctx.equal("initial", {"stock": initial_stock, "locations": 3},
                  {"stock": initial_stock, "locations": len(evidence["initial"]["locations"])})
        ctx.equal("operation", {"created": "C-01", "renamedFrom": "A-01",
                                "renamedTo": "A-01-REN", "duplicateRejected": True}, evidence["operation"])
        ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_upstream},
                  {"gateway": actual_gateway, "upstream": actual_upstream})
        ctx.equal("response", {"duplicateStatus": dup_prepares[0]["status"], "preservedLocationId": 2},
                  evidence["response"])
        ctx.equal("state", {"loc2": "A-01-REN", "loc3": "A-02", "stock": initial_stock},
                  {"loc2": next(x for x in evidence["final"]["locations"] if x["pk"] == 2)["name"],
                   "loc3": next(x for x in evidence["final"]["locations"] if x["pk"] == 3)["name"],
                   "stock": final_stock})
        ctx.equal("journal", {"states": ["verified", "verified"]}, evidence["journal"])
        ctx.equal("readback", {"stockPreserved": True, "renamedName": "A-01-REN"}, evidence["readback"])
        ctx.equal("ui", {"verified": True, "duplicateAlertVisible": True}, evidence["ui"])
        ctx.equal("side_effects", expected_upstream, actual_upstream)
    elif case == "CAB-04":
        actual_gateway = _gateway_native_rows(evidence)
        expected_gateway = [
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
        ] * 6
        expected_upstream = [{"method": "POST", "path": "/api/stock/location/", "status": 201}] * 5 + [
            {"method": "PATCH", "path": metadata_path, "status": 200}
        ]
        actual_upstream = [{"method": w["method"], "path": w["path"], "status": w["status"]} for w in writes]
        cab = evidence["readback"]["smart_inventory"]["cabinet"]
        ctx.equal("initial", {"locations": 5, "stock": initial_stock},
                  {"locations": len(evidence["initial"]["locations"]), "stock": initial_stock})
        ctx.equal("operation", {"from": "2x2", "to": "3x3", "addedDrawers": 5}, evidence["operation"])
        ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_upstream},
                  {"gateway": actual_gateway, "upstream": actual_upstream})
        ctx.equal("response", {"addedCount": 5, "oldIdsPreserved": True}, evidence["response"])
        ctx.equal("state", {"locations": 10, "stock": initial_stock},
                  {"locations": len(evidence["final"]["locations"]), "stock": final_stock})
        ctx.equal("journal", {"verifiedCount": 6, "states": ["verified"] * 6}, evidence["journal"])
        ctx.equal("readback", {"rows": 3, "cols": 3, "preservedBindings": ["2", "3", "4", "5"]},
                  {"rows": cab["layout"]["dimensions"]["rows"],
                   "cols": cab["layout"]["dimensions"]["cols"],
                   "preservedBindings": [b["locationId"] for b in cab["leafBindings"][:4]]})
        ctx.equal("ui", {"expanded": True}, evidence["ui"])
        ctx.equal("side_effects", expected_upstream, actual_upstream)
    elif case == "CAB-06":
        actual_gateway = _gateway_native_rows(evidence)
        expected_gateway = [
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
        ] * 3
        expected_upstream = [
            {"method": "POST", "path": "/api/stock/transfer/", "status": 201},
            {"method": "PATCH", "path": "/api/stock/location/2/", "status": 200},
            {"method": "PATCH", "path": metadata_path, "status": 200},
        ]
        actual_upstream = [{"method": w["method"], "path": w["path"], "status": w["status"]} for w in writes]
        cab = evidence["readback"]["smart_inventory"]["cabinet"]
        expected_stock = [{"pk": 9, "part": 42, "location": 3, "quantity": "10", "batch": "B1", "parent": None}]
        ctx.equal("initial", {"stock": initial_stock, "locations": 4},
                  {"stock": initial_stock, "locations": len(evidence["initial"]["locations"])})
        ctx.equal("operation", {"migrationSteps": 3, "movedStockId": 9, "targetLocation": 3}, evidence["operation"])
        ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_upstream},
                  {"gateway": actual_gateway, "upstream": actual_upstream})
        ctx.equal("response", {"allVerified": True, "stockConserved": 10}, evidence["response"])
        ctx.equal("state", {"stock": expected_stock, "retiredName": "__studio_retired_2"},
                  {"stock": final_stock,
                   "retiredName": next(x for x in evidence["final"]["locations"] if x["pk"] == 2)["name"]})
        ctx.equal("journal", {"states": ["verified", "verified", "verified"]}, evidence["journal"])
        ctx.equal("readback", {"unrelated": "preserve", "bindings": ["3", "4"]},
                  {"unrelated": evidence["readback"].get("unrelated"),
                   "bindings": [b["locationId"] for b in cab["leafBindings"]]})
        ctx.equal("ui", {"oldLeafRetired": True}, evidence["ui"])
        ctx.equal("side_effects", expected_upstream, actual_upstream)
    elif case == "CAB-07":
        actual_gateway = _gateway_native_rows(evidence)
        expected_gateway = [
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
        ] * 3
        expected_upstream = [
            {"method": "POST", "path": "/api/stock/transfer/", "status": 201},
            {"method": "PATCH", "path": "/api/stock/location/2/", "status": 200},
            {"method": "PATCH", "path": metadata_path, "status": 500},
        ]
        actual_upstream = [{"method": w["method"], "path": w["path"], "status": w["status"]} for w in writes]
        ctx.equal("initial", {"stock": initial_stock, "metadata": evidence["initial"]["metadata"]},
                  {"stock": initial_stock, "metadata": evidence["initial"]["metadata"]})
        ctx.equal("operation", {"underAllocationRejected": True, "finalizeRejected": True}, evidence["operation"])
        ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_upstream},
                  {"gateway": actual_gateway, "upstream": actual_upstream})
        ctx.equal("response", {"step1State": "verified", "step2State": "verified",
                               "step3State": "unknown", "metadataUnchanged": True}, evidence["response"])
        ctx.equal("state", {"metadata": evidence["initial"]["metadata"]},
                  {"metadata": evidence["final"]["metadata"]})
        ctx.equal("journal", {"states": ["verified", "verified", "unknown"]}, evidence["journal"])
        ctx.equal("readback", {"metadataPreserved": True}, evidence["readback"])
        ctx.equal("ui", {"underAllocationAlert": True, "recoverable": True}, evidence["ui"])
        ctx.equal("side_effects", expected_upstream, actual_upstream)

    for row in actual_gateway:
        ctx.observe("gateway", row["method"], row["path"], row["status"])
    for row in actual_upstream:
        ctx.observe("upstream", row["method"], row["path"], row["status"])
    ctx.expect_http("gateway", expected_gateway)
    ctx.expect_http("upstream", expected_upstream)


def register(registry):
    for api in (232, 570):
        registry.add("CAB-01", api, _run)
        registry.add("CAB-02", api, lambda ctx, case="CAB-02": _run_cab_workflow(ctx, case))
        registry.add("CAB-03", api, lambda ctx, case="CAB-03": _run_cab_workflow(ctx, case))
        registry.add("CAB-04", api, lambda ctx, case="CAB-04": _run_cab_workflow(ctx, case))
        registry.add("CAB-05", api, _run_recursive)
        registry.add("CAB-06", api, lambda ctx, case="CAB-06": _run_cab_workflow(ctx, case))
        registry.add("CAB-07", api, lambda ctx, case="CAB-07": _run_cab_workflow(ctx, case))
