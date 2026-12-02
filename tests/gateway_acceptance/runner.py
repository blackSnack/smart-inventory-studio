"""Synthetic-only Gateway acceptance runner; independent cases are opt-in adapters."""
import argparse
import importlib.util
import json
import os
import re
import shutil
from copy import deepcopy
import subprocess
import sys
import tempfile
import traceback
import time
from contextlib import ExitStack
from pathlib import Path

# Case adapters import `runner`; when this file is executed as a script they must
# share this exact module instance so Blocked is caught as BLOCKED, not FAIL.
if __name__ == "__main__":
    sys.modules.setdefault("runner", sys.modules[__name__])

ROOT = Path(__file__).resolve().parents[2]
VERSIONS = (232, 570)
MODULES = {"GW": 3, "READ": 3, "STOCK": 9, "DEF": 7, "CAB": 7,
           "AI": 8, "ERR": 3, "UPG": 1, "VIS": 1}
REQUIRED = tuple(f"{module}-{i:02}" for module, n in MODULES.items()
                 for i in range(1, n + 1))
REAL = ("REAL-01", "REAL-02", "REAL-03")
BASELINE_MINIMUM = ("GW-01", "READ-01", "AI-01", "STOCK-01", "DEF-01",
            "DEF-02", "DEF-03", "STOCK-02", "STOCK-03", "CAB-01",
            "STOCK-04", "STOCK-05", "CAB-02")


def shared_smoke_cases():
    spec = importlib.util.spec_from_file_location(
        "gateway_case_evidence", ROOT / "tests/gateway_case_evidence.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    cases = tuple(mod.BASELINE_CASES)
    if (len(cases) != len(set(cases)) or not set(BASELINE_MINIMUM) <= set(cases)
            or not set(cases) <= set(REQUIRED)):
        raise ValueError("shared smoke case matrix drift")
    return cases


BASELINE = shared_smoke_cases()
LAYERS = ("gateway", "upstream")
CHECKS = ("initial", "operation", "requests", "response", "state",
          "journal", "readback", "ui", "side_effects")
# Only fixed evidence labels and numeric/bool/null values are persisted. Text,
# headers, query strings, photos, raw exceptions and raw Playwright traces are not.
METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}
PATH = re.compile(r"/(?:api|v1|rest)(?:/(?:[a-zA-Z0-9_-]+|:redacted))*/?")
SAFE_SEGMENTS = set("""api v1 rest native prepare execute recover stop native-context queue
metadata setup admin connections inventree ai lcsc suppliers products auth login logout session health
capabilities parts categories parameters locations stock search photo-intake
recognize match enrichment suggest part category template parameter company
manufacturer attachment transfer merge location user me schema note test
stockitem stocklocation chat completions context status wmsc2agent product info""".split())


class Blocked(Exception):
    """Known missing prerequisite; message is deliberately not exported."""


def safe_path(path):
    if not isinstance(path, str) or not PATH.fullmatch(path):
        raise ValueError("invalid evidence path")
    return "/".join(s if s in SAFE_SEGMENTS or s.isdecimal() or not s
                    else ":redacted" for s in path.split("/"))


def event(method, path, status, count=1):
    if (method not in METHODS or (status is not None and (type(status) is not int or not 100 <= status <= 599))
            or type(count) is not int or count < 1):
        raise ValueError("invalid HTTP evidence")
    return {"method": method, "path": safe_path(path), "status": status, "count": count}


def safe_value(value):
    # Exact comparisons happen before projection; arbitrary strings never leave memory.
    if value is None or type(value) in (bool, int):
        return value
    if isinstance(value, (tuple, list)):
        return [safe_value(v) for v in value]
    if isinstance(value, dict):
        return [{"field": k if k in {"part", "location", "quantity", "pk", "id",
                                     "items", "status", "count", "parent", "merge",
                                     "method", "path", "body", "query", "response"}
                 else ":redacted", "value": safe_value(v)}
                for k, v in value.items()]
    return ":redacted"


def exact_equal(a, b):
    if type(a) is not type(b):
        return False
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(exact_equal(v, b[k]) for k, v in a.items())
    if isinstance(a, (list, tuple)):
        return len(a) == len(b) and all(exact_equal(x, y) for x, y in zip(a, b))
    return a == b


