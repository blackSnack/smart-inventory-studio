# #157 — exact InvenTree dialect follow-up audit

Baseline: main `1cbb1bca5c8361894496a8ecb7fed1afbbb27be0`. Primary target 0.16.7/API 232; regression target 1.7.4/API 570. Existing #158 implementation and [232 actual-instance checklist](../INVENTREE-API232-ACCEPTANCE.md) remain the baseline. This increment corrects concrete contract mismatches; it does not reimplement stock/AI/cabinet workflows being developed by other agents.

## Evidence scope

- Existing user read-only evidence recorded on [#157](https://github.com/blackSnack/smart-inventory-studio/issues/157#issuecomment-7222299706): authenticated identity/roles, Part, Category, legacy parameters, Stock and Location GET returned 200. Only sanitized historical evidence is available here, not the user's actual schema or records. No new real-instance probe or write.
- Official [232 archive](https://github.com/inventree/schema/blob/01ae6b95d4ba6083b79de63e2615dca9cdfa75f7/export/232/api.yaml) (blob e42da2e7e576be99f871374318ba925920884684) and [570 archive](https://github.com/inventree/schema/blob/87540eb25438cdd6d32461c8b3eccdd67dc95dcc/export/570/api.yaml) (blob b2a8b52c849e57e4f59bb7af515bcad92a74fe62). The [machine-extracted comparison](inventree-dual-version-schema.json) records 291/326 paths, the same 36 focused operation declarations, component refs, media types, and query declarations. All 36 are declared on 232; 35 original mapped paths on 570, with the remaining legacy roles path replaced by the declared /api/user/me/roles/. This is a focused YAML indentation extraction, not a general schema validator. The prior [232 field audit](inventree-api232-schema-audit.json) additionally checks field types and documented declaration gaps.
- Exact tagged version sources: [232](https://github.com/inventree/InvenTree/blob/0.16.7/src/backend/InvenTree/InvenTree/api_version.py), [570](https://github.com/inventree/InvenTree/blob/1.7.4/src/backend/InvenTree/InvenTree/api_version.py). The archived schema alone does not establish runtime semantics or permissions.

## Dialect matrix

| Business contract | API 232 | API 570 | Status / remaining acceptance |
|---|---|---|---|
| Actor, role information | GET /api/user/me/, /api/user/roles/ | GET /api/user/me/, /api/user/me/roles/; optional roles=true on me | Official declaration/source checked; existing sanitized 232 GET evidence; actual 570 permissions pending |
| Part list/detail, category list/detail | GET /api/part/, /api/part/{id}/, /api/part/category/, /api/part/category/{id}/ | Same paths | Existing read adapters; actual pagination and per-scope response evidence pending |
| Templates and parameter values | GET /api/part/parameter/template/, /api/part/parameter/; part/template/data | GET /api/parameter/template/, /api/parameter/; model_type/model_id/template/data/note | Evidence collector now selects exact dialect and sample IDs. Legacy note absent; scalar semantics require review |
| Category association | GET/POST /api/part/category/parameters/; parameter_template, parameter_template_detail | Same path; template, template_detail | Existing association adapter; retain reviewed mapping and no overwrite |
| Manufacturer/supplier | GET /api/company/part/manufacturer/, /api/company/part/ | Same paths; detail flags in tagged source | Exact part scope and company identity required; real association creation pending #191/#159 |
| Attachments/source links | GET/POST /api/attachment/; model_type, model_id, link, comment; multipart attachment declared | Same path; extra modern response fields | Source-link adapter exists; binary file/image behavior & permission evidence pending #159, no invented retrieval |
| Part image | PATCH /api/part/{id}/ with multipart image | Same | Declaration only; actual isolated file upload/readback pending |
| Stock list/detail | GET /api/stock/, /api/stock/{id}/; legacy number/double, no in_stock response field; filter evidence required | Same paths; in_stock field and modern decimal representation | Existing lifecycle cross-check, exact decimal normalization; no missing data interpreted as empty |
| Part creation | POST /api/part/; reviewed minimum_stock:0 | Same path, default minimum_stock=0 | Existing version-specific adapter; isolated real creation pending |
| Category/template/value writes | POST category/template/parameter; PATCH parameter detail; old paths and owner fields | Same logical operations, modern paths/owner fields | Existing transports; no unrestricted category reparenting or unrelated changes |
| Receipt | POST /api/stock/ {part,location,quantity}; ordinary create returns object | Same request; ordinary create returns one-element array | Tagged StockList.create checked; schema advertises StockItem in both, so source and runtime must also be considered |
| Location create/rename | POST /api/stock/location/; PATCH /api/stock/location/{id}/; external supported | Same; neither tagged LocationSerializer nor archive declares exclude_from_stock | Fixed invented create/readback field; explicit external=false and contradictory extension rejection retained |
| Full transfer / partial split | POST /api/stock/transfer/ {items:[{pk,quantity}],location}; no merge flag | Same but per-item merge:false explicit | Existing transfer adapter; exact IDs, lineage, allocations and readback remain required |
| Independent stock record merge | POST /api/stock/merge/ {items:[{item}],location,allow_mismatched_suppliers:false,allow_mismatched_status:false} | Same | Tagged serializer retains first item; other tracking history can be deleted. Existing transport isolated-only. Production merge remains blocked, #189 owns business completion |
| Cabinet migration | Transfer/split + create/rename locations + GET/PATCH /api/stock/location/{id}/metadata/ | Transfer/split + create/rename + GET/PATCH /api/metadata/stocklocation/{id}/ | Existing orchestration; layout merge is not record merge; migration integration pending #190 |

Tagged implementation links: [232 stock API](https://github.com/inventree/InvenTree/blob/0.16.7/src/backend/InvenTree/stock/api.py), [570 stock API](https://github.com/inventree/InvenTree/blob/1.7.4/src/backend/InvenTree/stock/api.py), [232 stock serializers](https://github.com/inventree/InvenTree/blob/0.16.7/src/backend/InvenTree/stock/serializers.py), [570 stock serializers](https://github.com/inventree/InvenTree/blob/1.7.4/src/backend/InvenTree/stock/serializers.py), [232 stock model](https://github.com/inventree/InvenTree/blob/0.16.7/src/backend/InvenTree/stock/models.py), [570 stock model](https://github.com/inventree/InvenTree/blob/1.7.4/src/backend/InvenTree/stock/models.py), [232 part serializers](https://github.com/inventree/InvenTree/blob/0.16.7/src/backend/InvenTree/part/serializers.py), [570 part serializers](https://github.com/inventree/InvenTree/blob/1.7.4/src/backend/InvenTree/part/serializers.py), [232 attachments](https://github.com/inventree/InvenTree/blob/0.16.7/src/backend/InvenTree/common/serializers.py), [570 attachments](https://github.com/inventree/InvenTree/blob/1.7.4/src/backend/InvenTree/common/serializers.py), [570 roles](https://github.com/inventree/InvenTree/blob/1.7.4/src/backend/InvenTree/users/api.py).

## Concrete defects corrected

1. `collectInvenTreeEvidence` previously hardcoded 570 even when the server reported the supported 232 pair, used 570 schema/paths, wrong old sample IDs, and performed business probes after a version mismatch. Exact pair and optional expected version now determine the dialect. Contradictory schema info.version blocks business probes. Legacy parameter list filters and detail/OPTIONS IDs use the legacy paths. The old decimal shape and category template references are validated. Unverified results do not authorize any writes.
2. `IsolatedLocationCreateTransport` previously sent exclude_from_stock=false for 570 and required the nonexistent property on acknowledgement/readback. Official tagged serializers omit it on both versions. Remove it from the write payload and declaration checklist; preserve external=false, approved physical layout, ID, parent/tree, stock and correlated readback checks. If an extension returns the field with a value other than false, fail closed. No synthetic default is generated.
3. `tools/check-inventree-contract.mjs` now accepts optional --api-version 232 or 570; without it, only exact known version pairs are detected. This existing tool remains explicit local GET/OPTIONS-only.

## Tests and verification boundary

New `tests/inventree-dialect-evidence.test.mjs`: independent 232 and 570 contract fixtures, exact method/path/query and sample IDs, mismatched software/API pair and schema version, wrong parameter owner, unsupported legacy precision, read-only/non-disclosure. Existing location-create test now expects official body without the invented field and rejects contradictory response extensions. Existing CI continues to execute the root core and Gateway tests; no workflows changed.

After existing documented build (do not install or repair host tooling here):

```sh
node --test tests/inventree-dialect-evidence.test.mjs tests/inventree-contract-evidence.test.mjs tests/isolated-location-create.test.mjs
```

Local, user-executed read-only verification (token provided via existing private environment mechanism; never commit the token, actual schema, host address or records):

```sh
node tools/check-inventree-contract.mjs <explicit-base-url> --api-version 232 --part-id <id> --template-id <id> --parameter-id <id> --category-id <id> --location-id <id>
node tools/check-inventree-contract.mjs <explicit-base-url> --api-version 570 --part-id <id> --template-id <id> --parameter-id <id> --category-id <id> --location-id <id>
```

The report only describes declarations, bounded read samples and OPTIONS hints; missing/empty/unknown evidence is not success. Actual instance write acceptance requires separately authorized disposable instance, exact version/schema, per-operation review and readback, and the #203 handoff. No actual user instance connection here. No catalog freeze, approval, production permission, journal or HTTPS gate changed. Official schema matrix does not prove complete E2E or enable binary upload, merge production or unrestricted mutation.

## Coordination

- #189: stock-record merge and transfer owners; share exact request/acknowledgement distinctions and lifecycle evidence, do not duplicate business adapters.
- #190: notified of exact Location field defect and restricted fix.
- #159: no duplicate recognition, retrieval or upload implementation.
- #200/#201/#202: dual-version E2E, failure/recovery and independent case reporting remain separate acceptance work.
- #203: read-only local evidence collector's exact dialect fix and explicit user-side validation.

CI evidence will be tracked on the PR for the exact head; authored tests are not claimed passed until observed.
