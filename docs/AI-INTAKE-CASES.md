# AI Intake V2 — E2E Case Matrix

This matrix is the acceptance contract for the synthetic browser → HTTPS Gateway → virtual InvenTree/AI/LCSC providers → readback → browser echo path. It supplements the executable browser cases in [gateway-browser-smoke.py](../tests/gateway-browser-smoke.py) and [gateway_ai_intake_cases.py](../tests/gateway_ai_intake_cases.py). CI uses synthetic upstreams and credentials only; it does not claim live InvenTree, AI, LCSC or physical-device validation.

## Version-specific InvenTree contract

| Operation | InvenTree 0.16.7 / API 232 | InvenTree 1.7.4 / API 570 |
|---|---|---|
| Parameter template collection | `GET/POST /api/part/parameter/template/` | `GET/POST /api/parameter/template/` |
| Category-template relation | `/api/part/category/parameters/`, relation field `parameter_template` | `/api/part/category/parameters/`, relation field `template` |
| Part parameter | `POST /api/part/parameter/`, body `part, template, data` | `POST /api/parameter/`, body `model_type=part.part, model_id, template, data` |
| Parameter readback | `GET /api/part/parameter/?part=<id>` | `GET /api/parameter/?model_type=part.part&model_id=<id>` |
| Stock receipt create | `POST /api/stock/`, body `part, location, quantity`; response is an object | `POST /api/stock/`, same body; adapter consumes the version's list response |
| Stock location metadata | `/api/stock/location/<id>/metadata/` | `/api/metadata/stocklocation/<id>/` |

The API 232 and API 570 contracts are intentionally tested separately. The API 232 receipt fixture returns an object; the API 570 fixture returns a one-item list. They must not be normalized into one fabricated upstream response.

## Cases

### AI-01 — Photo intake and local code assistance

- **Initial state:** isolated Gateway session; synthetic label image containing a QR code and Code 128 value; no Part/Stock mutation.
- **UI action:** select the image and submit “发送照片并获取草稿”; inspect the raw-code disclosure.
- **Gateway request:** `POST /api/v1/photo-intake/recognize`, `multipart/form-data`, image field plus recognition metadata.
- **Virtual upstream:** `POST /v1/chat/completions` with synthetic image content; local QR/Code 128 decoder runs independently.
- **Expected response:** reviewed draft with raw decoded codes retained as evidence; decoded code must not silently overwrite MPN/SKU.
- **Expected data change:** none in InvenTree; zero category, Part, parameter, attachment or Stock writes.
- **Readback/UI:** raw QR and Code 128 values are visible in the expanded evidence disclosure; draft values remain editable.
- **Evidence:** browser smoke AI-01 assertions and screenshot evidence at 320/375/390/430/768/1024/1280/1440/1920 CSS-pixel widths.

### AI-02 — Existing Part matching and independent package receipts

- **Initial state:** synthetic existing Parts (including a unique exact-identity match and a conflicting identity); two packages with independent quantities 7 and 13; known Stock baselines.
- **UI action:** select package 1 or package 2 separately, confirm the draft, match the exact identity, select the existing Part, choose location and confirm quantity.
- **Gateway requests:** `POST /api/v1/photo-intake/match`; `POST /api/v1/native/prepare`; `POST /api/v1/native/<operation-id>/execute`.
- **Upstream request:** `POST /api/stock/` with `{part, location, quantity}`; response shape is version-specific as above.
- **Expected response:** exact match returns only the existing Part ID; conflict and failed identity lookup do not prepare a write; native preparation reports `executionAllowed=false` until the four explicit isolated-instance approvals are checked.
- **Expected data change:** exactly one Stock row per approved package; quantity and location correspond to that package only; no Part/definition writes.
- **Readback/UI:** Gateway re-reads Stock and the selected Part; the UI echoes the resulting quantity/location. The other package remains unchanged.
- **Evidence:** AI-02 receipt slices plus stock baseline assertions.
- **Duplicate request check:** the browser dispatches two synchronous clicks while the synthetic identity upstream is held open; exactly one Gateway `POST /api/v1/photo-intake/match` is permitted. A synchronous in-flight ref guards both recognition and matching. Native operation idempotency remains covered by the Gateway reliability suite.

