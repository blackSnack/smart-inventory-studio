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


def register(registry):
    registry.add("CAB-01", 232, _run)
    registry.add("CAB-01", 570, _run)
    registry.add("CAB-05", 232, _run_recursive)
    registry.add("CAB-05", 570, _run_recursive)
