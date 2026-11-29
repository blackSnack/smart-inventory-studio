# Issue #200 — dual-version coverage ledger (initial audit)

Baseline main: `1cbb1bca5c8361894496a8ecb7fed1afbbb27be0`. Source: `docs/GATEWAY-E2E-PLAN.md`. This is a static audit, not a test result. All 42 automatic cases are retained; REAL-01/02/03 remain external/manual. B/P/N are source-plan coverage labels, not observed PASS/FAIL. No current-head complete dual-version browser execution has been observed; prior-head scoped CI results are recorded below. No production services, credentials or data are used.

## Evidence conventions

- PASS requires observed UI → actual HTTPS Gateway → upstream → exact request/state → journal/readback → UI (or documented zero writes for rejection/local-only). HTTP-only pass is scoped to the HTTP layer and never promotes the full case.
- FAIL = observed test assertion failure; BLOCKED = required capability/prerequisite absent (baseline assessment, must recheck after feature merge); NOT RUN = no observed current-head full case. No synthetic expected result is actual evidence.
- `gateway/tests/issue200-contract.test.mjs` emits `ISSUE200_HTTP` with actual method/path/status, upstream query/body, initial/final state. The AI record excludes raw image and prompt. No credential/session headers are recorded. Compound HTTP case labels are not full case IDs or acceptance results.
- Existing `tests/gateway-browser-smoke.py` and `tests/gateway_case_evidence.py` remain untouched (570, 13 baseline scenarios); #201 owns fault/recovery integration; #202 owns shared runner/report and smoke work. Feature issue owners retain implementation. Do not close #200 until both version columns have real evidence for every case.

## Full E2E ledger

