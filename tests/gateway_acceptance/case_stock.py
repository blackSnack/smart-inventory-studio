"""Independent dual-version browser E2E cases for stock transfer and merge."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _projection(rows):
    return sorted([
        {"pk": row["pk"], "part": row["part"], "location": row["location"],
         "quantity": str(row["quantity"]), "batch": row.get("batch"),
         "parent": row.get("parent")}
        for row in rows
    ], key=lambda row: row["pk"])


def _expected(case, api):
    transfer_item = lambda pk, quantity: {
        "pk": pk, "quantity": str(quantity), **({} if api == 232 else {"merge": False})
    }
    if case == "STOCK-02":
        return {
            "initial": [{"pk": 9, "part": 42, "location": 2, "quantity": "10", "batch": "B1", "parent": None}],
            "operation": {"kind": "transfer-stock", "stockItemId": 9, "sourceId": 2, "targetId": 3, "quantity": 10, "split": False},
            "final": [{"pk": 9, "part": 42, "location": 3, "quantity": "10", "batch": "B1", "parent": None}],
            "ui": {"targetStock": "stock-9-10"},
            "writes": [{"method": "POST", "path": "/api/stock/transfer/", "status": 201, "body": {"items": [transfer_item(9, 10)], "location": 3}}],
            "executions": 1,
        }
    if case == "STOCK-03":
        return {
            "initial": [{"pk": 9, "part": 42, "location": 2, "quantity": "10", "batch": "B1", "parent": None}],
            "operation": {"kind": "transfer-stock", "stockItemId": 9, "sourceId": 2, "targetId": 3, "quantity": 3, "split": True},
            "final": [
                {"pk": 9, "part": 42, "location": 2, "quantity": "7", "batch": "B1", "parent": None},
                {"pk": 10, "part": 42, "location": 3, "quantity": "3", "batch": "B1", "parent": 9},
            ],
            "ui": {"targetStock": "stock-10-3"},
            "writes": [{"method": "POST", "path": "/api/stock/transfer/", "status": 201, "body": {"items": [transfer_item(9, 3)], "location": 3}}],
            "executions": 1,
        }
    if case == "STOCK-04":
        return {
            "initial": [
                {"pk": 9, "part": 42, "location": 2, "quantity": "4", "batch": "B1", "parent": None},
                {"pk": 10, "part": 42, "location": 3, "quantity": "6", "batch": "B1", "parent": None},
            ],
            "operation": {"kind": "merge-stock", "targetId": 3, "survivorId": 10, "removedIds": [9], "quantity": 10},
            "final": [{"pk": 10, "part": 42, "location": 3, "quantity": "10", "batch": "B1", "parent": None}],
            "ui": {"survivor": "stock-10-10", "removedStockAbsent": True},
            "writes": [{"method": "POST", "path": "/api/stock/merge/", "status": 201,
                        "body": {"items": [{"item": 10}, {"item": 9}], "location": 3,
                                 "allow_mismatched_suppliers": False, "allow_mismatched_status": False}}],
            "executions": 1,
        }
    if case == "STOCK-05":
        return {
            "initial": [
                {"pk": 9, "part": 42, "location": 2, "quantity": "5", "batch": "B3", "parent": None},
                {"pk": 10, "part": 42, "location": 2, "quantity": "7", "batch": "B4", "parent": None},
            ],
            "operation": {"kind": "batch-transfer-stock",
                          "items": [{"stockItemId": 9, "quantity": 5}, {"stockItemId": 10, "quantity": 7}],
                          "sourceId": 2, "targetId": 3},
            "final": [
                {"pk": 9, "part": 42, "location": 3, "quantity": "5", "batch": "B3", "parent": None},
                {"pk": 10, "part": 42, "location": 3, "quantity": "7", "batch": "B4", "parent": None},
            ],
            "ui": {"stock9": "stock-9-5", "stock10": "stock-10-7"},
            "writes": [
                {"method": "POST", "path": "/api/stock/transfer/", "status": 201, "body": {"items": [transfer_item(9, 5)], "location": 3}},
                {"method": "POST", "path": "/api/stock/transfer/", "status": 201, "body": {"items": [transfer_item(10, 7)], "location": 3}},
            ],
            "executions": 2,
        }
    if case == "STOCK-07":
        return {
            "initial": [
                {"pk": 9, "part": 42, "location": 2, "quantity": "4", "batch": "B1", "parent": None},
                {"pk": 10, "part": 42, "location": 3, "quantity": "6", "batch": "B2", "parent": None},
            ],
            "operation": {"kind": "merge-stock", "targetId": 3, "survivorId": 10,
                          "removedIds": [9], "rejectedBecause": "batch-mismatch"},
            "final": [
                {"pk": 9, "part": 42, "location": 2, "quantity": "4", "batch": "B1", "parent": None},
                {"pk": 10, "part": 42, "location": 3, "quantity": "6", "batch": "B2", "parent": None},
            ],
            "ui": {"mergeReviewBlocked": True, "alertVisible": True},
            "writes": [], "executions": 0,
            "gateway": [{"method": "POST", "path": "/api/v1/native/prepare", "status": 502}],
            "response": {"httpStatus": 502, "code": "NATIVE_OPERATION_FAILED"},
            "journal": {"state": "not-created", "writeReserved": False},
        }
    if case == "STOCK-08":
        return {
            "initial": [{"pk": 9, "part": 42, "location": 2, "quantity": "10", "batch": "B1", "parent": None}],
            "operation": {"kind": "transfer-stock", "stockItemId": 9, "sourceId": 2,
                          "targetId": 3, "quantity": 10, "split": False, "staleBaseline": True},
            "final": [{"pk": 9, "part": 42, "location": 2, "quantity": "11", "batch": "B1", "parent": None}],
            "ui": {"state": "blocked", "error": "操作被阻止，未通过读回校验。"},
            "writes": [], "executions": 1,
            "response": {"httpStatus": 200, "state": "blocked", "result": "blocked"},
            "journal": {"state": "blocked", "result": "blocked"},
        }
    if case == "STOCK-09":
        return {
            "initial": [{"pk": 9, "part": 42, "location": 2, "quantity": "10", "batch": "B1", "parent": None}],
            "operation": {"kind": "transfer-stock", "stockItemId": 9, "sourceId": 2,
                          "targetId": 3, "quantity": 10, "split": False, "lostAcknowledgement": True},
            "final": [{"pk": 9, "part": 42, "location": 3, "quantity": "10", "batch": "B1", "parent": None}],
            "ui": {"state": "结果未知", "recoveryAction": "仅重新读回", "noReplay": True},
            "writes": [{"method": "POST", "path": "/api/stock/transfer/", "status": None,
                        "body": {"items": [transfer_item(9, 10)], "location": 3}}],
            "executions": 1,
            "gateway": [
                {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
                {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
                {"method": "POST", "path": "/api/v1/native/:redacted/recover", "status": 200},
            ],
            "response": {"httpStatus": 200, "state": "unknown", "result": "unknown"},
            "journal": {"state": "unknown", "result": "unknown"},
        }
    raise ValueError("unsupported stock case")


def _run(ctx, case):
    env = dict(os.environ)
    env["STUDIO_CASE_ARTIFACT_DIR"] = str(ctx.artifacts)
    command = [sys.executable, str(ROOT / "tests/issue200-browser-contract.py"),
               "--api", str(ctx.version), "--case", case]
    try:
        proc = subprocess.run(command, cwd=ROOT, env=env, capture_output=True,
                              text=True, encoding="utf-8", timeout=300)
    except subprocess.TimeoutExpired:
        raise AssertionError("independent Gateway browser case timed out") from None
    records = [line.removeprefix("ISSUE200_BROWSER ")
               for line in proc.stdout.splitlines() if line.startswith("ISSUE200_BROWSER ")]
    if not records:
        raise AssertionError("independent Gateway browser evidence missing")
    evidence = json.loads(records[-1])
    if proc.returncode != 0 or evidence.get("status") != "PASS":
        ctx.browser_diagnostic(evidence)
        raise AssertionError("independent Gateway browser case failed")
    expected = _expected(case, ctx.version)
    actual_initial = _projection(evidence["initial"]["stock"])
    actual_final = _projection(evidence["final"]["stock"])
    actual_readback = evidence["readback"]
    actual_writes = evidence["sideEffects"]
    actual_ui = {key: evidence["ui"][key] for key in expected["ui"]}

    gateway = []
    for row in evidence["gateway"]:
        if row["method"] == "POST" and (
            row["path"] == "/api/v1/native/prepare" or
            re.fullmatch(r"/api/v1/native/[^/]+/(?:execute|recover)", row["path"])
        ):
            gateway.append({"method": row["method"], "path": row["path"], "status": row["status"]})
    expected_gateway = expected.get("gateway", [])
    if not expected_gateway:
        for _ in range(expected["executions"]):
            expected_gateway.extend([
                {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
                {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
            ])
    actual_gateway_for_compare = [
        {"method": row["method"],
         "path": ("/api/v1/native/:redacted/" + row["path"].rsplit("/", 1)[-1])
                 if row["path"].endswith(("/execute", "/recover")) else row["path"],
         "status": row["status"]}
        for row in gateway
    ]
    upstream = [
        {"method": row["method"], "path": row["path"], "status": row["status"],
         "body": row.get("body"), "query": row.get("query", {})}
        for row in actual_writes
    ]
    expected_upstream = [
        {**row, "query": {}} for row in expected["writes"]
    ]

    ctx.equal("initial", expected["initial"], actual_initial)
    ctx.equal("operation", expected["operation"], evidence["operation"])
    ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_upstream},
              {"gateway": actual_gateway_for_compare, "upstream": upstream})
    actual_response = evidence["response"]
    expected_response = expected.get("response", {"httpStatus": 200, "executions": expected["executions"]})
    actual_response = ({key: actual_response[key] for key in expected_response}
                       if "executions" not in expected_response else
                       {"httpStatus": actual_response["httpStatus"],
                        "executions": actual_response.get("executions", 1)})
    ctx.equal("response", expected_response, actual_response)
    ctx.equal("state", expected["final"], actual_final)
    expected_journal = expected.get("journal",
        [{"state": "verified", "result": "verified"}] * expected["executions"]
        if expected["executions"] > 1 else {"state": "verified", "result": "verified"})
    ctx.equal("journal", expected_journal, evidence["journal"])
    ctx.equal("readback", expected["final"], actual_readback)
    ctx.equal("ui", expected["ui"], actual_ui)
    ctx.equal("side_effects", expected_upstream, upstream)

    for row in gateway:
        ctx.observe("gateway", row["method"], row["path"], row["status"])
    for row in actual_writes:
        ctx.observe("upstream", row["method"], row["path"], row["status"],
                    body=row.get("body"), query=row.get("query", {}))
    ctx.expect_http("gateway", expected_gateway)
    ctx.expect_http("upstream", expected_upstream)


def register(registry):
    for case in ("STOCK-02", "STOCK-03", "STOCK-04", "STOCK-05", "STOCK-07", "STOCK-08", "STOCK-09"):
        registry.add(case, 232, lambda ctx, selected=case: _run(ctx, selected))
        registry.add(case, 570, lambda ctx, selected=case: _run(ctx, selected))
