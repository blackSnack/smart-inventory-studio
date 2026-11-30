"""Honest BLOCKED registration for VIS-01 (requires human visual screenshot review)."""
from runner import Blocked, VERSIONS


def _blocked_vis01(_ctx):
    # Per tests/gateway_acceptance/README.md, VIS-01 requires human screenshot review
    # across all DESIGN.md widths and must never be marked PASS automatically.
    raise Blocked("human visual screenshot review across DESIGN.md widths required")


def register(registry):
    for api in VERSIONS:
        registry.add("VIS-01", api, _blocked_vis01)