| Case | Requirement / expected outcome (plan) | Feature issue | Prior coverage | HTTP increment (both versions, not run at audit) | 232 full | 570 full |
|---|---|---|---|---|---|---|
| GW-01 | 公共页导航 Gateway、首次配置、设置 Inventory/AI、登录；真实同源 API，两个上游连接正常，库存零写入 | #186 | B | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| GW-02 | 错误密码/过期会话/CSRF/只读账户/跨域访问；401/403，无上游写入，无凭据泄露 | #192 | P | auth/CSRF (all registered business route families); expiry/role pending | NOT RUN | NOT RUN |
| GW-03 | 保存、替换、删除连接，重启后恢复；错误 token/TLS/超时显示原因而非成功 | #186 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| READ-01 | 搜索 R-01，详情、库位库存，未授权禁用动作，GET 返回库存 10，零写入 | #192 | B | search, detail, quantity and zero writes | NOT RUN | NOT RUN |
| READ-02 | 参数模板、数值/字符串筛选、分页、空/未知、查询失败与 403/429；筛选结果和上游查询对应 | #192 | P | query boundaries, parameter schema, 403/429; full filter UI pending | NOT RUN | NOT RUN |
| READ-03 | 柜体矩阵读取、叶格详情、局部读取失败；未知不判空闲，实际 stock/metadata API | #190 | P | leaf, metadata, denied leaf; matrix UI pending | NOT RUN | NOT RUN |
| STOCK-01 | 手动追加 3 件、审核前刷新恢复队列、批准后 stock POST 一次；确切 Part/库位/数量 | #189 | B | queue, prepare, approval, POST and readback | NOT RUN | NOT RUN |
| STOCK-06 | 多库位入库 3+7=10，数量不符/缺失库位拒绝，逐项审批，无多余 StockItem | #191 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| STOCK-02 | 10 件整条移库；保留原 ID、目标数量 10、非隐式合并 | #189 | B | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| STOCK-03 | 3 件拆出 1 件；原 ID 剩 2，新子记录 1、谱系正确 | #189 | B | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| STOCK-04 | 跨库位 4+6=10 独立合并；指定保留 ID，被合并 ID 消失，历史确认；仅隔离 | #189 | B | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| STOCK-05 | 5、7 件选中批量移库；每项审批、两条保留 ID、目标合计 12 | #189 | B | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| STOCK-07 | 超量/负数/零/同库位/重复 ID/混合不兼容批次或分配、谱系、附件；拒绝且零写入 | #189 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| STOCK-08 | 基线改变、第一次写入失败、批量中途失败；停止后续队列、未发送项可取消 | #189 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| STOCK-09 | 正式库存合并权限、真实契约证据缺失则阻塞；仅合成授权 profile 测试正式分支，不写真实服务 | #189 #157 | N | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| DEF-01 | 创建分类，精确 parent、名称及新 ID | #191 | B | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| DEF-02 | 创建参数模板，名称、单位、类型一致 | #191 | B | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| DEF-03 | 批量建立两个独立 IPN，不创建库存；逐项审核 | #191 | B | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| DEF-04 | 关联分类与参数模板，映射确认，已有关联不覆盖 | #191 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| DEF-05 | 单条新元件、重复 IPN、身份冲突、创建后追加库存；失败不生成重复身份 | #191 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| DEF-06 | 批量导入预览、无效行、重复行、部分接受、重新打开及逐项确认 | #191 | N | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| DEF-07 | 分类整理/迁移、制造商与供应商关系新增、重复/冲突；不覆盖未知信息 | #191 | N | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| CAB-01 | 1:2 上下分隔、撤销/重做、格子合并预览、真实绑定 metadata 保存 | #190 | B | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| CAB-02 | 新建根柜体、叶库位、metadata 绑定；读回真实 ID、初始空库存 | #190 | B | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| CAB-03 | 普通库位新建/重命名、同名冲突；旧 ID/库存保留 | #190 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| CAB-04 | 柜体扩容 2x2→3x3，新增 5 抽屉，旧坐标、ID、库存保留 | #190 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| CAB-05 | 递归 5/7 格、整数比例、非法非矩形合并、未保存取消；草稿不触发写入 | #190 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| CAB-06 | 有库存柜体拆分/合并，分配目标、逐项迁移、归档旧叶、最终 metadata；库存守恒、无影响 ID 不变 | #190 | N | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| CAB-07 | 分配不足/超量/目标未知、写入失败/恢复、重开草稿与最终矩阵读回 | #190 | N | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| AI-01 | 上传合成包装标签；真实 recognize API、AI 图像消息、仅草稿，库存零写入 | #159 | B | multipart, image message and draft-only | NOT RUN | NOT RUN |
| AI-02 | 字段确认、修改取消确认、条码辅助、匹配已有元件→确认数量→入库读回 | #159 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| AI-03 | 新件/未知/多个候选/身份检索失败；未知不判新，分类映射确认后建档和入库 | #159 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| AI-04 | 裸件与多包装独立选择、数量冲突、补拍/取消、两件分别完成 | #159 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| AI-05 | AI 文本 enrichment、真实商品检索、来源证据与冲突、AI 不能直接写 | #159 | P | text draft; retrieval not supported | NOT RUN | NOT RUN |
| AI-06 | 选定资料链接、参数模板和来源位置，逐字段审核、写入读回 | #191 #159 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| AI-07 | 图片/Datasheet 检索、人工审核来源及许可、关联写入、读回，恶意 URL/无效文件拒绝 | #159 | N | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| AI-08 | AI 超时/错误 JSON/401/429/取消，错误不冒充空结果、不触发库存写入 | #159 | P | 401/429/malformed; timeout/cancel pending | NOT RUN | NOT RUN |
| ERR-01 | 审核前取消、权限拒绝、重复点击、同一 ID 重复请求、两客户端并发；零或恰好一次写入 | #192 | P | approval rejection, exact once and replay; concurrency pending | NOT RUN | NOT RUN |
| ERR-02 | 上游写入后 ACK 丢失、Gateway 进程重启、SQLite 恢复、仅读回不重发；未知与冲突明确 | #192 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| ERR-03 | 队列暂停/恢复/取消未发送项、前一项失败后后续不得执行；已写入项不回滚 | #192 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| UPG-01 | 合成包安装、升级、重启，配置/CA 指纹/journal 保持；浏览器更新路径和原状态 | #186 #192 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |
| VIS-01 | 全业务状态在 DESIGN.md 所有宽度截图、触控/焦点/溢出检查；逐图审阅 | #192 | P | Pending; see baseline tests/feature PR | NOT RUN | NOT RUN |

## Full case totals per version at audit

| API | PASS | FAIL | BLOCKED | NOT RUN | Total |
|---|---:|---:|---:|---:|---:|
| 232 | 0 | 0 | 0 | 42 | 42 |
| 570 | 0 | 0 | 0 | 42 | 42 |

The six N rows are known full-E2E coverage gaps, not automatically runtime BLOCKED: a missing full test does not prove a missing business capability. Keep them NOT RUN until the common runner observes a concrete blocker or runs the complete case. All rows require current-head PR/CI evidence. No full-case assertion failure has yet been observed in this audit.

## Reproduction / evidence

After the repository's existing documented core build (Node 22.13+, OpenSSL 3, no host changes), run from root:

```sh
node --test --test-timeout=60000 gateway/tests/issue200-contract.test.mjs
```

Existing Gateway CI includes `gateway/tests/*.test.mjs` on Windows and Linux; no workflow change required. Capture TAP output and diagnostics for the exact commit/run. For each direct HTTP test, the source contains synthetic inputs, expected Gateway response fields, exact upstream method/path/query/payload and state assertions. `ISSUE200_HTTP` records actual results including failures; setup failures are reported by TAP, not mislabelled as case passes. No browser test is performed by this command.

