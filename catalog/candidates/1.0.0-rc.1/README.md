# STD-01 catalog candidate and coverage report

Status: **UNAPPROVED / BLOCKED for freeze**. The production/runtime input remains catalog/electronic-parts.json (0.5.0-draft). This folder is never selected by the Gateway or browser build. No new category or template is written to InvenTree by these tools.

| Metric | Baseline | Candidate |
|---|---:|---:|
| Category keys | 19 | 24 |
| Parameter definitions | 111 | 137 |
| Category/field pairs | 191 | 241 |
| Explicit semantic annotations | 44 | 137 |
| Retained old keys and categories | 111 / 19 | 111 / 19 |
| Independently reviewed field/source pairs for freeze | not established | 0 / 241 |
| Actual anonymous inventory coverage | NOT AVAILABLE | NOT AVAILABLE |

There are 114 string fields, 19 numeric fields and 4 enum fields in the candidate. A semantic annotation is not an evidence review. Numeric fields use existing units (explicit unsigned SI or mm). Conditions are intentionally text; no fabricated min/max or enum options. Per-field valueRules describe the offline review representation. Measurements are separate observations, never a catalog rating; null alone is unknown. Explicit ranges can be checked for ordered endpoints and a declared unit, but this is not proof the endpoints or conditions are correct for a product.

### Public source vocabulary (checked 2026-11-29)

| Candidate category | Public example | Observed vocabulary / unresolved conditions |
|---|---|---|
| diode.tvs | [LCSC C151254](https://www.lcsc.com/product-detail/C151254.html) | Stand-off, breakdown, clamping and pulse current/power differ. Pulse waveform is specified for current/power; clamping and leakage need their applicable test conditions verified. |
| isolator.optocoupler.phototransistor | [LCSC C3025163](https://www.lcsc.com/product-detail/Transistor-Output-Optocoupler_GOODWORK-PC817B_C3025163.html) | CTR, isolation, input/output type and switching times. Product listing and translated descriptions require independent datasheet confirmation; no bare CTR or isolation value assumed. |
| regulator.switching | [LCSC C116713](https://www.lcsc.com/product-detail/dc-dc-converters_texas-instruments-lm2596s-5-0-nopb_C116713.html) | Buck topology, switching frequency, output count, internal switch, input range and output characteristics. Operating voltage is not automatically an absolute maximum. |
| led.indicator | [LCSC C375446](https://www.lcsc.com/product-detail/C375446.html) | Emission/lens color, spectral and luminous values, forward current/voltage. Optical ranges depend on drive and test conditions. |
| protection.fuse | [LCSC C41398696](https://www.lcsc.com/product-detail/C41398696.html) | DC voltage and current ratings, interrupt rating and melting I²t. Listing omits I²t unit; do not infer it or an AC rating. |

Sources are public vocabulary examples, not an LCSC category export or field-by-field freeze evidence. Existing source examples have not all been independently re-reviewed. Some broad existing keys need semantic disambiguation, e.g. rated_current (continuous vs thermal), rated_voltage (AC/DC), operating_temperature (ambient vs junction), signed semiconductor voltage; no automatic migration or conversion. New conditional fields must not silently strip conditions. The candidate alias collision check uses NFKC, case folding and whitespace normalization within each category. Mapping still uses existing exact labels/aliases and requires operator-confirmed bindings; a name match is not semantic approval.

### Offline verification

After the existing core build:
    
    node tools/check-catalog-candidate.mjs
    node --test tests/catalog-candidate.test.mjs

The checker validates both byte hashes, additive compatibility and candidate metadata/rules. It emits the logical native-catalog hash separately from the byte SHA-256. The test suite checks all category mappings, unknowns, conditions, ordered limits, invalid unit/key/alias mutations, production rejection, and the actual Gateway draft-route function using an injected synthetic transport. This is a contract test, NOT a deployed HTTPS browser test or live AI retrieval. Existing API 232/570 template adapters remain unchanged; actual template schema/readback and future UI rollout are separate acceptance tasks.

For authorized anonymous input only, outside the repository:

    node tools/check-catalog-candidate.mjs --coverage /private/aggregate.json
    node tools/check-catalog-candidate.mjs --freeze-review /private/review.json

Use the existing CATALOG-COVERAGE and CATALOG-FREEZE-REVIEW schemas with this candidate's exact version and SHA256SUMS. No private inputs or reports are committed. The synthetic test aggregate maps 24 of 29 artificial Part records (82.75%); this demonstrates the counting algorithm only and must never be reported as actual inventory coverage. Empty/missing coverage stays null. Even 100% mapping cannot freeze without all 241 field/source reviews and independent G2 authorization. The checker always reports productionApproval=false.

### Outstanding before formal v1.0

- Authorized local anonymized category counts and visibility evidence; review all unmapped categories and exclusions.
- Verify category scope and each of 241 field pairs, including labels, units, aliases, enum vocabulary, applicable conditions and vendor-specific range limits; reconcile ambiguities and signed scalar limitations.
- Review actual API 232 and API 570 template semantics, mapping and readback using the separately authorized disposable environment. Confirm AI candidate vocabulary without allowing measured or unsourced guesses into inventory.
- Approve exact candidate bytes and the logical catalog hash separately; explicit human G2 freeze decision, migration plan and production authorization. No automatic freeze or runtime promotion.

The candidate `source-evidence.json` binds all 50 added category/field pairs to the candidate hash. 47 pairs have observed vocabulary in the linked product listing; 3 are explicit category-level proposals not observed in the example. All remain `reviewed:false`. The expanded synthetic adapter tests exercise the actual InvenTreeAssociationReader with the distinct API 232 `parameter_template` and API 570 `template` relation forms, explicit type review and evidence-gated photo inheritance. No remote HTTP instance or write is involved.
