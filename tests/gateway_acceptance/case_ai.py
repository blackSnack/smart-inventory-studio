"""Synthetic AI-assisted parameter and source enrichment browser E2E."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _run(ctx):
    env = dict(os.environ)
    env["STUDIO_CASE_ARTIFACT_DIR"] = str(ctx.artifacts)
    command = [sys.executable, str(ROOT / "tests/issue200-browser-contract.py"),
               "--api", str(ctx.version), "--case", "AI-06"]
    proc = subprocess.run(command, cwd=ROOT, env=env, capture_output=True,
                          text=True, encoding="utf-8", timeout=420)
    lines = [line.removeprefix("ISSUE200_BROWSER ")
             for line in proc.stdout.splitlines() if line.startswith("ISSUE200_BROWSER ")]
    if not lines:
        raise AssertionError("AI-06 browser evidence missing")
    e = json.loads(lines[-1])
    if proc.returncode != 0 or e.get("status") != "PASS":
        ctx.browser_diagnostic(e)
        raise AssertionError("AI-06 synthetic enrichment browser case failed")

    parameter_path = "/api/part/parameter/" if ctx.version == 232 else "/api/parameter/"
    initial_stock = [{"pk": 9, "part": 42, "location": 2, "quantity": "10", "batch": "B1"}]
    initial_parts = [{"pk": 42, "IPN": "R-01", "name": "Fixture resistor",
                      "category": 11, "description": "synthetic"}]
    initial_parameter = {"pk": 7, "template": 5, "data": "10k"}
    if ctx.version == 232:
        initial_parameter["part"] = 42
    else:
        initial_parameter.update({"model_type": "part.part", "model_id": 42, "note": ""})
    new_parameter = {"pk": 20, "template": 6, "data": "0.1W"}
    if ctx.version == 232:
        new_parameter.update({"part": 42, "note": None})
    else:
        new_parameter.update({"model_type": "part.part", "model_id": 42, "note": ""})
    attachment = {"pk": 30, "model_type": "part", "model_id": 42,
                  "link": "https://example.test/datasheet.pdf",
                  "comment": "Reviewed datasheet link", "attachment": None}
    parameter_body = ({"part": 42, "template": 6, "data": "0.1W"}
                      if ctx.version == 232 else
                      {"model_type": "part.part", "model_id": 42, "template": 6, "data": "0.1W"})
    source_body = {"model_type": "part", "model_id": 42,
                   "link": "https://example.test/datasheet.pdf",
                   "comment": "Reviewed datasheet link"}
    expected_writes = [
        {"method": "POST", "path": parameter_path, "status": 201,
         "body": parameter_body, "query": {}},
        {"method": "POST", "path": "/api/attachment/", "status": 201,
         "body": source_body, "query": {}},
    ]
    writes = sorted([{**row, "query": {}} for row in e["sideEffects"]], key=lambda row: row["path"])
    expected_writes.sort(key=lambda row: row["path"])
    gateway = [row for row in e["gateway"] if
               (row["method"] == "POST" and (
                   row["path"] in ("/api/v1/enrichment/suggest", "/api/v1/native/prepare") or
                   re.fullmatch(r"/api/v1/native/[^/]+/execute", row["path"]))) or
               (row["method"] == "GET" and row["path"] == "/api/v1/parts/42")]
    if len(gateway) != 6:
        raise AssertionError("AI-06 expected draft, two reviewed native operations and real Part readback")
    actual_gateway = [{"method": row["method"],
                       "path": "/api/v1/native/:redacted/execute" if row["path"].endswith("/execute") else row["path"],
                       "status": row["status"]} for row in gateway]
    expected_gateway = [{"method": "POST", "path": "/api/v1/enrichment/suggest", "status": 200}]
    for _ in range(2):
        expected_gateway.extend([
            {"method": "POST", "path": "/api/v1/native/prepare", "status": 201},
            {"method": "POST", "path": "/api/v1/native/:redacted/execute", "status": 200},
        ])
    expected_gateway.append({"method": "GET", "path": "/api/v1/parts/42", "status": 200})
    expected_ai = [{"method": "POST", "path": "/v1/chat/completions", "query": {},
                    "status": 200, "model": "issue200-model", "hasImage": False}]
    expected_final_parameters = [initial_parameter, new_parameter]
    expected_ui = {"planOperations": 2, "verifiedOperations": 2, "queueCleared": True,
                   "unverifiedDraftBlocked": True, "manualEvidenceReviewed": True,
                   "parameterAndSourceVisible": True}
    expected_draft = {"retrievalVerified": False, "writeEnabled": False,
                      "suggestions": [{"key": "rated_power", "value": "0.1W",
                                       "evidence": [], "sourceStatus": "unverified"}],
                      "requestedKeys": ["rated_power"]}
    actual_initial = {
        "stock": [{"pk": x["pk"], "part": x["part"], "location": x["location"],
                   "quantity": str(x["quantity"]), "batch": x.get("batch")} for x in e["initial"]["stock"]],
        "parts": [{"pk": x["pk"], "IPN": x["IPN"], "name": x["name"],
                   "category": x["category"], "description": x.get("description", "")}
                  for x in e["initial"]["parts"]],
        "parameters": e["initial"]["parameters"],
        "attachments": e["initial"]["attachments"],
        "relations": e["initial"]["relations"],
        "manufacturerParts": e["initial"]["manufacturerParts"],
        "templates": e["initial"]["templates"],
    }
    relation = {"pk": 19, "category": 11,
                ("parameter_template" if ctx.version == 232 else "template"): 6,
                "default_value": ""}
    manufacturer = {"pk": 1, "part": 42, "manufacturer": 1, "MPN": "FIX-MPN",
                    "manufacturer_detail": {"pk": 1, "name": "Fixture Manufacturer"}}
    base_template = {"pk": 5, "name": "Resistance", "units": "Ω", "description": "",
                     "checkbox": False, "choices": ""}
    rated_template = {"pk": 6, "name": "Power(Watts)", "units": "W", "description": "",
                      "checkbox": False, "choices": ""}
    if ctx.version == 570:
        base_template.update({"model_type": "part.part", "enabled": True, "selectionlist": None})
        rated_template.update({"model_type": "part.part", "enabled": True, "selectionlist": None})
    expected_initial = {"stock": initial_stock, "parts": initial_parts,
                        "parameters": [initial_parameter], "attachments": [],
                        "relations": [relation], "manufacturerParts": [manufacturer],
                        "templates": [base_template, rated_template]}
    actual_final = {
        "stock": [{"pk": x["pk"], "part": x["part"], "location": x["location"],
                   "quantity": str(x["quantity"]), "batch": x.get("batch")} for x in e["final"]["stock"]],
        "parts": [{"pk": x["pk"], "IPN": x["IPN"], "name": x["name"],
                   "category": x["category"], "description": x.get("description", "")}
                  for x in e["final"]["parts"]],
        "parameters": e["final"]["parameters"],
        "attachments": e["final"]["attachments"],
        "relations": e["final"]["relations"],
        "manufacturerParts": e["final"]["manufacturerParts"],
        "templates": e["final"]["templates"],
    }
    expected_final = {"stock": initial_stock, "parts": initial_parts,
                      "parameters": expected_final_parameters, "attachments": [attachment],
                      "relations": [relation], "manufacturerParts": [manufacturer],
                      "templates": [base_template, rated_template]}
    ctx.equal("initial", expected_initial, actual_initial)
    ctx.equal("operation", {"kind": "ai-enrichment", "partId": 42,
                            "acceptedFields": ["rated_power", "datasheetUrl"],
                            "parameterTemplateId": 6,
                            "sourceUrl": "https://example.test/datasheet.pdf"}, e["operation"])
    ctx.equal("requests", {"gateway": expected_gateway, "upstream": expected_writes, "ai": expected_ai},
              {"gateway": actual_gateway, "upstream": writes, "ai": e["ai"]})
    ctx.equal("response", {"httpStatus": 200, "executions": 2, "draft": expected_draft},
              {**e["response"], "draft": e["draft"]})
    ctx.equal("state", expected_final, actual_final)
    ctx.equal("journal", [{"state": "verified", "result": "verified"}] * 2, e["journal"])
    ctx.equal("readback", {"parameters": [{"templateId": str(x["template"]), "value": x["data"]}
                                         for x in expected_final_parameters],
                           "sources": [{"kind": "other", "url": attachment["link"],
                                        "label": attachment["comment"]}]}, e["readback"])
    ctx.equal("ui", expected_ui, e["ui"])
    ctx.equal("side_effects", expected_writes, writes)
    for row in gateway:
        path = "/api/v1/native/:redacted/execute" if row["path"].endswith("/execute") else row["path"]
        ctx.observe("gateway", row["method"], path, row["status"])
    for row in writes:
        ctx.observe("upstream", row["method"], row["path"], row["status"],
                    query=row["query"], body=row["body"])
    ctx.expect_http("gateway", expected_gateway)
    ctx.expect_http("upstream", expected_writes)


def register(registry):
    registry.add("AI-06", 232, _run)
    registry.add("AI-06", 570, _run)
