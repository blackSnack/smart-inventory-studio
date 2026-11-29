# Gateway acceptance runner (#202)

Synthetic loopback only. No production service, credentials, data or photos. Existing CI and release gates are unchanged. This first increment deliberately does not convert the 13 shared API 570 smoke checkpoints into independent accepted cases.

Run from repository root with the existing Python 3.12 test environment:

- `python -m unittest discover -s tests/gateway_acceptance -p 'test_*.py'`
- `python tests/gateway_acceptance/runner.py --out artifacts/acceptance-full`
- `python tests/gateway_acceptance/runner.py --module STOCK --api 232 --out artifacts/stock-232`
- `python tests/gateway_acceptance/runner.py --case GW-01 --case READ-01 --api 570 --out artifacts/selected`
- `python tests/gateway_acceptance/runner.py --registered-only --out artifacts/registered` (CI integration only, reports all unregistered items as NOT RUN and never accepts software; empty registry is explicitly NOT RUN).
- `python tests/gateway_acceptance/runner.py --baseline-only --out artifacts/baseline` (requires the existing React CI Gateway/core and Pages builds, Playwright and STUDIO_PAGES_DIST; executes the original smoke unchanged).

Output directories must be new. Full and filtered commands exit nonzero for selected FAIL/BLOCKED/NOT RUN. The baseline-only exit code reflects the original shared smoke, **not acceptance**. Its roster can grow with the existing smoke registry but the 13 original checkpoints may not be dropped. The registered-only mode runs all delivered adapters and fails on any registered FAIL/BLOCKED; unregistered cases remain NOT RUN and fail strict acceptance. The report always retains the 42 x 2 denominator and the three manual REAL cases. A subset never marks software accepted. Matrix drift is an error.

## Adapter contract for #189/#191/#200/#201

Create a separate `case_<module>.py` here, exposing `register(registry)`. Call `registry.add("STOCK-01", 232, run_232)` and separately register API 570. Do not register partial cases. The callable receives a fresh Context with a temporary directory, an ExitStack and artifact directory. Register cleanup immediately after acquiring each resource; use ctx.stack.enter_context(...) or callback(...). No reused state, real data or route mocks. Raise Blocked for a known missing prerequisite; assertion failures are FAIL. Register the failure screenshot callback while the synthetic browser is alive (mask all credential, image and sensitive controls). The shared smoke also supports a masked failure screenshot when invoked by the baseline runner. Raw Playwright trace archives must not be uploaded: they can include headers, request bodies and screenshots. The diagnostic JSON is the sanitized structured trace; do not copy raw stdout or exceptions into artifacts.

For each case use ctx.equal(stage, expected, actual) for initial, operation, requests, response, state, journal, readback, ui and side_effects, with real observed values and independent expectations, not placeholder booleans. Record actual HTTP responses with ctx.observe(layer, method, path, status, count, body=..., query=...) (optional body/query; never pass headers). Layer is gateway or upstream. Register an independent expected ordered sequence for both layers with ctx.expect_http(layer, [{"method": "POST", "path": "/api/stock/", "status": 201, "body": {"quantity": 3}}]); count defaults to one. The runner compares exact method, path, status, count, query and body after all activity, rejecting unexpected or extra requests. Use an empty list for a proven no-request layer. Paths must exclude query strings. Explicit zero-side-effect assertions remain required where applicable. Runner cannot prove an adapter's assertions are meaningful: review the implementation and fixture isolation against the acceptance matrix. VIS-01 must include human screenshot review evidence and UPG-01 real synthetic install/persistence evidence before registration; do not mark either passed solely on geometry or unit tests.

Report values project numbers, booleans, null and allowlisted field names; arbitrary strings, headers and unknown path segments are removed. Compare exact bodies and state before projection. Do not save raw traces, real secrets or raw photos. Screenshots are only allowed for explicitly synthetic pages with credential/photo controls masked. The runner captures failures before cleanup; setup failures before browser creation have only diagnostics.

## Current limitations

No independent business adapters are delivered in this increment. Their registration and actual execution are pending the feature/test agents. Existing baseline evidence is recorded separately as shared-smoke-only; it is not acceptance. Full software acceptance remains false until the matrix is actually implemented and passing. REAL cases remain manual. New CI workflow is additive and requires review separately from existing release gates.