def project_http(row):
    projected = event(row["method"], row["path"], row["status"], row.get("count", 1))
    for field in ("body", "query"):
        if field in row:
            projected[field] = safe_value(row[field])
    return projected


def same_http(expected, actual):
    # Compare complete request evidence before redacting it for persistence.
    # Only explicitly declared dynamic path segments may be normalized.
    if len(expected) != len(actual):
        return False
    for wanted, seen in zip(expected, actual):
        path = wanted["path"]
        if ":redacted" in path.split("/"):
            if path != safe_path(seen["path"]):
                return False
        elif path != seen["path"]:
            return False
        if not exact_equal({k: v for k, v in wanted.items() if k != "path"},
                           {k: v for k, v in seen.items() if k != "path"}):
            return False
    return True


class Context:
    def __init__(self, case, version, directory, artifacts, stack):
        self.case, self.version, self.directory = case, version, directory
        self.artifacts, self.stack = artifacts, stack
        self.checks = []
        self.http = {layer: [] for layer in LAYERS}
        self._observed = {layer: [] for layer in LAYERS}
        self._expected = {}
        self.httpChecks = []
        self.screenshot = None

    def equal(self, stage, expected, actual):
        if stage not in CHECKS:
            raise ValueError("unknown check stage")
        passed = exact_equal(expected, actual)
        self.checks.append({"stage": stage, "passed": passed,
                            "expected": safe_value(expected), "actual": safe_value(actual)})
        if not passed:
            raise AssertionError("case contract mismatch")

    def observe(self, layer, method, path, status, count=1, **fields):
        if not fields.keys() <= {"body", "query"}:
            raise ValueError("unsupported HTTP evidence field")
        row = dict(method=method, path=path, status=status, count=count, **fields)
        self.http[layer].append(project_http(row))
        self._observed[layer].append(deepcopy(row))

    def expect_http(self, layer, rows):
        if layer not in LAYERS or layer in self._expected:
            raise ValueError("invalid or duplicate HTTP expectation")
        expected = []
        for row in rows:
            if not row.keys() <= {"method", "path", "status", "count", "body", "query"}:
                raise ValueError("unsupported HTTP expectation field")
            normalized = {"count": 1, **row}
            project_http(normalized)
            expected.append(deepcopy(normalized))
        self._expected[layer] = expected

    def browser_diagnostic(self, evidence):
        # Only known source line numbers and redacted HTTP metadata, never raw traces.
        failure = evidence.get("failure", {})
        if not isinstance(failure, dict):
            failure = {}
        kind = failure.get("type")
        if kind not in {"AssertionError", "TimeoutError", "Error", "KeyError",
                        "ValueError", "RuntimeError", "TypeError", "ConnectionError",
                        "OSError", "JSONDecodeError"}:
            kind = "Other"
        lines = [n for n in failure.get("lines", []) if type(n) is int and 0 < n < 10000]
        http = {}
        for layer, source in (("gateway", "gateway"), ("upstream", "inventory")):
            http[layer] = []
            for row in evidence.get(source, []):
                try:
                    http[layer].append(event(row["method"], row["path"], row["status"]))
                except (KeyError, TypeError, ValueError):
                    continue
        diagnostic = {"case": self.case, "apiVersion": self.version, "type": kind,
                      "lines": lines, "http": http}
        (self.artifacts / "browser-failure.json").write_text(json.dumps(diagnostic, indent=2), encoding="utf-8")
        print(f"{self.case} API {self.version}: browser {kind}, lines {lines}", flush=True)

    def capture_failure(self, page, *, mask):
        # Adapters must use synthetic pages only; mask all credential/photo controls.
        # Screenshot callback runs while the fixture/browser is still alive.
        self.screenshot = lambda: page.screenshot(
            path=str(self.artifacts / "failure.png"), full_page=True, mask=mask)

    def verify(self):
        if (any(not c["passed"] for c in self.checks)
                or {c["stage"] for c in self.checks} != set(CHECKS)):
            raise AssertionError("missing contract checks")
        if set(self._expected) != set(LAYERS):
            raise AssertionError("missing independent HTTP expectations")
        for layer in LAYERS:
            self.httpChecks.append({
                "layer": layer,
                "passed": same_http(self._expected[layer], self._observed[layer]),
                "expected": [project_http(row) for row in self._expected[layer]],
                "actual": self.http[layer],
            })
        if any(not c["passed"] for c in self.httpChecks):
            raise AssertionError("HTTP contract mismatch")


