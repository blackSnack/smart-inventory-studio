# Windows 本地自动化验收（Issue #203）

## 适用范围与安全边界

安装包自带 Windows PowerShell 入口、Node 22 执行模块和 JSON 模板，无需安装 Python、npm、PowerShell 7 或额外工具。脚本不安装、不升级、不启动或停止 Gateway，不改防火墙、证书信任库、环境变量、服务配置、API Token、Agent Key；不扫描网卡、网络、注册表、进程或磁盘目录。仅访问操作者指定的安装目录、数据目录、公开 CA 文件、报告文件，以及明确指定的 Gateway HTTPS origin。Gateway 已保存的上游连接由 Gateway 自己使用。

默认库存只读：只发送登录/登出、既有连接测试、GET 查询和合成 AI 照片识别。AI 文本及图片可能消耗已配置模型额度；不发送用户真实照片、库存记录或用户凭据给 AI。真实库存业务不写入。AI Agent 自身独立工具权限不属于脚本可证明的范围；如 Agent 具有外部写工具，先由操作者确认该测试不会触发这些工具，或使用 -SkipAI。

## 1. 前置条件

1. 已安装包含本工具的 Windows x64 Gateway，并已启动、完成首次初始化。打开安装目录中的 README-WINDOWS.md 按现有流程操作，脚本本身不替你安装或修复。
2. 已在 Gateway 设置中保存 InvenTree 和 AI Agent 连接（不要把 Token 或 Key 填入验收命令）。
3. 在受信任的本机渠道确认 Export-CA.ps1 输出的公开 CA 的 **证书 DER SHA-256 指纹**，不是 PEM 文件的 Get-FileHash 值。将 CA 公共证书存放到本机，指纹独立核对。不要提供 root-ca.key。
4. 记下已安装数据目录中的 gateway.endpoint.txt 里的完整 HTTPS 地址。脚本只允许该地址，不扫描局域网。CA 必须与服务端链和主机名匹配。Windows 信任库无须因本脚本而更改。
5. 创建一个自己控制的本地报告目录；报告路径必须是新文件，不会覆盖既有报告。不要在开启 PowerShell 转录（Start-Transcript）的会话中执行可选写入验收，因为审核界面会显示测试实例的身份和路径。

## 2. 默认执行：只读库存 + AI 文本/合成图片

在普通 Windows PowerShell 中执行（路径和指纹替换成自己的实际值）：

```powershell
$install = 'C:\Program Files\SmartInventoryGateway'
$data = 'C:\ProgramData\SmartInventoryGateway\data'
$endpoint = (Get-Content -LiteralPath (Join-Path $data 'gateway.endpoint.txt') -Raw).Trim()
$ca = 'C:\QA\smart-inventory-local-ca.crt'
$pin = 'REPLACE_WITH_VERIFIED_64_HEX_SHA256'
& (Join-Path $install 'Test-GatewayAcceptance.ps1') `
  -InstallDirectory $install -DataDirectory $data -GatewayUrl $endpoint `
  -CaCertificate $ca -CaSha256 $pin -ExpectedApiVersion 232 `
  -ReportPath 'C:\QA\acceptance-001.json' -SyntheticLabelPath 'C:\QA\qa203-label.png'
$LASTEXITCODE
```

管理员密码由安全输入提示读取，不作为命令行参数或明文文件保存。-Password 支持调用者已有的 SecureString（不是字符串明文）；不要在命令历史中构造真实明文密码。-ExpectedApiVersion 可选 232、570；0 表示验证实际返回的支持版本。-Search 可限制查询，-ReadPartId 和 -ReadLocationId 可明确指定只读样本；不指定时取当前查询首个 Part 和第一个合法叶库位，报告不记录真实名称、ID、库存数量或查询值。没有可读样本记 BLOCKED，不能视为完整读验收。

-SyntheticLabelPath 是可选的新文件，用于导出实际发送的合成图片，便于手机/PWA 手工验收。测试图片仅有 MPN: QA203、QTY: 3 PCS，不使用真实标签。若已有文件请选择新文件名。-SkipAI 允许只测库存，AI Case 标记 BLOCKED，不计为通过。默认会测试真实保存的 AI Agent，不会验证商品搜索、资料爬取或实际视觉准确率泛化。

## 3. 可选写入：仅独立可丢弃 InvenTree 回环实例

先使用现有设置手动切换到**单独的可丢弃实例**。地址必须为 Gateway 所在机器的明确 127.0.0.1 或 ::1 加端口，且必须与当前保存的连接完全一致；禁止把真实服务经本地反向代理伪装成回环测试实例。LAN 或生产写入不支持；即使用户提供真实授权，脚本也不调用 production 路径。

在独立测试实例准备普通非序列化测试 Part 和真实叶库位，确保 Token 有完全可见性及本次写入权限。确认没有其它客户端修改该实例。再追加以下参数执行，使用新的报告路径：

```powershell
& (Join-Path $install 'Test-GatewayAcceptance.ps1') `
  -InstallDirectory $install -DataDirectory $data -GatewayUrl $endpoint `
  -CaCertificate $ca -CaSha256 $pin -ExpectedApiVersion 232 `
  -ReportPath 'C:\QA\acceptance-disposable-001.json' `
  -EnableDisposableWrite -DisposableInventoryUrl 'http://127.0.0.1:8000/' `
  -WritePartId '42' -WriteLocationId '2' -Quantity 3
```

