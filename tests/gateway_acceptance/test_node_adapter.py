"""The API-only bridge must never promote self-compared evidence to browser PASS."""
import json
import unittest
from unittest.mock import Mock, patch
from runner import CHECKS, Blocked
from node_adapter import run_node_case

class NodeAdapterEvidenceTest(unittest.TestCase):
    def evidence(self):
        return {"caseId":"GW-01","apiVersion":232,"status":"PASS",
                "gateway":[{"method":"GET","path":"/api/v1/health","status":200}],
                "upstream":[],**{k:None for k in CHECKS}}

    def test_api_only_pass_is_blocked_for_full_browser_acceptance(self):
        ctx=Mock()
        output="ACCEPTANCE_CASE "+json.dumps(self.evidence())
        with patch("node_adapter.subprocess.run",return_value=Mock(returncode=0,stdout=output)):
            with self.assertRaises(Blocked):
                run_node_case(ctx,"GW-01",232)
        ctx.observe.assert_called_once_with("gateway","GET","/api/v1/health",200,count=1)
        ctx.equal.assert_not_called()
        ctx.expect_http.assert_not_called()

    def test_failed_api_case_stays_failure(self):
        ctx=Mock()
        output="ACCEPTANCE_CASE "+json.dumps(self.evidence())
        with patch("node_adapter.subprocess.run",return_value=Mock(returncode=1,stdout=output)):
            with self.assertRaises(AssertionError):
                run_node_case(ctx,"GW-01",232)

if __name__=="__main__":
    unittest.main()
