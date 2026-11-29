# 1.0.0-rc.1 — unapproved freeze candidate (2026-11-29)

Based on 0.5.0-draft exact bytes. Independent candidate path only; the bundled catalog and its checksum are unchanged.

- Adds TVS, phototransistor-output optocouplers, switching regulators, discrete indicator LEDs and single-use fuses, using one public LCSC product-page example each.
- 26 new stable field keys, 50 additional category/field pairs; no existing category or field key deleted or renamed. Existing field properties retained; 67 previously unannotated fields receive proposed semantic annotations. These annotations are engineering proposals, not independently reviewed vendor definitions.
- Preserve explicit unit and type for every existing field. Separate TVS stand-off, breakdown, clamping and pulse ratings; optocoupler CTR and isolation conditions; LED optical/forward values; DC/AC fuse rating and interrupt conditions. No guessed numeric enum values or rating conditions.
- Numeric review currently supports unsigned explicit-unit scalars; signed ratings remain blocked for review (e.g. P-channel/negative supply), not normalized to absolute magnitude. Conditioned strings require explicit conditions in offline review. Measured values cannot become standard parameter values. Actual manufacturer limits are not universally defined by a category.
- No changes to active AI, browser, Gateway or production authorization. No production approval or generic pooling. No real inventory sample. See README for evidence and outstanding reviews.
