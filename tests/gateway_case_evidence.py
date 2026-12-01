"""Per-case HTTP evidence for synthetic Gateway browser acceptance only."""
import json
import os
from contextlib import contextmanager
import re
from collections import Counter
from urllib.parse import urlparse

CASE_IDS = (\n    'AI-07',\n)\n\nBASELINE_CASES = (
    "GW-01", "READ-01", "AI-01", "STOCK-01", "DEF-01", "DEF-02",
    "DEF-03", "STOCK-02", "STOCK-03", "CAB-01", "STOCK-04",
    "STOCK-05", "CAB-02",
)
PREPARE = ("POST", r"/api/v1/native/prepare")
EXECUTE = ("POST", r"/api/v1/native/[^/]+/execute")

class CaseEvidence:
    """Observe actual responses, not Playwright route mocks or invented outcomes.

    Only method, path (without query), status and counts enter the report.
    Business-specific payload/readback assertions stay in the scenario.
    """
    def __init__(self,api_version=570):
        self.api_version = api_version
        self.gateway = []
        self.upstream = []
        self.active = None
        self.completed = []

    @contextmanager
    def failure_capture(self, get_page):
        """Opt-in synthetic screenshot before the Playwright context exits."""
        try:
            yield
        except BaseException:
            target = os.environ.get("STUDIO_CASE_FAILURE_SCREENSHOT")
            if target:
                try:
                    page = get_page()
                    page.screenshot(path=target, full_page=True, timeout=5000,
                                    mask=[page.locator("input, textarea, img, canvas, video, [contenteditable=true]")])
                except Exception:
                    pass  # Preserve the original failure.
            raise

    def browser_response(self, response, origin):
        url = urlparse(response.url)
        if response.url.startswith(origin + "/api/v1/"):
            self.gateway.append((response.request.method, url.path, response.status))

    def upstream_response(self, method, path, status):
        self.upstream.append((method, urlparse(path).path, status))

    def begin(self, case):
        assert self.active is None, ("unfinished case", self.active)
        assert case in BASELINE_CASES + CASE_IDS and case not in self.completed, case
        self.active = (case, len(self.gateway), len(self.upstream))
        print("CASE BEGIN", case, flush=True)

    @staticmethod
    def _require(events, requirements, layer):
        for method, pattern in requirements:
            assert any(m == method and re.fullmatch(pattern, p) and 200 <= status < 300
                       for m, p, status in events), (layer, method, pattern, events)

    @staticmethod
    def _counts(events):
        return [{"method": m, "path": p, "status": status, "count": n}
                for (m, p, status), n in sorted(Counter(events).items())]

    def finish(self, *, gateway=(), upstream=(), inventory_writes):
        assert self.active is not None
        case, g, u = self.active
        browser, provider = self.gateway[g:], self.upstream[u:]
        self._require(browser, gateway, "gateway")
        self._require(provider, upstream, "upstream")
        mutations = [e for e in provider if e[0] in ("POST", "PUT", "PATCH", "DELETE")
                     and e[1].startswith("/api/")]
        assert len(mutations) == inventory_writes, (case, inventory_writes, mutations)
        print("CASE PASS " + json.dumps({"case": case, "apiVersion": self.api_version,
              "gateway": self._counts(browser), "upstream": self._counts(provider),
              "inventoryWrites": len(mutations)}, ensure_ascii=False), flush=True)
        self.completed.append(case)
        self.active = None

    def summary(self, suite_passed):
        missing = [c for c in BASELINE_CASES if c not in self.completed]
        print("CASE SUMMARY " + json.dumps({"suitePassed": suite_passed,
              "passed": self.completed, "notPassed": missing,
              "activeAtFailure": self.active[0] if self.active else None}), flush=True)
        if suite_passed:
            assert not missing and self.active is None, missing