class Registry:
    def __init__(self):
        self.cases = {}

    def add(self, case, version, run):
        key = (case, version)
        if case not in REQUIRED or version not in VERSIONS or not callable(run):
            raise ValueError("invalid case registration")
        if key in self.cases:
            raise ValueError("duplicate case registration")
        self.cases[key] = run


def discover(registry, directory):
    for path in sorted(directory.glob("case_*.py")):
        spec = importlib.util.spec_from_file_location(path.stem, path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        mod.register(registry)


def verify_matrix():
    plan = (ROOT / "docs/GATEWAY-E2E-PLAN.md").read_text(encoding="utf-8")
    ids = re.findall(r"^\| ([A-Z]+-\d\d) \|", plan, re.M)
    if len(ids) != len(set(ids)) or set(ids) != set(REQUIRED + REAL):
        raise ValueError("acceptance matrix drift")


def safe_exception_diagnostic(exc):
    lines = []
    root = ROOT.resolve()
    for frame in traceback.extract_tb(exc.__traceback__):
        try:
            if Path(frame.filename).resolve().is_relative_to(root):
                lines.append(frame.lineno)
        except (OSError, ValueError):
            continue
    return {"errorType": type(exc).__name__, "errorLines": lines[-5:]}


def execute(case, version, run, out):
    result = {"case": case, "apiVersion": version, "status": "NOT RUN",
              "reason": "unregistered", "checks": [], "http": {}}
    if run is None:
        return result
    started = time.monotonic()
    artifact = out / f"{case}-{version}"
    artifact.mkdir()
    with tempfile.TemporaryDirectory(prefix="studio-case-") as work:
        stack = ExitStack()
        ctx = Context(case, version, Path(work), artifact, stack)
        try:
            run(ctx)
            ctx.verify()
            result.update(status="PASS", reason=None)
        except Blocked:
            result.update(status="BLOCKED", reason="fixture-prerequisite")
        except Exception as exc:
            result.update(status="FAIL", reason="assertion" if isinstance(exc, AssertionError)
                          else "execution-error", **safe_exception_diagnostic(exc))
        finally:
            if result["status"] != "PASS" and ctx.screenshot:
                try:
                    ctx.screenshot()
                    result["screenshot"] = f"{artifact.name}/failure.png"
                except Exception:
                    result["screenshotUnavailable"] = True
            try:
                stack.close()
            except Exception:
                result.update(status="FAIL", reason="cleanup-error")
    if (artifact / "browser-failure.json").is_file():
        result["browserDiagnostic"] = f"{artifact.name}/browser-failure.json"
    if (artifact / "failure.png").is_file():
        result["screenshot"] = f"{artifact.name}/failure.png"
    result.update(checks=ctx.checks, http=ctx.http, httpChecks=ctx.httpChecks,
                  durationMs=round((time.monotonic() - started) * 1000))
    (artifact / "diagnostic.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def baseline_evidence(stdout, returncode):
    records, begun, summary = {}, [], None
    for line in stdout.splitlines():
        # Reliability suites run after the baseline summary and have their own
        # evidence schema. Their exit status still gates this entire subprocess.
        if summary is not None:
            if line.startswith("CASE SUMMARY "):
                raise ValueError("duplicate baseline summary")
            if line.startswith("CASE BEGIN ") and line.removeprefix("CASE BEGIN ") in BASELINE:
                raise ValueError("baseline case after summary")
            if line.startswith("CASE PASS "):
                row = json.loads(line.removeprefix("CASE PASS "))
                if row.get("case") in BASELINE:
                    raise ValueError("baseline evidence after summary")
            continue
        if line.startswith("CASE BEGIN "):
            case = line.removeprefix("CASE BEGIN ")
            if case not in BASELINE:
                continue
            if case in begun:
                raise ValueError("duplicate baseline begin")
            begun.append(case)
        elif line.startswith("CASE PASS "):
            row = json.loads(line.removeprefix("CASE PASS "))
            case = row["case"]
            if case not in BASELINE:
                continue
            if case not in begun or case in records or row["apiVersion"] != 570:
                raise ValueError("invalid baseline evidence")
            records[case] = {"case": case, "apiVersion": 570,
                             "status": "PASS", "scope": "shared-smoke-only",
                             "inventoryWrites": row["inventoryWrites"]}
            if type(row["inventoryWrites"]) is not int or row["inventoryWrites"] < 0:
                raise ValueError("invalid baseline count")
            for layer in LAYERS:
                records[case][layer] = [event(e["method"], e["path"], e["status"], e["count"])
                                        for e in row[layer]]
                if layer == "gateway" and not records[case][layer]:
                    raise ValueError("missing baseline Gateway HTTPS evidence")
            mutations = sum(int(e.get("count", 1)) for e in row["upstream"]
                            if e.get("method") in ("POST", "PUT", "PATCH", "DELETE")
                            and str(e.get("path", "")).startswith("/api/"))
            if row["inventoryWrites"] != mutations:
                raise ValueError("baseline inventory write count does not match upstream ledger")
        elif line.startswith("CASE SUMMARY "):
            if summary is not None:
                raise ValueError("duplicate baseline summary")
            summary = json.loads(line.removeprefix("CASE SUMMARY "))
    summary_passed = summary.get("passed") if summary is not None else None
    summary_covers_baseline = (isinstance(summary_passed, list)
                               and len(summary_passed) == len(set(summary_passed))
                               and set(BASELINE).issubset(set(summary_passed)))
    passed = (returncode == 0 and summary is not None
              and summary.get("suitePassed") is True
              and summary_covers_baseline
              and summary.get("notPassed") == []
              and summary.get("activeAtFailure") is None
              and tuple(begun) == tuple(records) and set(begun) == set(BASELINE))
    return {"suitePassed": passed, "exitCode": returncode, "cases": [
        records.get(case, {"case": case, "apiVersion": 570,
                          "scope": "shared-smoke-only",
                          "status": "FAIL" if case in begun else "NOT RUN"})
        for case in BASELINE]}


def run_baseline(screenshot):
    try:
        proc = subprocess.run([sys.executable, str(ROOT / "tests/gateway-browser-smoke.py")],
                              cwd=ROOT, capture_output=True, text=True, timeout=600,
                              env={**os.environ, "STUDIO_CASE_FAILURE_SCREENSHOT": str(screenshot)})
        summary = next((line for line in proc.stdout.splitlines()
                        if line.startswith("CASE SUMMARY ")), None)
        if summary is not None:
            print("SHARED_SMOKE " + summary, flush=True)
        if proc.returncode != 0:
            last_error = next((line.strip() for line in reversed(proc.stderr.splitlines()) if line.strip()), "")
            match = re.match(r"([A-Za-z_][A-Za-z0-9_]*)(?::|$)", last_error)
            print("SHARED_SMOKE_EXIT_CODE=" + str(proc.returncode), flush=True)
            if match:
                print("SHARED_SMOKE_EXIT_ERROR_TYPE=" + match.group(1), flush=True)
        evidence = baseline_evidence(proc.stdout, proc.returncode)
        print("SHARED_SMOKE_CASES " + json.dumps(
            [{"case": row["case"], "status": row["status"]}
             for row in evidence["cases"]], separators=(",", ":")), flush=True)
        return evidence
    except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        frames = []
        for frame in traceback.extract_tb(exc.__traceback__):
            try:
                if Path(frame.filename).resolve().is_relative_to(ROOT):
                    frames.append(frame.lineno)
            except (OSError, ValueError):
                continue
        print("SHARED_SMOKE_EVIDENCE_ERROR_TYPE=" + type(exc).__name__, flush=True)
        print("SHARED_SMOKE_EVIDENCE_ERROR_LINES=" + json.dumps(frames[-5:]), flush=True)
        return {"suitePassed": False, "reason": "baseline-execution-or-evidence-error", "cases": []}


def report(registry, out, *, cases=None, versions=None, baseline=None, registered_only=False):
    selected = set(REQUIRED if cases is None else cases)
    selected_versions = set(VERSIONS if versions is None else versions)
    if not selected <= set(REQUIRED) or not selected_versions <= set(VERSIONS):
        raise ValueError("invalid selection")
    out.mkdir(parents=True, exist_ok=False)
    rows = []
    for case in REQUIRED:
        for version in VERSIONS:
            key = (case, version)
            if (case not in selected or version not in selected_versions
                    or (registered_only and key not in registry.cases)):
                rows.append({"case": case, "apiVersion": version, "status": "NOT RUN",
                             "reason": "filtered", "checks": [], "http": {}})
            else:
                rows.append(execute(case, version, registry.cases.get(key), out))
    full = cases is None and versions is None and not registered_only
    counts = {s: sum(r["status"] == s for r in rows)
              for s in ("PASS", "FAIL", "BLOCKED", "NOT RUN")}
    def env_id(name, pattern):
        value = os.environ.get(name, "")
        return value if re.fullmatch(pattern, value) else None
    try:
        sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT,
                                      text=True, stderr=subprocess.DEVNULL).strip()
    except (OSError, subprocess.SubprocessError):
        sha = ""
    if not re.fullmatch(r"[a-f0-9]{40}", sha):
        sha = None
    result = {"schemaVersion": 1, "commit": sha,
              "ciRunId": env_id("GITHUB_RUN_ID", r"[0-9]+"),
              "ciRunAttempt": env_id("GITHUB_RUN_ATTEMPT", r"[0-9]+"),
              "scope": ("baseline-only" if baseline is not None else
                        "registered-only" if registered_only else "full" if full else "subset"),
              "counts": counts,
              "softwareAccepted": full and counts["PASS"] == len(REQUIRED) * len(VERSIONS),
              "missingRegistrations": [{"case": r["case"], "apiVersion": r["apiVersion"]}
                                       for r in rows if (r["case"], r["apiVersion"]) not in registry.cases],
              "cases": rows, "baseline": baseline,
              "realAcceptance": [{"case": case, "status": "NOT RUN"} for case in REAL]}
    if baseline is not None:
        result["softwareAccepted"] = False
    (out / "report.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    lines = ["# Gateway acceptance", "", f"Scope: {result['scope']}",
             f"Commit: {sha}", f"Software accepted: {result['softwareAccepted']}",
             " | ".join(f"{s}: {n}" for s, n in counts.items()), "",
             "| Case | API | Status | Reason |", "|---|---|---|---|"]
    lines += [f"| {r['case']} | {r['apiVersion']} | {r['status']} | {r['reason'] or '-'} |"
              for r in rows]
    if baseline is not None:
        lines += ["", f"Shared API 570 smoke passed: {baseline['suitePassed']}",
                  "Shared smoke is partial evidence only; it does not count towards acceptance."]
    lines += ["", "REAL-01/02/03: NOT RUN (manual acceptance outside software gate)."]
    (out / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--case", action="append", choices=REQUIRED)
    parser.add_argument("--module", action="append", choices=MODULES)
    parser.add_argument("--api", action="append", type=int, choices=VERSIONS)
    parser.add_argument("--out", type=Path, required=True)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--registered-only", action="store_true",
                       help="CI integration of registered adapters only; never full acceptance")
    modes.add_argument("--baseline-only", action="store_true",
                        help="run existing shared smoke, not an acceptance gate")
    args = parser.parse_args()
    if (args.baseline_only or args.registered_only) and (args.case or args.module or args.api):
        parser.error("baseline-only and registered-only cannot be filtered")
    verify_matrix()
    registry = Registry()
    discover(registry, Path(__file__).parent)
    selected = None
    if args.case or args.module:
        selected = set(args.case or []) | {c for c in REQUIRED
                                           if c.split("-")[0] in (args.module or [])}
    if args.baseline_only:
        with tempfile.TemporaryDirectory(prefix="studio-baseline-evidence-") as work:
            screenshot = Path(work) / "baseline-failure.png"
            baseline = run_baseline(screenshot)
            if screenshot.is_file():
                baseline["failureScreenshot"] = screenshot.name
            report(Registry(), args.out, baseline=baseline)
            if screenshot.is_file():
                shutil.copyfile(screenshot, args.out / screenshot.name)
        return 0 if baseline["suitePassed"] else 1
    result = report(registry, args.out, cases=selected, versions=args.api,
                    registered_only=args.registered_only)
    rows = [r for r in result["cases"] if r["reason"] != "filtered"]
    if args.registered_only and not rows:
        print("NOT RUN: no independent adapters registered; full acceptance remains false")
        return 0
    for row in rows:
        print(f"{row['case']} API {row['apiVersion']}: {row['status']} ({row['reason'] or '-'})", flush=True)
    return 0 if rows and all(r["status"] == "PASS" for r in rows) else 1


if __name__ == "__main__":
    sys.exit(main())