Remaining integration: independent browser operations and per-case evidence for both APIs; additional writes (definition, transfers, cabinet, association), timeout/cancellation/restart/concurrency; feature PR links and actual CI evidence. Native platform installation/visual acceptance remain separate.

## Existing test inventory (candidate traceability, not full case acceptance)

These paths exist at the audited main baseline. They are candidate core/HTTP/browser coverage for follow-up review, not a claim that every condition in the plan is already asserted. Feature and fault owners should link their exact implementation PR and Case evidence here before final acceptance.

| Case | Existing test paths |
|---|---|
| GW-01 | `tests/gateway-browser-smoke.py`; `gateway/tests/server-auth.test.mjs` |
| GW-02 | `gateway/tests/server-auth.test.mjs`; `gateway/tests/store.test.mjs` |
| GW-03 | `gateway/tests/server-auth.test.mjs`; `gateway/tests/upstream-client.test.mjs`; `gateway/tests/windows-package-smoke.ps1` |
| READ-01 | `tests/gateway-browser-smoke.py`; `gateway/tests/inventory-read-routes.test.mjs` |
| READ-02 | `tests/parameter-search.test.mjs`; `tests/provider-parameter-search.test.mjs`; `gateway/tests/inventory-read-routes.test.mjs` |
| READ-03 | `tests/inventree-location-stock.test.mjs`; `tests/inventree-metadata-read.test.mjs` |
| STOCK-01 | `tests/gateway-browser-smoke.py`; `tests/isolated-stock-receipt.test.mjs`; `gateway/tests/server-auth.test.mjs` |
| STOCK-02 | `tests/gateway-browser-smoke.py`; `tests/isolated-stock-transfer.test.mjs` |
| STOCK-03 | `tests/gateway-browser-smoke.py`; `tests/isolated-stock-transfer.test.mjs` |
| STOCK-04 | `tests/gateway-browser-smoke.py`; `tests/native-operations-acceptance.test.mjs` |
| STOCK-05 | `tests/gateway-browser-smoke.py`; `tests/browser-native-workflow.test.mjs` |
| STOCK-06 | `tests/native-receipt-acceptance.test.mjs`; `tests/receipt-search.test.mjs` |
| STOCK-07 | `tests/warehouse-transfer.test.mjs`; `tests/isolated-stock-transfer.test.mjs` |
| STOCK-08 | `tests/journal.test.mjs`; `gateway/tests/sqlite-native-work-store.test.mjs` |
| STOCK-09 | `tests/native-production-authorization.test.mjs` |
| DEF-01 | `tests/gateway-browser-smoke.py`; `tests/isolated-part-create.test.mjs` |
| DEF-02 | `tests/gateway-browser-smoke.py`; `tests/isolated-template-sync.test.mjs` |
| DEF-03 | `tests/gateway-browser-smoke.py`; `tests/batch-creation.test.mjs` |
| DEF-04 | `tests/category-template-association.test.mjs`; `tests/isolated-category-association.test.mjs` |
| DEF-05 | `tests/native-part-create-acceptance.test.mjs`; `tests/identity-resolution.test.mjs` |
| DEF-06 | `tests/batch-catalog.test.mjs`; `tests/batch-creation.test.mjs` |
| DEF-07 | `tests/inventree-association-read.test.mjs`; `tests/identity-resolution.test.mjs` |
| CAB-01 | `tests/gateway-browser-smoke.py`; `tests/cabinet.test.mjs`; `tests/cabinet-metadata.test.mjs` |
| CAB-02 | `tests/gateway-browser-smoke.py`; `tests/isolated-location-create.test.mjs` |
| CAB-03 | `tests/isolated-location-create.test.mjs`; `tests/isolated-location-transport.test.mjs` |
| CAB-04 | `tests/cabinet.test.mjs`; `tests/ux-layout.test.mjs` |
| CAB-05 | `tests/cabinet.test.mjs`; `tests/ux-layout.test.mjs` |
| CAB-06 | `tests/legacy-location-migration.test.mjs`; `tests/warehouse-transfer.test.mjs` |
| CAB-07 | `tests/journal.test.mjs`; `tests/legacy-location-migration.test.mjs` |
| AI-01 | `tests/gateway-browser-smoke.py`; `gateway/tests/ai-draft-routes.test.mjs` |
| AI-02 | `tests/photo-intake.test.mjs`; `tests/receipt-search.test.mjs` |
| AI-03 | `tests/identity-resolution.test.mjs`; `tests/photo-create-inheritance.test.mjs`; `gateway/tests/ai-draft-routes.test.mjs` |
| AI-04 | `tests/photo-intake-multiple.test.mjs`; `tests/react-smoke.py` |
| AI-05 | `tests/ai-enrichment-provider.test.mjs`; `tests/provider-enrichment-flow.test.mjs` |
| AI-06 | `tests/isolated-parameter-write.test.mjs`; `tests/isolated-source-link.test.mjs` |
| AI-07 | `tests/ai-photo-acceptance.test.mjs`; `tests/part-enrichment.test.mjs` |
| AI-08 | `tests/ai-http.test.mjs`; `gateway/tests/ai-draft-routes.test.mjs` |
| ERR-01 | `gateway/tests/server-auth.test.mjs`; `gateway/tests/journal.test.mjs` |
| ERR-02 | `gateway/tests/server-auth.test.mjs`; `gateway/tests/journal.test.mjs` |
| ERR-03 | `gateway/tests/sqlite-native-work-store.test.mjs`; `tests/journal-browser.py` |
| UPG-01 | `gateway/tests/windows-package-smoke.ps1`; `tests/update-smoke.py` |
| VIS-01 | `tests/design-evidence.py`; `tests/mobile-layout.py` |

