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
    "category": 12, "units": "", "active": True, "virtual": False,
    "trackable": False, "is_template": False, "assembly": False,
    "component": True, "copy_category_parameters": False,
}


def _run(ctx):
    command = [sys.executable, str(ROOT / "tests/issue200-browser-contract.py"),
               "--api", str(ctx.version), "--case", "DEF-06"]
    try:
        proc = subprocess.run(command, cwd=ROOT, env=dict(os.environ), capture_output=True,
                              text=True, encoding="utf-8", timeout=300)
    except subprocess.TimeoutExpired:
        raise AssertionError("independent CSV import browser case timed out") from None
    lines = [line.removeprefix("ISSUE200_BROWSER ")
             for line in proc.stdout.splitlines() if line.startswith("ISSUE200_BROWSER ")]
    if not lines:
        raise AssertionError("independent CSV import browser evidence missing")
    evidence = json.loads(lines[-1])
    if proc.returncode != 0 or evidence.get("status") != "PASS":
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
                      "body": PART_BODY, "query": {}}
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


def register(registry):
    registry.add("DEF-06", 232, _run)
    registry.add("DEF-06", 570, _run)
