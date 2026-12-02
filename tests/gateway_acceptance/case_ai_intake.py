"""Independent dual-version browser E2E adapters for AI-02..05, AI-07, AI-08."""
import json
import os
import re
import subprocess
import sys
from copy import deepcopy
from pathlib import Path

from runner import ROOT, VERSIONS

CASES = ("AI-02", "AI-03", "AI-04", "AI-05", "AI-07", "AI-08")


def _normalize_gateway(events):
    rows = []
    for e in events:
        path = re.sub(r"^(/api/v1/native/)[^/]+(/(?:execute|recover))$", r"\1:redacted\2", e["path"])
        path = re.sub(r"^(/api/v1/suppliers/lcsc/products/)[^/]+$", r"\1:redacted", path)
        rows.append({"method": e["method"], "path": path, "status": e["status"]})
    return rows


def _require_sequence(actual, expected):
    idx = 0
    matched = []
    for want in expected:
        found = False
        while idx < len(actual):
            cur = actual[idx]
            idx += 1
            if cur["method"] == want["method"] and cur["path"] == want["path"] and cur["status"] == want["status"]:
                matched.append(cur)
                found = True
                break
        if not found:
            raise AssertionError(f"missing required HTTP event: {want}")
    return matched


def _base_initial(api, case):
    legacy = api == 232
    parts = [{"pk": 42, "IPN": "R-01", "name": "Fixture resistor", "category": 11}]
    if case in ("AI-02", "AI-03"):
        parts.append({"pk": 43, "IPN": "FIX-BATCH-0", "name": "Fixture part 0", "category": 11})
    return {
        "stock": [{"pk": 9, "part": 42, "location": 2, "quantity": "10", "batch": "B1"}],
        "parts": parts,
        "categories": [
            {"pk": 1, "name": "Root", "parent": None, "description": "", "structural": True},
            {"pk": 11, "name": "Resistors", "parent": 1, "description": "", "structural": False},
        ],
        "templates": [{"pk": 5, "name": "Resistance", "units": "Ω", "description": "",
                       "checkbox": False, "choices": "",
                       **({} if legacy else {"model_type": "part.part", "enabled": True, "selectionlist": None})}],
        "relations": [],
        "parameters": [],
        "attachments": [],
    }


