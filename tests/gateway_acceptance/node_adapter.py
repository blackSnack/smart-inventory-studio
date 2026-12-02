"""Shared Python adapter bridge for independent real-Gateway HTTPS Node cases."""
import json
import os
import subprocess

from runner import ROOT, CHECKS, Blocked

PREFIX = "ACCEPTANCE_CASE "


def _http_rows(events):
    rows = []
    for event in events:
        row = {key: event[key] for key in ("method", "path", "status", "count", "body", "query")
               if key in event}
        rows.append(row)
    return rows


def run_node_case(ctx, case, api):
    command = ["node", str(ROOT / "tests/gateway_acceptance/acceptance_cli.mjs"),
               "--case", case, "--api", str(api), "--work", str(ctx.directory)]
    proc = subprocess.run(command, cwd=ROOT, capture_output=True, text=True,
                          encoding="utf-8", timeout=120, env=dict(os.environ))
    records = []
    for line in proc.stdout.splitlines():
        if line.startswith(PREFIX):
            records.append(json.loads(line[len(PREFIX):]))
    if len(records) != 1:
        raise AssertionError("node acceptance adapter did not emit exactly one case record")
    evidence = records[0]
    if evidence.get("caseId") != case or evidence.get("apiVersion") != api:
        raise AssertionError("node acceptance evidence identity mismatch")
    if proc.returncode != 0 or evidence.get("status") != "PASS":
        raise AssertionError("independent real-Gateway case failed")

    gateway = _http_rows(evidence.get("gateway", []))
    upstream = _http_rows(evidence.get("upstream", []))
    for event in gateway:
        ctx.observe("gateway", event["method"], event["path"], event["status"],
                    count=event.get("count", 1),
                    **{key: event[key] for key in ("body", "query") if key in event})
    for event in upstream:
        ctx.observe("upstream", event["method"], event["path"], event["status"],
                    count=event.get("count", 1),
                    **{key: event[key] for key in ("body", "query") if key in event})
    for stage in CHECKS:
        if stage not in evidence:
            raise AssertionError("missing evidence stage: " + stage)
    # Node performs real HTTPS API assertions, but has no browser UI or
    # independently supplied Python expectations. Retain the redacted observed
    # HTTP data as partial evidence; never compare a result to itself or
    # promote this API-only execution to full browser acceptance.
    raise Blocked("API contract passed; independent browser acceptance missing")
