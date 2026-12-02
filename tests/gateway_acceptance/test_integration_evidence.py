import json
import unittest
from integration_evidence import fault_slices, summarize


class IntegrationEvidenceTests(unittest.TestCase):
    def test_disconnect_and_applied_lost_ack_retained_without_headers(self):
        raw = {"case": "ERR-02-lost-ack-restart-ui", "apiVersion": 232, "status": "PASS",
               "gateway": [{"method": "POST", "path": "/api/v1/native/abc/execute?secret=hidden",
                            "status": 200, "state": "unknown", "elapsedMs": 12}],
               "upstream": [{"method": "POST", "path": "/api/stock/", "outcome": "lost-ack",
                             "fault": "lost-ack", "applied": True,
                             "body": {"quantity": 3, "token": "private-token"},
                             "headers": {"authorization": "private-token"}}],
               "inventoryWrites": 1}
        out = fault_slices("CASE SUMMARY {}\nCASE PASS " + json.dumps(raw))
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]["gateway"][0]["journalState"], "unknown")
        self.assertEqual(out[0]["upstream"][0]["outcome"], "lost-ack")
        self.assertTrue(out[0]["upstream"][0]["applied"])
        self.assertIsNone(out[0]["upstream"][0]["status"])
        self.assertFalse(out[0]["fullAcceptance"])
        self.assertNotIn("private-token", json.dumps(out))
        self.assertNotIn("secret=hidden", json.dumps(out))

    def test_http_failure_preserved_as_status(self):
        row = summarize({"apiVersion": 570, "status": "FAIL",
                         "upstream": [{"method": "GET", "path": "/api/part/", "outcome": 503}]},
                        "READ-02-search-failure-ui", 570, "fault-slice-only")
        self.assertEqual(row["upstream"][0]["status"], 503)
        self.assertEqual(row["status"], "FAIL")

    def test_node_tap_escaped_nested_json(self):
        raw = {"case": "AI-08-real-deadline", "apiVersion": 232, "status": "PASS",
               "ai": [{"method": "POST", "path": "/v1/chat/completions",
                       "outcome": "cancelled", "fault": "hold",
                       "body": {"messages": [{"content": json.dumps({"quantity": 3,
                                                                     "label": "A#B\\\\C"})}]}}]}
        payload = json.dumps(raw)
        tap = payload.replace("\\", "\\\\").replace("#", "\\#")
        for marker in ("CASE PASS " + payload, "# CASE PASS " + tap):
            rows = fault_slices("CASE SUMMARY {}\n" + marker)
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["ai"][0]["outcome"], "cancelled")
            self.assertEqual(rows[0]["status"], "PASS")
            self.assertFalse(rows[0]["fullAcceptance"])

    def test_duplicate_fault_marker_rejected(self):
        line = 'CASE PASS {"case":"AI-08-real-deadline","apiVersion":570,"status":"PASS"}'
        with self.assertRaises(ValueError):
            fault_slices("CASE SUMMARY {}\n" + line + "\n" + line)


if __name__ == "__main__":
    unittest.main()
