import json
import tempfile
import unittest
from pathlib import Path
from runner import (BASELINE, CHECKS, REQUIRED, Blocked, Registry, baseline_evidence,
                    discover, report, safe_path, verify_matrix)


def valid(ctx):
    for stage in CHECKS:
        ctx.equal(stage, 0, 0)
    ctx.observe("gateway", "GET", "/api/v1/parts", 200)
    ctx.observe("upstream", "GET", "/api/part/", 200)
    ctx.expect_http("gateway", [{"method": "GET", "path": "/api/v1/parts", "status": 200}])
    ctx.expect_http("upstream", [{"method": "GET", "path": "/api/part/", "status": 200}])


class RunnerTests(unittest.TestCase):
    def run_report(self, registry, **kwargs):
        with tempfile.TemporaryDirectory() as work:
            out = Path(work) / "report"
            result = report(registry, out, **kwargs)
            self.assertEqual(json.loads((out / "report.json").read_text()), result)
            self.assertTrue((out / "report.md").exists())
            return result

    def test_matrix(self):
        verify_matrix()
        self.assertEqual(len(REQUIRED), 42)

    def test_missing_and_filtered_never_accept(self):
        registry = Registry()
        registry.add("GW-01", 570, valid)
        full = self.run_report(registry)
        self.assertEqual(full["counts"], {"PASS": 1, "FAIL": 0, "BLOCKED": 0, "NOT RUN": 83})
        self.assertFalse(full["softwareAccepted"])
        subset = self.run_report(registry, cases=["GW-01"], versions=[570])
        self.assertEqual(subset["scope"], "subset")
        self.assertFalse(subset["softwareAccepted"])
        self.assertEqual(sum(r["reason"] == "filtered" for r in subset["cases"]), 83)

    def test_registered_only_is_not_acceptance(self):
        registry = Registry()
        empty = self.run_report(registry, registered_only=True)
        self.assertEqual(empty["scope"], "registered-only")
        self.assertEqual(empty["counts"]["NOT RUN"], 84)
        self.assertFalse(empty["softwareAccepted"])
        registry.add("GW-01", 570, valid)
        result = self.run_report(registry, registered_only=True)
        self.assertEqual(result["counts"]["PASS"], 1)
        self.assertEqual(len(result["missingRegistrations"]), 83)
        self.assertFalse(result["softwareAccepted"])

    def test_wrong_request_and_state_fail(self):
        for stage in ("requests", "state"):
            registry = Registry()
            def wrong(ctx):
                ctx.equal(stage, 10, 11)
            registry.add("GW-01", 232, wrong)
            result = self.run_report(registry)
            self.assertEqual(result["counts"]["FAIL"], 1)
            self.assertFalse(result["softwareAccepted"])

    def test_dynamic_operation_path_is_safely_matched(self):
        registry = Registry()
        def dynamic(ctx):
            for stage in CHECKS:
                ctx.equal(stage, 0, 0)
            ctx.observe("gateway", "POST", "/api/v1/native/operation-123/execute", 200)
            ctx.observe("upstream", "POST", "/api/stock/transfer/", 201)
            ctx.expect_http("gateway", [{"method": "POST",
                "path": "/api/v1/native/:redacted/execute", "status": 200}])
            ctx.expect_http("upstream", [{"method": "POST",
                "path": "/api/stock/transfer/", "status": 201}])
        registry.add("STOCK-02", 232, dynamic)
        result = self.run_report(registry)
        row = next(r for r in result["cases"] if r["case"] == "STOCK-02" and r["apiVersion"] == 232)
        self.assertEqual(row["status"], "PASS")
        self.assertEqual(row["http"]["gateway"][0]["path"], "/api/v1/native/:redacted/execute")

    def test_lost_upstream_acknowledgement_is_recorded_without_inventing_status(self):
        registry = Registry()
        def lost_ack(ctx):
            for stage in CHECKS:
                ctx.equal(stage, 0, 0)
            ctx.expect_http("gateway", [])
            ctx.observe("upstream", "POST", "/api/stock/transfer/", None,
                        body={"items": [{"pk": 9, "quantity": "10"}], "location": 3})
            ctx.expect_http("upstream", [{"method": "POST", "path": "/api/stock/transfer/",
                                         "status": None,
                                         "body": {"items": [{"pk": 9, "quantity": "10"}], "location": 3}}])
        registry.add("STOCK-09", 570, lost_ack)
        result = self.run_report(registry)
        row = next(r for r in result["cases"] if r["case"] == "STOCK-09" and r["apiVersion"] == 570)
        self.assertEqual(row["status"], "PASS")
        self.assertIsNone(row["http"]["upstream"][0]["status"])

    def test_observed_http_mismatch_and_extra_write(self):
        for method, path, status, body in (
            ("GET", "/api/stock/", 201, {"quantity": 3}),
            ("POST", "/api/part/", 201, {"quantity": 3}),
            ("POST", "/api/stock/", 500, {"quantity": 3}),
            ("POST", "/api/stock/", 201, {"quantity": True}),
        ):
            registry = Registry()
            def wrong(ctx):
                for stage in CHECKS:
                    ctx.equal(stage, 0, 0)
                ctx.expect_http("gateway", [])
                ctx.expect_http("upstream", [{"method": "POST", "path": "/api/stock/",
                    "status": 201, "body": {"quantity": 3}}])
                ctx.observe("upstream", method, path, status, body=body)
            registry.add("STOCK-01", 232, wrong)
            result = self.run_report(registry)
            row = next(r for r in result["cases"] if r["case"] == "STOCK-01" and r["apiVersion"] == 232)
            self.assertEqual(row["status"], "FAIL")
            self.assertFalse(row["httpChecks"][1]["passed"])
        registry = Registry()
        def extra(ctx):
            valid(ctx)
            ctx.observe("upstream", "POST", "/api/stock/", 201)
        registry.add("STOCK-01", 570, extra)
        self.assertEqual(self.run_report(registry)["counts"]["FAIL"], 1)

    def test_raw_string_evidence_mismatch_is_not_hidden_by_redaction(self):
        registry = Registry()
        def wrong(ctx):
            for stage in CHECKS:
                ctx.equal(stage, 0, 0)
            ctx.expect_http("gateway", [])
            ctx.expect_http("upstream", [{"method": "POST", "path": "/api/stock/transfer/",
                                         "status": 201, "body": {"quantity": "10"}}])
            ctx.observe("upstream", "POST", "/api/stock/transfer/", 201, body={"quantity": "11"})
        registry.add("STOCK-02", 570, wrong)
        result = self.run_report(registry)
        row = next(r for r in result["cases"] if r["case"] == "STOCK-02" and r["apiVersion"] == 570)
        self.assertEqual(row["status"], "FAIL")
        self.assertFalse(row["httpChecks"][1]["passed"])

    def test_execution_error_records_safe_type_and_line_numbers(self):
        registry = Registry()
        def broken(ctx):
            raise RuntimeError("secret-token must not be persisted")
        registry.add("GW-01", 232, broken)
        result = self.run_report(registry)
        row = next(r for r in result["cases"] if r["case"] == "GW-01" and r["apiVersion"] == 232)
        self.assertEqual(row["status"], "FAIL")
        self.assertEqual(row["reason"], "execution-error")
        self.assertEqual(row["errorType"], "RuntimeError")
        self.assertTrue(row["errorLines"])
        self.assertNotIn("secret-token", json.dumps(result))
        self.assertNotIn(str(Path(__file__).resolve().parents[2]), json.dumps(result))

    def test_caught_assertion_is_still_failure(self):
        registry = Registry()
        def caught(ctx):
            valid(ctx)
            try:
                ctx.equal("state", {"quantity": 1}, {"quantity": True})
            except AssertionError:
                pass
        registry.add("GW-01", 232, caught)
        self.assertEqual(self.run_report(registry)["counts"]["FAIL"], 1)

    def test_missing_checks_and_duplicate(self):
        registry = Registry()
        registry.add("GW-01", 232, lambda ctx: None)
        with self.assertRaises(ValueError):
            registry.add("GW-01", 232, valid)
        self.assertEqual(self.run_report(registry)["counts"]["FAIL"], 1)

    def test_cleanup_and_isolation(self):
        registry = Registry()
        paths, cleaned = [], []
        def blocked(ctx):
            paths.append(ctx.directory)
            ctx.stack.callback(cleaned.append, ctx.version)
            raise Blocked("secret-token")
        def broken_cleanup(ctx):
            paths.append(ctx.directory)
            valid(ctx)
            def cleanup():
                raise RuntimeError("secret-token")
            ctx.stack.callback(cleanup)
        registry.add("GW-01", 232, blocked)
        registry.add("GW-01", 570, broken_cleanup)
        result = self.run_report(registry)
        self.assertEqual(result["counts"]["BLOCKED"], 1)
        self.assertEqual(result["counts"]["FAIL"], 1)
        self.assertEqual(cleaned, [232])
        self.assertNotEqual(*paths)
        self.assertTrue(all(not p.exists() for p in paths))
        self.assertNotIn("secret-token", json.dumps(result))

    def test_redaction(self):
        registry = Registry()
        def unsafe(ctx):
            ctx.equal("requests", {"token-secret": "Bearer abc"}, {"token-secret": "wrong"})
        registry.add("GW-01", 232, unsafe)
        result = self.run_report(registry)
        self.assertNotIn("token-secret", json.dumps(result))
        self.assertNotIn("Bearer abc", json.dumps(result))

    def test_all_registered_gate(self):
        registry = Registry()
        for case in REQUIRED:
            for version in (232, 570):
                registry.add(case, version, valid)
        self.assertTrue(self.run_report(registry)["softwareAccepted"])
        self.assertFalse(self.run_report(registry, versions=[570])["softwareAccepted"])
        self.assertFalse(self.run_report(registry, registered_only=True)["softwareAccepted"])

    def test_baseline_requires_all_and_success_exit(self):
        lines = []
        for case in BASELINE:
            lines += ["CASE BEGIN " + case, "CASE PASS " + json.dumps(
                {"case": case, "apiVersion": 570, "gateway": [{"method": "GET", "path": "/api/v1/parts", "status": 200, "count": 1}],
                 "upstream": [{"method": "GET", "path": "/api/part/", "status": 200, "count": 1}],
                 "inventoryWrites": 0})]
        lines.append("CASE SUMMARY " + json.dumps({"suitePassed": True, "passed": list(BASELINE),
                      "notPassed": [], "activeAtFailure": None}))
        self.assertTrue(baseline_evidence("\n".join(lines), 0)["suitePassed"])
        additional = lines + ["CASE PASS " + json.dumps({"case": "ERR-02-lost-ack-restart-ui",
                                                          "apiVersion": 232, "status": "PASS"})]
        self.assertTrue(baseline_evidence("\n".join(additional), 0)["suitePassed"])
        self.assertFalse(baseline_evidence("\n".join(additional), 1)["suitePassed"])
        with self.assertRaises(ValueError):
            baseline_evidence("\n".join(lines + [lines[1]]), 0)
        self.assertFalse(baseline_evidence("\n".join(lines), 1)["suitePassed"])
        self.assertFalse(baseline_evidence("\n".join(lines[2:]), 0)["suitePassed"])
        self.assertFalse(baseline_evidence("", 0)["suitePassed"])
        result = self.run_report(Registry(), baseline=baseline_evidence("\n".join(lines), 0))
        self.assertFalse(result["softwareAccepted"])
        self.assertEqual(result["counts"]["NOT RUN"], 84)

    def test_safe_path_and_ai07_lcsc_baseline_evidence(self):
        self.assertEqual(safe_path("/api/v1/suppliers/lcsc/products/C123456"),
                         "/api/v1/suppliers/lcsc/products/:redacted")
        self.assertEqual(safe_path("/rest/wmsc2agent/search/product"),
                         "/rest/wmsc2agent/search/product")
        self.assertEqual(safe_path("/rest/wmsc2agent/product/info/C123456"),
                         "/rest/wmsc2agent/product/info/:redacted")
        for bad in ("/etc/passwd", "/rest/wmsc2agent/search/product?secret=x", "/../api/parts", "/api/v1/parts "):
            with self.assertRaises(ValueError):
                safe_path(bad)
        lines = []
        for case in BASELINE:
            lines.append("CASE BEGIN " + case)
            if case == "AI-07":
                lines.append("CASE PASS " + json.dumps({
                    "case": "AI-07", "apiVersion": 570,
                    "gateway": [
                        {"method": "POST", "path": "/api/v1/photo-intake/recognize", "status": 200, "count": 1},
                        {"method": "POST", "path": "/api/v1/admin/connections/lcsc/test", "status": 200, "count": 1},
                        {"method": "POST", "path": "/api/v1/suppliers/lcsc/search", "status": 200, "count": 1},
                        {"method": "GET", "path": "/api/v1/suppliers/lcsc/products/C123456", "status": 200, "count": 1},
                    ],
                    "upstream": [
                        {"method": "POST", "path": "/v1/chat/completions", "status": 200, "count": 1},
                        {"method": "GET", "path": "/rest/wmsc2agent/search/product", "status": 200, "count": 2},
                        {"method": "GET", "path": "/rest/wmsc2agent/product/info/C123456", "status": 200, "count": 1},
                    ],
                    "inventoryWrites": 0,
                }))
            else:
                lines.append("CASE PASS " + json.dumps({
                    "case": case, "apiVersion": 570,
                    "gateway": [{"method": "GET", "path": "/api/v1/parts", "status": 200, "count": 1}],
                    "upstream": [{"method": "GET", "path": "/api/part/", "status": 200, "count": 1}],
                    "inventoryWrites": 0,
                }))
        lines.append("CASE SUMMARY " + json.dumps({"suitePassed": True, "passed": list(BASELINE),
                                                   "notPassed": [], "activeAtFailure": None}))
        parsed = baseline_evidence("\n".join(lines), 0)
        self.assertTrue(parsed["suitePassed"])
        ai07 = next(row for row in parsed["cases"] if row["case"] == "AI-07")
        self.assertEqual(ai07["status"], "PASS")
        self.assertEqual([e["path"] for e in ai07["upstream"]], [
            "/v1/chat/completions",
            "/rest/wmsc2agent/search/product",
            "/rest/wmsc2agent/product/info/:redacted",
        ])

    def test_discover_registers_dual_version_ai_intake_cases(self):
        registry = Registry()
        discover(registry, Path(__file__).resolve().parent)
        for case in ("AI-02", "AI-03", "AI-04", "AI-05", "AI-07", "AI-08"):
            for api in (232, 570):
                self.assertIn((case, api), registry.cases)


if __name__ == "__main__":
    unittest.main()
