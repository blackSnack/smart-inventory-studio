"""Scoped evidence integration for #200/#201; never promotes full acceptance."""
import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit
from runner import ROOT, VERSIONS, project_http, safe_value, safe_path, METHODS

TARGETS = ("READ-01", "AI-01", "STOCK-01")
FAULT_IDS = ("READ-02-search-failure-ui", "AI-08-photo-rate-limit-ui",
             "ERR-02-lost-ack-restart-ui", "AI-08-real-deadline")
STATUS = ("PASS", "FAIL", "BLOCKED", "NOT RUN")


def summarize(raw, case, api, scope):
    if raw.get("apiVersion") != api or raw.get("status") not in STATUS:
        raise ValueError("invalid scoped evidence")
    row = {"case": case, "apiVersion": api, "scope": scope, "status": raw["status"],
           "fullAcceptance": False}
    for key in ("gateway", "inventory", "upstream", "ai"):
        events = []
        for e in raw.get(key, []):
            if not isinstance(e, dict):
                continue
            if "method" in e and "path" in e:
                path = urlsplit(e["path"]).path
                status = e.get("status", e.get("outcome"))
                fields = {k: e[k] for k in ("method", "count", "body", "query") if k in e}
                fields["path"] = path
                if type(status) is int:
                    fields["status"] = status
                    projected = project_http(fields)
                else:
                    if e["method"] not in METHODS:
                        raise ValueError("invalid observed method")
                    projected = {"method": e["method"], "path": safe_path(path),
                                 "status": None, "outcome": status if status in
                                 ("pending", "disconnect", "cancelled", "lost-ack", "held-after-apply", "bad-ack")
                                 else "no-response"}
                    for field in ("body", "query"):
                        if field in fields:
                            projected[field] = safe_value(fields[field])
                if type(e.get("applied")) is bool:
                    projected["applied"] = e["applied"]
                if e.get("fault") in ("status", "disconnect", "json", "shape", "hold", "delay",
                                      "hold-after-apply", "bad-ack", "lost-ack"):
                    projected["fault"] = e["fault"]
                if e.get("state") in ("prepared", "sent", "unknown", "verified", "cancelled", "blocked"):
                    projected["journalState"] = e["state"]
                if type(e.get("elapsedMs")) is int:
                    projected["elapsedMs"] = e["elapsedMs"]
                events.append(projected)
            else:
                # AI adapters may report only reviewed synthetic message shape.
                events.append({k: e[k] for k in ("hasImage", "hasText")
                               if type(e.get(k)) is bool})
        row[key] = events
    for key in ("initial", "final"):
        # Project only synthetic stock identifiers/counts; omit arbitrary strings.
        state = raw.get(key)
        if isinstance(state, dict):
            row[key] = {"stock": safe_value(state.get("stock", []))}
    if type(raw.get("inventoryWrites")) is int:
        row["inventoryWrites"] = raw["inventoryWrites"]
    return row


def fault_slices(stdout):
    rows = []
    after_summary = False
    for line in stdout.splitlines():
        if line.startswith("CASE SUMMARY "):
            after_summary = True
            continue
        if not after_summary:
            continue
        match = re.match(r"^(?:# )?CASE (PASS|FAIL) (\{.*\})$", line)
        if not match:
            continue
        payload = match[2]
        if line.startswith("# "):
            # Node's TAP reporter escapes backslashes and '#' in console output.
            # Decode only TAP comment records, never ordinary JSONL.
            payload = re.sub(r"\\([\\#])", r"\1", payload)
        raw = json.loads(payload)
        case = raw.get("case")
        api = raw.get("apiVersion")
        if case not in FAULT_IDS or api not in VERSIONS:
            continue
        if raw.get("status") != match[1]:
            raise ValueError("fault status mismatch")
        if any(r["case"] == case and r["apiVersion"] == api for r in rows):
            raise ValueError("duplicate scoped fault evidence")
        rows.append(summarize(raw, case, api, "fault-slice-only"))
    return rows


def targeted(case, api, out):
    screenshot = out / f"{case}-{api}-failure.png"
    row = {"case": case, "apiVersion": api, "scope": "targeted-browser-only",
           "status": "FAIL", "fullAcceptance": False}
    try:
        proc = subprocess.run([sys.executable, str(ROOT / "tests/issue200-browser-contract.py"),
                               "--api", str(api), "--case", case], cwd=ROOT, text=True,
                              capture_output=True, timeout=180, env={**os.environ,
                              "STUDIO_CASE_FAILURE_SCREENSHOT": str(screenshot)})
        records = [json.loads(s.removeprefix("ISSUE200_BROWSER "))
                   for s in proc.stdout.splitlines() if s.startswith("ISSUE200_BROWSER ")]
        if len(records) != 1 or records[0].get("caseId") != case:
            raise ValueError("missing/duplicate targeted evidence")
        row = summarize(records[0], case, api, "targeted-browser-only")
        if proc.returncode != 0 or row["status"] != "PASS":
            row.update(status="FAIL", reason="scenario-failed")
        elif not row["gateway"] or not row["inventory"] and not row["ai"]:
            row.update(status="FAIL", reason="missing-http-evidence")
    except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired):
        row.update(status="FAIL", reason="execution-or-evidence-error")
    if screenshot.is_file():
        row["failureScreenshot"] = screenshot.name
    print(case, api, row["status"], row.get("reason", ""), flush=True)
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", type=int, required=True, choices=VERSIONS)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=False)
    rows = [targeted(case, args.api, args.out) for case in TARGETS]
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    report = {"scope": "targeted-browser-only", "apiVersion": args.api,
              "commit": commit, "softwareAccepted": False, "cases": rows}
    (args.out / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    (args.out / "report.md").write_text("# Targeted browser evidence (not full acceptance)\n\n"
        + "\n".join(f"- {r['case']} API {args.api}: {r['status']}" for r in rows) + "\n",
        encoding="utf-8")
    return 0 if all(r["status"] == "PASS" for r in rows) else 1


if __name__ == "__main__":
    sys.exit(main())