def _run(ctx, case, api):
    screenshot = ctx.artifacts / "failure.png"
    command = [sys.executable, str(ROOT / "tests/gateway_ai_case_runner.py"),
               "--api", str(api), "--case", case]
    proc = subprocess.run(
        command,
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=240,
        env={**os.environ, "STUDIO_CASE_FAILURE_SCREENSHOT": str(screenshot)},
    )
    lines = [line.removeprefix("AI_INTAKE_CASE ")
             for line in proc.stdout.splitlines() if line.startswith("AI_INTAKE_CASE ")]
    if len(lines) != 1:
        raise AssertionError("AI intake browser runner did not emit exactly one record")
    e = json.loads(lines[0])
    if proc.returncode != 0 or e.get("status") != "PASS":
        ctx.browser_diagnostic(e)
        raise AssertionError(f"{case} browser E2E failed")
    if screenshot.is_file():
        ctx.screenshot = lambda: None

    initial = _base_initial(api, case)
    final = deepcopy(initial)
    gateway = _normalize_gateway(e.get("gateway", []))
    upstream = [
        {"method": row["method"], "path": row["path"], "status": row["status"],
         **({"body": row["body"]} if "body" in row else {})}
        for row in e.get("upstream", [])
    ]
    lcsc = [
        {"method": row["method"], "path": row["path"], "status": row["status"]}
        for row in e.get("lcsc", [])
    ]
    side_effects = [row for row in e.get("sideEffects", [])]

    if case == "AI-02":
        expected_gateway = [
            {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 200},
            {"method": "POST", "path": "/api/v1/photo-intake/match", "status": 200},
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
            {"method": "POST", "path": "/api/v1/photo-intake/match", "status": 200},
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
        ]
        expected_writes = [
            {"method": "POST", "path": "/api/stock/", "status": 201, "body": {"part": 42, "location": 2, "quantity": 7}},
            {"method": "POST", "path": "/api/stock/", "status": 201, "body": {"part": 43, "location": 5, "quantity": 13}},
        ]
        final["stock"].extend([
            {"pk": 101, "part": 42, "location": 2, "quantity": "7", "batch": None},
            {"pk": 102, "part": 43, "location": 5, "quantity": "13", "batch": None},
        ])
        expected_op = {"kind": "ai-existing-match-and-receipt", "packages": 2,
                       "matchedPartIds": [42, 43], "quantities": [7, 13], "duplicateMatchGuarded": True}
        expected_resp = {"writeEnabledDuringMatch": False, "verifiedReceipts": 2}
        expected_journal = [{"state": "verified", "result": "verified"}] * 2
        expected_readback = {"stock": [{"part": 42, "location": 2, "quantity": 7},
                                       {"part": 43, "location": 5, "quantity": 13}]}
        expected_ui = {"duplicateMatchRequests": 1, "unconfirmedQuantityBlocked": True, "verifiedReadback": 2}

    elif case == "AI-03":
        legacy = api == 232
        tpl_path = "/api/part/parameter/template/" if legacy else "/api/parameter/template/"
        param_path = "/api/part/parameter/" if legacy else "/api/parameter/"
        rel_body = ({"category": 12, "parameter_template": 6, "default_value": ""}
                    if legacy else
                    {"category": 12, "template": 6, "default_value": ""})
        param_body = ({"part": 44, "template": 6, "data": "0603"}
                      if legacy else
                      {"model_type": "part.part", "model_id": 44, "template": 6, "data": "0603"})
        sheet = "https://example.test/fixture-datasheet"
        image = "https://example.test/fixture-image"
        expected_gateway = [
            {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 200},
            {"method": "POST", "path": "/api/v1/photo-intake/match", "status": 200},
            {"method": "POST", "path": "/api/v1/photo-intake/match", "status": 502},
            {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 200},
            {"method": "POST", "path": "/api/v1/photo-intake/match", "status": 200},
            *[item for _ in range(8) for item in (
                {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
                {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
            )],
        ]
        expected_writes = [
            {"method": "POST", "path": "/api/part/category/", "status": 201,
             "body": {"name": "贴片电阻", "description": "Synthetic unmapped category fixture", "parent": None, "structural": False}},
            {"method": "POST", "path": tpl_path, "status": 201,
             "body": {"name": "Package", "units": "", "description": "Synthetic package parameter",
                      "checkbox": False, "choices": "",
                      **({} if legacy else {"model_type": "part.part", "enabled": True, "selectionlist": None})}},
            {"method": "POST", "path": "/api/part/category/parameters/", "status": 201, "body": rel_body},
            {"method": "POST", "path": "/api/part/", "status": 201,
             "body": {"IPN": "FIX-NEW-AI", "name": "New SMD resistor fixture", "description": "",
                      "category": 12, "units": "pcs", "active": True, "virtual": False, "trackable": False,
                      "is_template": False, "assembly": False, "component": True, "copy_category_parameters": False,
                      **({"minimum_stock": 0} if legacy else {})}},
            {"method": "POST", "path": param_path, "status": 201, "body": param_body},
            {"method": "POST", "path": "/api/attachment/", "status": 201,
             "body": {"model_type": "part", "model_id": 44, "link": sheet, "comment": "Reviewed datasheet link"}},
            {"method": "POST", "path": "/api/attachment/", "status": 201,
             "body": {"model_type": "part", "model_id": 44, "link": image, "comment": "Reviewed image link"}},
            {"method": "POST", "path": "/api/stock/", "status": 201,
             "body": {"part": 44, "location": 6, "quantity": 11}},
        ]
        new_tpl = {"pk": 6, "name": "Package", "units": "", "description": "Synthetic package parameter",
                   "checkbox": False, "choices": "",
                   **({} if legacy else {"model_type": "part.part", "enabled": True, "selectionlist": None})}
        final["categories"].append({"pk": 12, "name": "贴片电阻", "parent": None,
                                    "description": "Synthetic unmapped category fixture", "structural": False})
        final["templates"].append(new_tpl)
        final["relations"].append({"pk": 1, "category": 12,
                                   ("parameter_template" if legacy else "template"): 6,
                                   "default_value": "",
                                   ("parameter_template_detail" if legacy else "template_detail"): new_tpl})
        final["parts"].append({"pk": 44, "IPN": "FIX-NEW-AI", "name": "New SMD resistor fixture", "category": 12})
        final["parameters"].append({"pk": 1, **param_body, **({} if legacy else {"note": ""})})
        final["attachments"].extend([
            {"pk": 1, "model_type": "part", "model_id": 44, "link": sheet, "comment": "Reviewed datasheet link", "attachment": None},
            {"pk": 2, "model_type": "part", "model_id": 44, "link": image, "comment": "Reviewed image link", "attachment": None},
        ])
        final["stock"].append({"pk": 101, "part": 44, "location": 6, "quantity": "11", "batch": None})
        expected_op = {"kind": "ai-partial-part-and-receipt", "createdCategoryId": 12,
                       "createdTemplateId": 6, "createdPartId": 44,
                       "inheritedPackage": "0603", "skippedResistance": True, "quantity": 11}
        expected_resp = {"conflictBlocked": True, "lookupFailBlocked": True,
                         "partialAckRequired": True, "verifiedExecutions": 8}
        expected_journal = [{"state": "verified", "result": "verified"}] * 8
        expected_readback = {"part": {"pk": 44, "IPN": "FIX-NEW-AI", "category": 12},
                             "parameter": {"template": 6, "data": "0603"},
                             "attachments": 2,
                             "stock": {"part": 44, "location": 6, "quantity": 11}}
        expected_ui = {"partialAckEnforced": True, "unmappedResistanceSkipped": True, "receiptBoundToCreatedPart": True}

    elif case == "AI-04":
        expected_gateway = [{"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 200}]
        expected_writes = []
        expected_op = {"kind": "ai-multi-package-isolation", "packageCount": 2,
                       "editedPackage1": "FIX-EDITED", "selectedPackage2": "FIX-B"}
        expected_resp = {"writeEnabled": False, "quantities": [7, 13]}
        expected_journal = None
        expected_readback = {"inventoryWrites": 0}
        expected_ui = {"package2Mpn": "FIX-B", "package2Quantity": 13, "package1Leaked": False}

    elif case == "AI-05":
        expected_gateway = [
            {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 200},
            {"method": "POST", "path": "/api/v1/enrichment/suggest", "status": 200},
        ]
        expected_writes = []
        expected_op = {"kind": "ai-suggestion-and-confirmation-revocation", "mpn": "FIX-B"}
        expected_resp = {"retrievalSupported": False, "retrievalVerified": False,
                         "writeEnabled": False, "fabricatedUrlStripped": True}
        expected_journal = None
        expected_readback = {"inventoryWrites": 0}
        expected_ui = {"unverifiedNoticeVisible": True, "confirmationRevokedOnEdit": True,
                       "reconfirmationRequired": True}

    elif case == "AI-07":
        expected_gateway = [
            {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 200},
            {"method": "POST", "path": "/api/v1/admin/connections/lcsc/test", "status": 200},
            {"method": "POST", "path": "/api/v1/suppliers/lcsc/search", "status": 200},
            {"method": "GET", "path": "/api/v1/suppliers/lcsc/products/:redacted", "status": 200},
        ]
        expected_writes = []
        expected_op = {"kind": "lcsc-synthetic-retrieval", "query": "FIX-10K", "productCode": "C123456"}
        expected_resp = {"searchCount": 1, "detailLoaded": True, "signaturesValid": True, "secretInQuery": False}
        expected_journal = None
        expected_readback = {"inventoryWrites": 0}
        expected_ui = {"existingFieldsPreserved": True, "appliedEmptyFields": True,
                       "matchRequiresLinkConfirmation": True}

    else:  # AI-08
        expected_gateway = [
            {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 502},
            {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 502},
            {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 403},
            {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 503},
            {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 401},
            {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 403},
            {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 504},
            {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 200},
        ]
        expected_writes = []
        expected_op = {"kind": "ai-errors-cancel-timeout-recovery",
                       "unauthStatus": 401, "csrfStatus": 403, "cancelled": True, "recovered": True}
        expected_resp = {
            "failures": [
                {"status": 502, "code": "AI_INVALID_RESPONSE"},
                {"status": 502, "code": "AI_INVALID_RESPONSE"},
                {"status": 403, "code": "AI_PERMISSION_DENIED"},
                {"status": 503, "code": "AI_RATE_LIMITED"},
                {"status": 504, "code": "AI_TIMEOUT"},
            ],
            "recoveredStatus": 200,
        }
        expected_journal = None
        expected_readback = {"inventoryWrites": 0}
        expected_ui = {"cancelDiscardedLateResponse": True, "timeoutMessageVisible": True, "retryRecovered": True}

    actual_gateway_seq = _require_sequence(gateway, expected_gateway)
    actual_writes = [
        {"method": row["method"], "path": row["path"], "status": row["status"], "body": row["body"]}
        for row in side_effects
    ]
    combined_upstream = upstream + lcsc

    ctx.equal("initial", initial, e["initial"])
    ctx.equal("operation", expected_op, e["operation"])
    ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_writes},
              {"gateway": actual_gateway_seq, "upstream": actual_writes})
    ctx.equal("response", expected_resp, e["response"])
    ctx.equal("state", final, e["final"])
    ctx.equal("journal", expected_journal, e["journal"])
    ctx.equal("readback", expected_readback, e["readback"])
    ctx.equal("ui", expected_ui, e["ui"])
    ctx.equal("side_effects", expected_writes, actual_writes)

    for row in gateway:
        ctx.observe("gateway", row["method"], row["path"], row["status"])
    for row in combined_upstream:
        ctx.observe("upstream", row["method"], row["path"], row["status"],
                    **({"body": row["body"]} if "body" in row else {}))
    ctx.expect_http("gateway", gateway)
    ctx.expect_http("upstream", combined_upstream)


def register(registry):
    for api in VERSIONS:
        for case in CASES:
            registry.add(case, api, lambda ctx, case=case, api=api: _run(ctx, case, api))