## Observed CI evidence (2026-11-29)

The following results are for **measured heads only**, not a claim about later commits.

- Head `2210f9f266eb10aba6fd54ac4a2076a715279ad1`: [Gateway CI](https://github.com/blackSnack/smart-inventory-studio/actions/runs/46237082658), [CI](https://github.com/blackSnack/smart-inventory-studio/actions/runs/46237082665) and [React preview](https://github.com/blackSnack/smart-inventory-studio/actions/runs/46237082698) completed successfully. [React job log](https://github.com/blackSnack/smart-inventory-studio/actions/runs/46237082698/job/141265386055) emits `CASE PASS` for the 13 API 570 baseline cases and `CASE SUMMARY suitePassed:true`. Those are normal-path baseline assertions, not full acceptance of all variants.
- Head `391e755d38e700572521e2c3352f8f05b5ad020b`: [Gateway CI](https://github.com/blackSnack/smart-inventory-studio/actions/runs/46237341707) succeeded on [Linux](https://github.com/blackSnack/smart-inventory-studio/actions/runs/46237341707/job/141266181884) and [Windows](https://github.com/blackSnack/smart-inventory-studio/actions/runs/46237341707/job/141266182130). Both logs were inspected: 74 tests, 74 pass, 0 fail; the five `ISSUE200_HTTP` groups per API all PASS. The Windows job includes existing package smoke. [Core CI](https://github.com/blackSnack/smart-inventory-studio/actions/runs/46237341796) succeeded. The direct HTTP evidence includes actual requests, upstream queries and status; fixture stock 9 retained, new ID 10, exact POST {part:42,location:2,quantity:3}, total 13 and replay 409.

| Scope at measured head | API 232 | API 570 |
|---|---|---|
| New direct HTTPS groups on Linux | 5 PASS / 0 FAIL | 5 PASS / 0 FAIL |
| New direct HTTPS groups on Windows | 5 PASS / 0 FAIL | 5 PASS / 0 FAIL |
| Existing browser normal-path baseline on head 2210f9f | NOT RUN | 13 scoped PASS |
| New standalone browser increments (3 per API) | NOT RUN | NOT RUN |
| Full acceptance | 0 PASS / 0 BLOCKED / 42 NOT RUN | 0 PASS / 0 BLOCKED / 42 NOT RUN |

### Independent browser increments

`tests/issue200-browser-contract.py` + `tests/issue200-browser-host.mjs` use a separate Gateway/SQLite/loopback inventory/AI per API and per scenario. The existing managed PWA build and CA verification are required. No public or production service is contacted. The browser only pins the generated ephemeral leaf public key; the HTTPS health request validates the generated CA. No route.fulfill. Run after the existing core and managed PWA builds, with the already-provisioned Playwright Chromium:

```sh
python tests/issue200-browser-contract.py --api 232
python tests/issue200-browser-contract.py --api 570
# or a targeted increment
python tests/issue200-browser-contract.py --api 232 --case STOCK-01
```

READ-01, AI-01 and STOCK-01 are currently authored targeted increments, not observed results. For stock, the test asserts the prepare request payload, approval, one upstream mutation, journal verification, readback and subsequent UI search quantity. The script emits `ISSUE200_BROWSER` per attempted case, exits nonzero on any failure, and does not stop other selected cases after a failure. #202 is responsible for adding this independent entry into the shared CI runner and artifact capture; #201 covers failure/recovery. Collaboration comments were posted on both issues. Existing workflows intentionally unchanged.