### AI-03 — Unbranded Partial Part, missing category/template, explicit mapping

- **Initial state:** clear synthetic label with MPN and package value but no manufacturer/supplier; no matching Part; no InvenTree category named for the catalog category; no matching parameter template or relation.
- **UI action:** confirm the Partial draft; verify matching returns insufficient rather than reusing inventory; explicitly choose independent Partial Part creation and acknowledge duplicate risk; create the missing category, create the string template, explicitly associate it with the catalog field; create the Part and choose which recognized fields to inherit.
- **Gateway requests:** `POST /api/v1/photo-intake/match`; repeated `POST /api/v1/native/prepare` and `POST /api/v1/native/<operation-id>/execute` for category, template, relation and Part/enrichment operations.
- **Upstream requests:**
  - `POST /api/part/category/` to create the synthetic category.
  - API 232: `POST /api/part/parameter/template/`; API 570: `POST /api/parameter/template/`.
  - API 232 relation body: `{category, parameter_template, default_value}`; API 570: `{category, template, default_value}`, both at `POST /api/part/category/parameters/`.
  - `POST /api/part/` to create the Partial Part.
  - API 232 parameter body: `{part, template, data}`; API 570: `{model_type:'part.part', model_id, template, data}`.
- **Expected response:** identity matching returns `insufficient` with no candidate ID; it does not attempt reuse. The user must explicitly choose the Partial Part path and acknowledge duplicate-identity risk; without this acknowledgement the UI must not send `POST /api/v1/native/prepare`. Every definition/mapping/Part/enrichment action has its own prepared review; no operation is executable before the isolated-instance, permission, identity and explicit-write approvals.
- **Expected data change:** one category, one parameter template, one category-template relation, one Part with no manufacturer/supplier identity links, and only the explicitly included `package=0603` parameter. Unmapped `resistance` is explicitly skipped rather than guessed.
- **Readback/UI:** category, template and relation are read back; the new Part retains the chosen category; the package parameter is read back and echoed in the UI.
- **Evidence:** AI-03 assertions, synthetic upstream write arrays, parameter readback and the per-version relation-body assertion.

### AI-04 — Multiple packages remain independent

- **Initial state:** one photo response contains two synthetic packages with different quantities and identities.
- **UI action:** select package 2 after editing package 1; return to package selection and inspect the second draft.
- **Gateway request:** photo recognition only; package selection itself must not issue an InvenTree write.
- **Expected response:** selected package 2 displays its own MPN and quantity; package 1 values are not reused.
- **Expected data change:** none until the user separately confirms a native operation.
- **Readback/UI:** selected package MPN and quantity are visible; no stale values from the previous package.

### AI-05 — AI parameter suggestions are unverified drafts

- **Initial state:** synthetic draft with an allowlisted set of catalog keys and no source retrieval authorization.
- **UI action:** request AI parameter suggestions, inspect suggestion provenance, then edit an identity field.
- **Gateway request:** `POST /api/v1/enrichment/suggest` with Part identity, known values and `allowedKeys`.
- **Virtual upstream:** `POST /v1/chat/completions` with synthetic provider response.
- **Expected response:** only allowlisted keys survive; model-fabricated URLs/locators are stripped; `retrievalVerified=false`, `retrievalSupported=false`, `writeEnabled=false`.
- **Expected data change:** no parameter, attachment, category, Part or Stock writes.
- **Readback/UI:** suggestions remain review-only; changing MPN revokes the prior field confirmations and overall approval; returning to the original MPN does not restore stale confirmation; explicit reconfirmation is required before matching.

### AI-06 — Approved parameter and source-link writes