上面的地址和 ID 仅为示例。HTTP 上游仍须在 Gateway 设置中已有独立授权；脚本不会修改。写入流程先读基线、生成持久化审核记录，展示实际目标/Part/库位路径/数量，再要求输入精确的 WRITE <operation ID>。该确认涵盖实例可丢弃性、完整可见性、独占访问、实物身份与空间、来源映射和写入授权。按 Enter 或输入其它值，停止未发送操作，不执行写入。未传 -EnableDisposableWrite 时连 prepare 都不发送。

批准后只执行一次已有元件入库；使用既有 Gateway 原生审核和 journal API，校验精确审核 hash 与实例绑定，核验 verified 状态并独立读回总量、新 StockItem ID、其他库位分布不变。不会创建/删除真实数据，不自动清理、不假装回滚。测试实例的清理、恢复快照、切回原连接由操作者负责。

如结果 unknown/sent/blocked 或脚本中断：**不得直接重跑写入命令**（新运行产生新 operation ID）。先从本地报告或 Gateway 的待恢复操作查 operation ID，在原实例中通过既有「仅重新读回」或服务端审计解决。未经可信 ACK 和准确读回，不认定成功。若是明确 cancelled/prepared 未发送，按现有 UI 停止未发送项。此脚本不提供盲重放。

## 4. Case 清单

| Case | 前置与步骤 | PASS 依据 / 故障排查 |
|---|---|---|
| REAL-01-install | 选择已安装目录，读取固定 manifest、package.json、运行时、PWA 文件 | win-x64、Node 22.13+、本地包版本；缺文件/版本不符检查发布包 |
| REAL-01-endpoint | 明确输入 origin，比较 gateway.endpoint.txt | 一致；不一致核对所选数据目录和地址 |
| REAL-01-ca | 读取公开 CA，校验 DER SHA-256、自签根及有效期 | 指纹一致；不一致重新核对可信导出，禁止绕过 |
| REAL-01-tls-health | GET /api/v1/health（TLS 链及主机名验证） | service/status/API v1；TLS/网络失败检查 CA、SAN、监听地址和端口 |
| REAL-01-pwa | GET /、manifest.webmanifest、sw.js | PWA shell/同源 CSP/manifest/service worker；非 Gateway 构建不通过 |
| REAL-02-auth | GET setup/status；匿名 parts 401；POST auth/login | 安全会话 cookie，已初始化；错误密码仅尝试一次，检查节流 |
| REAL-02-config | GET admin/connections | 已配置 Token、无秘密返回；缺配置 BLOCKED |
| REAL-02-version | POST admin/connections/inventree/test；GET capabilities | 已认证诊断真实 API 232/0.16.7 或 570/1.7.4、Schema/库位读访问；旧包缺诊断 BLOCKED |
| REAL-02-search | GET parts?limit=1&q=... | 分页及 DTO 合法；空结果只证明查询成功 |
| REAL-02-detail | GET parts/:id 和 stock?partId=... | 真实详情、库存分布、ID 合法且不重复；无样本 BLOCKED |
| REAL-02-categories | GET categories、parameters | 分类及模板读取成功 |
| REAL-02-locations | GET locations；GET stock?locationId=... | 明确叶格及数量状态，失败不能当空库存 |
| REAL-03-config | 已认证保存 AI 配置 | 模型标识 SHA-256（不导出内部 Agent ID），API Key 已配置 |
| REAL-03-text | POST admin/connections/ai/test | 真正 completion 返回有效非空文本；不等于图片能力 |
| REAL-03-photo-dto | multipart POST photo-intake/recognize | 实际 PNG、规范化 evidence/draft、requiresReview=true、writeEnabled=false |
| REAL-03-photo-quality | 校验识别结果 | 包装标签 QA203、数量 3；模型识别错误 FAIL，不把结构通过算识别准确 |
| REAL-02-disposable-write | 显式回环、Part/库位/数量、审核确认后 native prepare/execute/status/stock | 一次写入、verified、独立读回、其他分布不变；未授权 BLOCKED |
| REAL-02-logout | POST auth/logout，保护查询 401 | 会话撤销 |
| REAL-01-restart-upgrade | 操作者备份后执行现有重启/升级流程，分别运行脚本 | 比较版本、CA、配置和 journal 保留；默认 NOT RUN |
| REAL-01-lan-phone | 手机同一 LAN，人工导入并完全信任 CA，打开实际 HTTPS PWA | 无证书错误、安装、键盘/相册/旋转/访问；默认 NOT RUN |
| REAL-03-ui-draft | 在手机或 Windows PWA 上传导出的同一合成标签 | 草稿、型号和数量正确显示，未授权零写入；默认 NOT RUN |

