# AI 智能入库 V2.0 (#159)
用户已批准包装优先、证据融合、库存匹配、字段确认、预填建档、数量及库位审核的完整方案。本分支第一版以现有 provider/执行器为边界，不改变真实库存写入授权。

- 标签提取和资料检索分离；标签文字原样提取，字段必须出现在文字中；不信任模型强制分类，明确分类线索才预填。未知、裸件、多个包装不生成精确身份。原始编码本地解码，未知码不自动请求网址。
- 通过完整制造商/供应商索引匹配，失败不判新。只读仅允许核对/导出；已授权执行复用现有原生审核和恢复。
- 字段级确认绑定当前值，身份变更重置依赖审核，全部确认不替代最终入库批准。包装 QTY 仅为待确认数量。
- 第一版限制：BarcodeDetector 优先并采用锁定版本 ZXing 本地回退；标签局部可读时按模型建议的有效边界从原图裁切复核，冲突置空；仍需实际 iOS/Android 验证。LCSC 官方 API 已实现只读搜索与商品详情接入，但必须由管理员在 Gateway 中配置授权 Key/Secret；CI 仅使用合成上游，不代表真实商户授权或在线连通。仅返回官方商品页、图片和 Datasheet 链接，不下载、代理或保存二进制资产，不支持下单或供应商库存写入。自动缺失分类/模板写入不得绕过现有执行能力。真实包装及实际 Gateway 验收需要独立完成。

- LCSC 官方搜索入口：https://www.lcsc.com/search?q=C3019961&type=1；官方授权 API 文档：https://www.lcsc.com/docs/openapi/index.html。Gateway 固定使用 `https://ips.lcsc.com/rest/wmsc2agent/search/product` 和 `https://ips.lcsc.com/rest/wmsc2agent/product/info/{product_number}`，按官方 `key/nonce/secret/timestamp` SHA-1 签名；Key 与 Secret 均由 Gateway 加密保存。只开放有界只读搜索和详情查询，固定 HTTPS 主机、校验 DNS/TLS、拒绝重定向，不提供任意 URL 代理。搜索候选必须由用户选择，应用时仅填充空白草稿字段，不覆盖现有身份；图片与 Datasheet 仅作为外部链接，不抓取/缓存二进制。Gateway 本地安全配额上限为 180 次/分钟、900 次/日（应用侧保护阈值，不代表 LCSC 官方配额）。真实 API 凭据及在线连接留给用户本地验证；CI 使用注入的合成 LCSC 上游。ZXing 0.21.3 及其依赖锁定；由既有 CI npm ci 核实包完整性，不修改宿主开发环境。

- Packaging examples reviewed: structured LCSC QR envelope (`pc`, `pm`, `qty`) and simple model/package + quantity suffix (`PCS`), including rotated foreground labels. Synthetic regression cases only; original photos, actual customer order numbers and full decoded payloads are not committed. Unmapped category retains literal package; no forced substitution into unrelated categories. Catalog extension remains governed separately.

## Dual-version Gateway browser verification

The synthetic browser smoke now accepts `STUDIO_INVENTREE_API_VERSION=232` or `570`. The API 232 fixture reports the exact InvenTree 0.16.7/API 232 version and uses the legacy parameter template/value paths (`/api/part/parameter/template/`, `/api/part/parameter/`), `parameter_template` category relation, `part` parameter owner, and `/api/stock/location/{id}/metadata/` route. API 570 remains the default and retains its separate modern paths and relation fields. The same packaged-mode PWA and real Gateway HTTPS server are exercised; only the upstream service and AI provider are synthetic loopback fixtures.

Run API 232 from a prepared build with `STUDIO_PAGES_DIST` set to the built Pages PWA:

```sh
STUDIO_INVENTREE_API_VERSION=232 STUDIO_PAGES_DIST=/path/to/pages-dist python tests/gateway-browser-smoke.py
```

The API 232 and API 570 browser workflows run the complete browser smoke plus AI-02/03/04/05/06/07/08 slices. AI-07 exercises the Gateway settings UI, real LCSC signer/normalizer and search/detail routes through a synthetic transport, asserts signatures and secret redaction, then verifies that source links appear in the draft while identity values remain unchanged and no InvenTree write occurs. These AI slices assert actual UI interactions and state/readback in the browser test process; they are not yet independent full acceptance-runner registrations. Cancellation waits for the synthetic upstream's deliberately late response and verifies that no stale draft or match appears and no inventory mutation occurs. This is software-only evidence: it does not validate a real InvenTree service, a real AI provider, a live LCSC account, actual packaging photos, or mobile device behavior. API 232 and API 570 evidence must remain separate; neither implies the other passed.

The synthetic label fixture contains both a QR code and Code 128 value. The browser Case now asserts that both are decoded locally, that the conflicting printed SKU is surfaced for human review, and that the raw codes remain visible without automatically treating the conflict as a confirmed identity. API 232 CI also stores masked screenshots at 320px, 375px, 390px, 430px, 768px, 1024px, 1280px, 1440px and 1920px and asserts no horizontal overflow. These are responsive geometry/screenshot artifacts, not human visual sign-off or real-device evidence.

The local QR/Code 128 browser assertion checks both decoded values and confirms that a raw barcode value is not silently promoted to the reviewed SKU. A mismatched raw code is shown for inspection; the human review remains authoritative.

AI-02/AI-04 confirmation regression: the browser test confirms the draft, edits and restores MPN, verifies the prior field confirmation and overall approval are revoked, then explicitly re-confirms before matching. No inventory write is allowed during this review-only sequence.