- **Initial state:** existing synthetic Part with an explicitly reviewed category/template relation; no parameter value or source attachment for the selected fields.
- **UI action:** select the exact template, review the value and HTTPS source links, approve each native operation.
- **Gateway requests:** `POST /api/v1/native/prepare`; `POST /api/v1/native/<operation-id>/execute`.
- **Upstream requests:** API 232 `POST /api/part/parameter/`; API 570 `POST /api/parameter/`; source links use `POST /api/attachment/` with `{model_type:'part', model_id, link, comment}`.
- **Expected response:** preparation is non-executable until explicit approval; each execution returns verified only after readback.
- **Expected data change:** only selected parameter and source-link rows are added; no binary image/datasheet is downloaded by this path.
- **Readback/UI:** parameter value and attachment links are re-read and shown against the same Part.

### AI-07 — External LCSC retrieval

- **Software status:** synthetic browser E2E implemented. A Gateway administrator configures the official API key/secret; credentials are encrypted at rest and never returned to the browser or AI provider. The Gateway uses the documented signed read-only endpoints only: `GET https://ips.lcsc.com/rest/wmsc2agent/search/product` and `GET https://ips.lcsc.com/rest/wmsc2agent/product/info/{product_number}`.
- **UI action:** confirm the recognized component identity, search by MPN/LCSC code, choose a candidate, read product details, inspect official product/datasheet links, and explicitly apply only to empty draft fields.
- **Gateway requests:** `PUT /api/v1/admin/connections/lcsc`, `POST /api/v1/admin/connections/lcsc/test`, `POST /api/v1/suppliers/lcsc/search`, `GET /api/v1/suppliers/lcsc/products/{C-code}`.
- **Virtual upstream:** synthetic transport is injected below the real LCSC provider; it receives the exact signed query for search/test/detail. CI asserts the signature, absence of the secret from query parameters, exact Gateway method/path, virtual upstream method/path, normalized result, source URLs and readback in the draft UI.
- **Expected data change:** zero InvenTree writes, zero attachments and zero stock changes. Search candidates are not auto-selected; existing identity fields are never overwritten; each applied field still requires explicit confirmation. Product image/datasheet binaries are not downloaded, proxied or stored.
- **Failure/security:** unauthorized requests, missing configuration, invalid product codes, provider authorization errors, quota limits, cancellation and TLS/DNS policy are covered by Gateway/provider tests. LCSC requests are fixed-host HTTPS, signed, read-only and bounded; local safety quotas are enforced.
- **Actual external verification:** **NOT RUN**. No real LCSC API credentials or account were supplied, and CI does not contact LCSC. Before local verification, the user must obtain an authorized LCSC API key/secret and run the connection test. This is the only remaining supplier-specific external validation; the software path itself is implemented and synthetically verified.

### AI-08 — Failure, authorization, cancellation, timeout and recovery

- **Initial state:** isolated Gateway and synthetic AI provider with controllable error, delay and late-response modes.
- **UI/API actions:** malformed/empty provider payload, provider 403, provider 503, unauthenticated Gateway request, delayed request cancellation, late response after cancellation, timeout, then a fresh successful request.
- **Gateway request:** `POST /api/v1/photo-intake/recognize`; unauthenticated request is sent without Authorization and must return 401 before calling the AI provider.
- **Virtual upstream outcomes:** malformed/empty payload (502), provider forbidden (403), rate limit (503), delayed request timeout (504); cancelled request's late response must not update the current draft.
- **Expected data change:** zero inventory writes for all failure/cancel/unauthorized paths; subsequent retry may create a new draft but still no inventory write until separately approved.
- **Readback/UI:** sanitized error state, cancellation state, no stale result from the late response, and a fresh retry can proceed.

## Actual execution status

The authoritative result is the latest PR head's CI and uploaded browser evidence, not this expected-case document. API 232 and API 570 each run Chromium; Firefox runs independently against both API versions. WebKit/iOS, live LCSC credentials, real photographs and physical-device acceptance remain separate local verification items. No case is PASS merely because it is documented here.
