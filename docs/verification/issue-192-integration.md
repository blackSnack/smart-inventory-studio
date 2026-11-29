# #192 isolated integration evidence ledger

Main baseline: 1cbb1bca5c8361894496a8ecb7fed1afbbb27be0. This branch is an isolated test merge, not a release or completion. All feature and QA PRs remain independently reviewable; no production data, real service, trust-store changes or relaxed gates.

| PR | Issue | Pinned head | Scope before integration |
|---|---|---|---|
| #204 | #189 | 79ec979d98589ea83e10c9ec88c3b3897b8a7b53 | Stock operations; scoped synthetic |
| #205 | #191 | 162c08ab361ed1ec41d99accb5e1385528ac21aa | CSV intake; partial DEF-06 |
| #206 | #201 | 7e3eec84436f012764f331193ac014d3cc4c8318 | dual-version fault cases; scoped |
| #207 | #200 | 37b2c8074624bc3acf67519813cc7a9cc248981f | dual-version HTTP; targeted browser |
| #208 | #202 | e0bc07defbe794fe5d5997bfb8e9f22ae477d5ce | runner; strict gate |
| #209 | #190 | dcc1d04c9c944bf0c005572e0b2f8870ab8aee52 | cabinet UI; shared API570 |
| #211 | #157 | 532f208e3bcdd9dcc0c06c2f9a26e7e48a9271ac | dialect corrections |
| #213 | #203 | f8f206ca02e73907c3a5c8ad5bda71ddfcceca77 | installed synthetic Windows tool |

All eight pinned branch heads had successful existing CI before integration. This is not current integration evidence. #210 (43e0cd0) excluded because React preview failed selecting the direct parameter template in AI-06 (run 46239109357); AI-05/07 external retrieval/attachment evidence still blocked. #212 is a nonactive, unfrozen catalog candidate; kept separate, no production activation.

Conflict resolution: preserve #204 merge-specific authorization and #209 cabinet intents in the same UI; combine the #205 CSV entry and #209 controls without discarding either. Preserve all shared smoke assertions, extend roster by union, separate subsequent #201 fault evidence markers. No feature branch refs overwritten.

## Integration execution

Existing CI, Gateway CI (Windows/Linux), React preview, and release workflows are unchanged. Additive acceptance workflow executes:
- existing shared smoke with expanded roster, #201 fault slices and sanitized artifacts;
- #200 independent READ-01, AI-01, STOCK-01 browser slices for API 232 and 570, separate fixture processes and reports (partial evidence only);
- registered independent cases; strict 84-slot matrix on this integration PR (nonzero until all complete).
- #203 installed package tests execute in existing Windows Gateway CI, not a user's Windows.

All 42 x 2 required cells remain NOT RUN for complete acceptance until real independent case registration/execution and complete contract review. Scoped evidence does not promote cells. See docs/GATEWAY-E2E-PLAN.md and docs/verification/issue-200-coverage.md for individual requirements. VIS-01 requires current integrated actual screenshot review at all nine widths across all states, not just cabinet captures. UPG-01 requires package persistence and browser update state together. REAL-01/02/03 remain manual NOT RUN. Do not close #192 or dependent issues based on this integration branch.