注意：已安装 Gateway 软件版本来自本地 package.json，服务端 health 只声明 API v1，不冒充远程进程的精确软件 build ID；实际更新需人工对照安装包及重启证据。读取权限仅证明已测试的读范围，不证明 Token 对所有对象拥有可见性或写权限。

## 5. 报告与故障定位

报告按 Case 输出 PASS / FAIL / BLOCKED / NOT RUN、期望、请求方法、脱敏路径（无 query 值、真实 Part/库位 ID）、HTTP 状态、稳定错误码、correlation ID、时间和有限证据。默认不保存上游地址、真实库存内容、原始 AI 响应、图片字节、密码、Token、Key、session cookie、CSRF 或系统设备唯一 ID；不上传 GitHub。报告可在分享前由用户再审查。可选写入仅记录脚本生成的 operation ID、提交数量与 journal 状态，方便恢复。模型仅保留摘要，不冒充模型名。报告模板的默认状态全为 NOT RUN，人工项需另外填写实际步骤和证据；不得把 CI 结果抄为真实环境通过。

退出码：0 = 所有必测自动项通过（人工项仍 NOT RUN，默认可选写入 BLOCKED）；1 = 自动项出现 FAIL；2 = 必测前置阻塞/未完成或显式写入未获批准。文件已存在、无写权限、参数绑定错误时无法创建新报告，PowerShell 会直接报错；请选择新路径。工具意外中断时视为未完成，检查 Gateway journal 后再操作。

典型错误：
- CA_FINGERPRINT_MISMATCH / GATEWAY_TLS：核对公开 CA、指纹、过期、SAN；不要关闭证书校验。
- GATEWAY_NETWORK / GATEWAY_TIMEOUT：检查明确配置的监听 IP、端口、服务是否启动；不扫描网络。
- AUTH_REQUIRED / INVALID_CREDENTIALS / HTTP_429：检查管理员密码与节流；不要重复试密码。
- INVENTORY_NOT_CONFIGURED / AI_NOT_CONFIGURED：使用既有 Configure-Gateway.ps1 或设置 UI，由用户配置。
- UPSTREAM_PERMISSION_DENIED / UPSTREAM_UNSUPPORTED / UPSTREAM_INVALID_RESPONSE / UPSTREAM_TIMEOUT：核对 Token 读权限、对应版本 Schema、上游连通性与返回格式。
- EXACT_VERSION_DIAGNOSTIC_UNAVAILABLE：当前运行服务没有本次新增的已认证版本诊断字段，不能判定具体版本；用包含该功能的发布包重新验收。
- AI_TEST_FAILED / AI_TEST_INVALID_RESPONSE / AI_TIMEOUT / AI_INVALID_RESPONSE / SYNTHETIC_LABEL_MISMATCH：分别检查模型、额度、JSON/图片支持及识别结果，不自动降低要求。
- DISPOSABLE_TARGET_MISMATCH / REVIEW_BINDING_MISMATCH：检查确切隔离目标，禁止切换后复用审批。
- WRITE_RESULT_UNCERTAIN / WRITE_NOT_VERIFIED / RECEIPT_READBACK_MISMATCH：停止写入，保留原 journal，人工审计/仅读回恢复。

CI 仅在 Windows runner 的临时安装目录及合成 232/570 服务运行，不能替代用户的实际 Windows、LAN、真实 InvenTree、AI 或手机验收。
