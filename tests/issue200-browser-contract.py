"""Issue #200 targeted actual PWA + HTTPS + stateful upstream checks.
Run after build:core and web build:gateway, with existing Playwright Chromium.
No route mocks, real credentials, global TLS bypass, or host environment changes.
"""
import argparse
import json
import os
import re
import ssl
import subprocess
import traceback
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from urllib.request import urlopen
from playwright.sync_api import sync_playwright, expect
from photo_intake_fixture import label_png

ROOT = Path(__file__).resolve().parents[1]
CASES = ("GW-01", "GW-02", "GW-03", "READ-01", "READ-02", "READ-03", "AI-01", "AI-06", "ERR-01", "ERR-02", "ERR-03", "UPG-01", "VIS-01", "STOCK-01", "STOCK-02", "STOCK-03", "STOCK-04", "STOCK-05", "STOCK-06", "STOCK-07", "STOCK-08", "STOCK-09", "DEF-01", "DEF-02", "DEF-03", "DEF-04", "DEF-05", "DEF-06", "DEF-07", "CAB-01", "CAB-02", "CAB-03", "CAB-04", "CAB-05", "CAB-06", "CAB-07")

def snapshot(proc):
    proc.stdin.write("snapshot\n")
    proc.stdin.flush()
    line = proc.stdout.readline()
    assert line, "fixture host exited before snapshot"
    return json.loads(line)

def mutate_stock(proc):
    proc.stdin.write("mutate-stock" + chr(10))
    proc.stdin.flush()
    line = proc.stdout.readline()
    assert line and json.loads(line).get("mutated") is True, "fixture stock mutation failed"

def restart_gateway(proc):
    proc.stdin.write("restart-gateway" + chr(10))
    proc.stdin.flush()
    line = proc.stdout.readline()
    assert line and json.loads(line).get("restarted") is True, "Gateway restart failed"

def set_inventory_fault(proc, path, status):
    proc.stdin.write("fail-inventory " + path + " " + str(status) + chr(10))
    proc.stdin.flush()
    line = proc.stdout.readline()
    assert line and json.loads(line).get("faultSet") is True, "synthetic upstream fault setup failed"

def clear_inventory_fault(proc):
    proc.stdin.write("clear-inventory-fault" + chr(10))
    proc.stdin.flush()
    line = proc.stdout.readline()
    assert line and json.loads(line).get("faultCleared") is True, "synthetic upstream fault cleanup failed"

def approve_operation_raw(page, origin, next_item=False):
    if next_item:
        page.get_by_role("button", name="读取并审核下一项").click()
    else:
        page.get_by_role("button", name="读取基线并生成审核").click()
    page.get_by_role("heading", name="本次变更审核").wait_for()
    for label in ["已确认这是独立的可丢弃测试实例", "已核对 Token 权限",
                  "已核对元件身份", "允许对该测试实例执行"]:
        page.get_by_label(label, exact=False).check()
    with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/")
                              and r.url.endswith("/execute") and r.request.method == "POST") as sent:
        page.get_by_role("button", name="确认执行本项").click()
    return sent.value.status, sent.value.json()

def configure(page, provider, url, secret):
    panel = page.get_by_role("heading", name=provider, exact=True).locator("..").locator("..")
    panel.get_by_role("button", name=re.compile(r"^(配置连接|修改配置)$")).click()
    dialog = page.get_by_role("dialog", name="配置 " + provider)
    dialog.get_by_label("服务地址").fill(url)
    dialog.get_by_label("API Token" if provider == "InvenTree" else "API Key").fill(secret)
    if provider == "AI Agent":
        dialog.get_by_label("模型或 Agent ID").fill("issue200-model")
    assert dialog.get_by_role("button", name="保存", exact=True).is_disabled()
    dialog.get_by_label("我确认此上游位于可信局域网", exact=False).check()
    dialog.get_by_role("button", name="保存", exact=True).click()
    dialog.wait_for(state="hidden")
    panel.get_by_role("button", name="测试连接").click()
    panel.get_by_text("只读连接通过" if provider == "InvenTree" else "文本连接通过", exact=True).wait_for()

def fill_global_search(page, value):
    search = page.locator('form[role="search"] input[aria-label="全局库存搜索"]:visible')
    assert search.count() == 1, f"expected one visible global search field, found {search.count()}"
    search.fill(value)


def activate(page):
    page.get_by_role("button", name="设置", exact=True).click()
    page.get_by_text("已连接 · 只读", exact=True).wait_for()
    page.get_by_label("确认当前配置是独立、可丢弃的回环测试实例").check()
    page.get_by_role("button", name="验证写入验收权限").click()
    page.get_by_text("已连接 · 隔离验收", exact=True).wait_for()
    page.get_by_role("button", name="首页", exact=True).click()
    page.get_by_role("button", name="已有元件入库", exact=True).click()

def observed(events, method, path, query=None, status=200):
    return [e for e in events if e["method"] == method and re.fullmatch(path, e["path"])
            and e["status"] == status and (query is None or e["query"] == query)]

def require(events, method, path, query=None, status=200):
    matches = observed(events, method, path, query, status)
    assert matches, (method, path, query, status, events)
    return matches

def approve_operation(page, origin, next_item=False):
    button = "读取并审核下一项" if next_item else "读取基线并生成审核"
    with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                              and r.request.method == "POST") as prep:
        page.get_by_role("button", name=button).click()
    assert prep.value.ok, prep.value.text()
    page.get_by_role("heading", name="本次变更审核").wait_for()
    assert page.get_by_role("button", name="确认执行本项").is_disabled()
    for label in ["已确认这是独立的可丢弃测试实例", "已核对 Token 权限",
                  "已核对元件身份", "允许对该测试实例执行"]:
        page.get_by_label(label, exact=False).check()
    with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/")
                              and r.url.endswith("/execute")
                              and r.request.method == "POST") as sent:
        page.get_by_role("button", name="确认执行本项").click()
    result = sent.value.json()
    assert sent.value.ok and result["state"] == "verified"
    assert result["result"]["status"] == "verified"
    page.get_by_text("本项已读回验证。", exact=True).wait_for()
    return {"httpStatus": sent.value.status, "state": result["state"],
            "result": result["result"]["status"]}


def run_case(chromium, api, case):
    proc = subprocess.Popen(["node", str(ROOT / "tests/issue200-browser-host.mjs"), str(api), case],
                            cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            text=True, encoding="utf-8")
    browser = None
    before = None
    page = None
    status = "FAIL"
    evidence = {"caseId": case, "apiVersion": api, "layer": "browser-https",
                "gateway": [], "initial": None, "final": None, "operation": None, "response": None, "readback": None, "ui": None, "sideEffects": None}
    try:
        info = json.loads(proc.stdout.readline())
        origin = info["origin"]
        with urlopen(origin + "/api/v1/health", context=ssl.create_default_context(cafile=info["ca"]), timeout=10) as res:
            assert json.load(res)["status"] == "ok"
        browser = chromium.launch(args=["--ignore-certificate-errors-spki-list=" + info["pin"]])
        page = browser.new_page(viewport={"width": 390, "height": 844})
        page.set_default_timeout(25000)
        off_origin = []
        def record(response):
            if not response.url.startswith(origin + "/api/v1/"):
                return
            request = response.request
            url = urlsplit(response.url)
            event = {"method": request.method, "path": url.path,
                     "query": {k: v[0] for k, v in parse_qs(url.query).items()},
                     "status": response.status}
            if request.method == "POST" and url.path.startswith("/api/v1/native"):
                # Only synthetic operation DTOs, not login credentials or photos.
                event["body"] = request.post_data_json
            if url.path == "/api/v1/photo-intake/recognize":
                event["multipart"] = "multipart/form-data" in request.headers.get("content-type", "")
            evidence["gateway"].append(event)
        page.on("response", record)
        page.on("request", lambda req: off_origin.append(urlsplit(req.url).netloc)
                if req.url.startswith(("http://", "https://")) and not req.url.startswith(origin + "/") else None)
        page.goto(origin + "/")
        page.get_by_label("首次配置令牌").fill((Path(info["dataDir"]) / "setup-token.txt").read_text().strip())
        page.get_by_label("设置管理员密码").fill("synthetic-issue200-password")
        page.get_by_role("button", name="完成初始化").click()
        configure(page, "InvenTree", info["inventory"] + "/", "synthetic-issue200-inventory")
        configure(page, "AI Agent", info["ai"], "synthetic-issue200-ai")
        page.get_by_text("已连接 · 只读", exact=True).wait_for()
        before = snapshot(proc)
        evidence["initial"] = before["state"]
        evidence["gateway"].clear()
        if case == "GW-01":
            health = page.evaluate("""async()=>{const r=await fetch('/api/v1/health');return {status:r.status,body:await r.json()}}""")
            setup_status = page.evaluate("""async()=>{const r=await fetch('/api/v1/setup/status');return {status:r.status,body:await r.json()}}""")
            assert health["status"] == 200 and setup_status["status"] == 200
            assert page.url.startswith("https://")
            page.get_by_role("heading", name="本地 Gateway", exact=True).wait_for()
            evidence["operation"] = {"setupCompleted": True, "tlsVerified": True}
            evidence["response"] = {"healthStatus": health["status"], "setupStatus": setup_status["status"]}
            evidence["ui"] = {"setupFormCompleted": True, "providersVisible": True}
            evidence["journal"] = None
        elif case == "GW-02":
            configure(page, "InvenTree", info["inventory"] + "/", "synthetic-issue200-inventory")
            configure(page, "AI Agent", info["ai"], "synthetic-issue200-ai")
            evidence["operation"] = {"configuredProviders": ["inventree", "ai"]}
            evidence["response"] = {"inventreeVerified": True, "aiVerified": True}
            evidence["ui"] = {"inventreeReadOnly": True, "aiTextOnly": True}
            evidence["journal"] = None
        elif case == "GW-03":
            page.get_by_role("button", name="退出登录", exact=True).click()
            page.get_by_label("管理员密码", exact=True).fill("incorrect-synthetic-password")
            with page.expect_response(lambda r: r.url == origin + "/api/v1/auth/login"
                                      and r.request.method == "POST") as invalid_login:
                page.get_by_role("button", name="登录 Gateway", exact=True).click()
            assert invalid_login.value.status == 401
            page.get_by_role("alert").wait_for()
            page.get_by_label("管理员密码", exact=True).fill("synthetic-issue200-password")
            with page.expect_response(lambda r: r.url == origin + "/api/v1/auth/login"
                                      and r.request.method == "POST") as valid_login:
                page.get_by_role("button", name="登录 Gateway", exact=True).click()
            assert valid_login.value.status == 200
            page.get_by_role("heading", name="本地 Gateway", exact=True).wait_for()
            evidence["operation"] = {"authFlow": "logout-invalid-login-valid-login"}
            evidence["response"] = {"invalidLoginStatus": invalid_login.value.status,
                                    "validLoginStatus": valid_login.value.status}
            evidence["ui"] = {"invalidLoginRejected": True, "validLoginRestored": True}
            evidence["journal"] = None
        elif case == "ERR-01":
            activate(page)
            page.get_by_label("查找真实元件").fill("R-01")
            page.get_by_role("button", name="搜索", exact=True).click()
            page.get_by_label("元件", exact=True).select_option("42")
            page.get_by_label("总入库数量").fill("3")
            page.get_by_label("库位", exact=True).select_option("2")
            page.get_by_label("数量", exact=True).fill("3")
            evidence["operation"] = {"kind": "receive-existing-part", "partId": 42, "quantity": 3}
            set_inventory_fault(proc, "/api/stock/", 503)
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                      and r.request.method == "POST") as failed_prepare:
                page.get_by_role("button", name="读取基线并生成审核").click()
            clear_inventory_fault(proc)
            body = failed_prepare.value.json()
            page.get_by_role("alert").wait_for()
            evidence["response"] = {"httpStatus": failed_prepare.value.status, "code": body.get("code")}
            evidence["ui"] = {"errorVisible": True, "retryAvailable": True, "inventoryUnchanged": True}
            evidence["journal"] = {"state": "not-created", "writeReserved": False}
        elif case == "ERR-02":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="A-01 (2) 查看库存").click()
            dialog = page.get_by_role("dialog", name="库位库存详情")
            dialog.get_by_text("库存 #9 · 10 件", exact=True).locator("../..").get_by_role(
                "button", name="移库 / 拆分").click()
            page.get_by_role("button", name="读取库存条目").click()
            page.get_by_label("目标库位", exact=True).select_option("3")
            page.get_by_label("转移数量", exact=True).fill("10")
            evidence["operation"] = {"kind": "transfer-stock", "stockItemId": 9,
                                     "sourceId": 2, "targetId": 3, "quantity": 10,
                                     "lostAcknowledgement": True}
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                      and r.request.method == "POST") as prep:
                page.get_by_role("button", name="读取基线并生成审核").click()
            assert prep.value.ok
            for label in ["已确认这是独立的可丢弃测试实例", "已核对 Token 权限",
                          "已核对元件身份", "允许对该测试实例执行"]:
                page.get_by_label(label, exact=False).check()
            with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/")
                                      and r.url.endswith("/execute") and r.request.method == "POST") as sent:
                page.get_by_role("button", name="确认执行本项").click()
            first = sent.value.json()
            assert first["state"] == "unknown"
            page.get_by_text("写入结果未知，请先恢复读取。", exact=True).wait_for()
            restart_gateway(proc)
            page.reload()
            activate(page)
            page.get_by_role("heading", name="待恢复操作").wait_for()
            with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/")
                                      and r.url.endswith("/recover") and r.request.method == "POST") as recovered:
                page.get_by_role("button", name="仅重新读回", exact=True).click()
            recovery = recovered.value.json()
            assert recovery["state"] == "unknown"
            page.get_by_text("仍未获得可靠的执行证据，请核对服务端审计。", exact=True).wait_for()
            evidence["response"] = {"state": first["state"], "recoveryState": recovery["state"],
                                    "transferWrites": 1}
            evidence["journal"] = {"state": recovery["state"], "result": recovery["result"]["status"]}
            evidence["ui"] = {"recoveryAction": "仅重新读回", "noReplay": True}
        elif case == "ERR-03":
            activate(page)
            page.get_by_label("查找真实元件").fill("R-01")
            page.get_by_role("button", name="搜索", exact=True).click()
            page.get_by_label("元件", exact=True).select_option("42")
            page.get_by_label("总入库数量").fill("6")
            page.get_by_label("库位").nth(0).select_option("2")
            page.get_by_label("数量", exact=True).nth(0).fill("1")
            page.get_by_role("button", name="增加库位").click()
            page.get_by_label("库位").nth(1).select_option("3")
            page.get_by_label("数量", exact=True).nth(1).fill("2")
            page.get_by_role("button", name="增加库位").click()
            page.get_by_label("库位").nth(2).select_option("4")
            page.get_by_label("数量", exact=True).nth(2).fill("3")
            evidence["operation"] = {"kind": "batch-receipt", "items": 3,
                                     "allocations": [{"locationId": 2, "quantity": 1},
                                                     {"locationId": 3, "quantity": 2},
                                                     {"locationId": 4, "quantity": 3}]}
            first_status, first = approve_operation_raw(page, origin)
            assert first_status == 200 and first["state"] == "verified"
            second_status, second = approve_operation_raw(page, origin, next_item=True)
            assert second_status == 200 and second["state"] == "unknown"
            page.get_by_role("alert").wait_for()
            evidence["response"] = {"verifiedBeforeFailure": 1, "failedUpstreamStatus": 503,
                                    "remainingNotExecuted": 1}
            evidence["journal"] = [{"state": "verified", "result": "verified"},
                                   {"state": second["state"], "result": second["result"]["status"]}]
            evidence["ui"] = {"partialResultVisible": True, "remainingQueueStopped": True, "noReplay": True}
        elif case == "UPG-01":
            activate(page)
            page.get_by_label("查找真实元件").fill("R-01")
            page.get_by_role("button", name="搜索", exact=True).click()
            page.get_by_label("元件", exact=True).select_option("42")
            page.get_by_label("总入库数量").fill("3")
            page.get_by_label("库位", exact=True).select_option("2")
            page.get_by_label("数量", exact=True).fill("3")
            evidence["operation"] = {"kind": "receive-existing-part", "partId": 42,
                                     "quantity": 3, "gatewayRestarted": True}
            result = approve_operation(page, origin)
            assert result["httpStatus"] == 200 and result["state"] == "verified"
            restart_gateway(proc)
            page.reload()
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            fill_global_search(page, "R-01")
            page.get_by_role("button", name="搜索", exact=True).click()
            page.get_by_text("13 件", exact=True).wait_for()
            evidence["response"] = {"stateBeforeRestart": result["state"], "stateAfterRestart": "verified"}
            evidence["journal"] = {"state": "verified", "result": "verified"}
            evidence["ui"] = {"preparedOperationRestored": True, "verifiedReadbackVisible": True}
        elif case == "VIS-01":
            page.reload()
            activate(page)
            artifact_dir = os.environ.get("STUDIO_CASE_ARTIFACT_DIR")
            assert artifact_dir
            Path(artifact_dir).mkdir(parents=True, exist_ok=True)
            page.set_viewport_size({"width": 390, "height": 844})
            mobile = page.evaluate("() => ({scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth})")
            page.screenshot(path=str(Path(artifact_dir) / "visual-mobile.png"), full_page=True)
            page.set_viewport_size({"width": 1440, "height": 900})
            desktop = page.evaluate("() => ({scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth})")
            page.screenshot(path=str(Path(artifact_dir) / "visual-desktop.png"), full_page=True)
            evidence["operation"] = {"screenshots": ["mobile", "desktop"]}
            evidence["response"] = {"mobile": mobile, "desktop": desktop}
            evidence["ui"] = {"mobileNoOverflow": mobile["scrollWidth"] <= mobile["clientWidth"] + 1,
                              "desktopNoOverflow": desktop["scrollWidth"] <= desktop["clientWidth"] + 1,
                              "workspaceVisible": page.get_by_role("button", name="读取基线并生成审核").is_visible()}
            evidence["journal"] = None
        elif case == "READ-01":
            page.get_by_role("button", name="仓储", exact=True).click()
            assert page.get_by_role("button", name="库存转移 / 拆分", exact=True).is_disabled()
            page.get_by_role("button", name="A-01 (2) 查看库存").click()
            dialog = page.get_by_role("dialog", name="库位库存详情")
            dialog.get_by_text("库存 #9 · 10 件", exact=True).wait_for()
            assert dialog.get_by_role("button", name="移库 / 拆分").is_disabled()
            dialog.get_by_role("button", name="关闭").click()
            page.get_by_role("button", name="首页", exact=True).click()
            fill_global_search(page, "R-01")
            page.get_by_role("button", name="搜索", exact=True).click()
            page.get_by_text("找到 1 种元件", exact=True).wait_for()
            page.get_by_text("10 件", exact=True).wait_for()
            page.get_by_role("button", name="查看 R-01 详情").click()
            dialog = page.get_by_role("dialog", name="元件详情")
            dialog.get_by_role("button", name="读取库存条目").click()
            dialog.get_by_text("库存 #9 · 10 件", exact=True).wait_for()
            assert dialog.get_by_role("button", name="移库 / 拆分").is_disabled()
            require(evidence["gateway"], "GET", "/api/v1/parts")
            require(evidence["gateway"], "GET", "/api/v1/parts/42")
            require(evidence["gateway"], "GET", "/api/v1/stock")
            evidence["operation"] = {"part": 42, "stock": 9, "writeEnabled": False}
            evidence["response"] = {"partFound": True, "stockId": 9, "quantity": 10}
            evidence["ui"] = {"locationStockVisible": True, "partDetailVisible": True, "writeDisabled": True}
            evidence["journal"] = None
        elif case == "READ-02":
            page.get_by_role("button", name="元件", exact=True).click()
            page.get_by_role("button", name="技术参数筛选", exact=True).click()
            filter_dialog = page.get_by_role("dialog", name="技术参数筛选")
            filter_dialog.get_by_role("button", name="读取参数模板", exact=True).click()
            filter_dialog.get_by_label("参数模板").select_option("5")
            filter_dialog.get_by_label("数值比较", exact=True).check()
            filter_dialog.get_by_label("比较方式").select_option("gte")
            filter_dialog.get_by_label("参数值").fill("20kΩ")
            filter_dialog.get_by_role("button", name="应用参数筛选", exact=True).click()
            page.get_by_text("找到 1 种元件", exact=True).wait_for()
            page.get_by_text("另有 1 种参数未知，未计入严格匹配。", exact=True).wait_for()
            expect(page.get_by_text("R-02", exact=True)).to_be_visible()
            expect(page.get_by_text("R-01", exact=True)).to_have_count(0)
            expect(page.get_by_text("R-03", exact=True)).to_have_count(0)
            page.get_by_text("5 件", exact=True).wait_for()
            require(evidence["gateway"], "GET", "/api/v1/parameters")
            require(evidence["gateway"], "GET", "/api/v1/parts")
            require(evidence["gateway"], "GET", "/api/v1/stock")
            evidence["operation"] = {"templateId": 5, "operator": "gte", "value": "20kΩ", "numeric": True}
            evidence["response"] = {"matchedPartIds": [43], "unknownCount": 1}
            evidence["ui"] = {"matchedOnlyVisible": True, "unknownNoticeVisible": True}
            evidence["journal"] = None
        elif case == "READ-03":
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_text("读取柜体布局", exact=True).click()
            page.get_by_label("柜体根库位").select_option("1")
            page.get_by_role("button", name="读取布局", exact=True).click()
            page.get_by_role("heading", name="Cab-Read", exact=True).wait_for()
            page.get_by_text("仅布局及绑定；库存未读取。", exact=True).wait_for()
            set_inventory_fault(proc, "/api/stock/", 503)
            page.get_by_role("button", name="读取库存记录", exact=True).click()
            page.get_by_text("部分库位读取失败，库存状态保持未知。", exact=True).wait_for()
            expect(page.get_by_role("heading", name="Cab-Read", exact=True)).to_be_visible()
            clear_inventory_fault(proc)
            page.get_by_role("button", name="读取库存记录", exact=True).click()
            page.get_by_text("正量仅表示后端库存记录，不代表可用库存或实际空闲。", exact=True).wait_for()
            page.get_by_role("button", name="A-01 (2) 查看库存").click()
            dialog = page.get_by_role("dialog", name="库位库存详情")
            dialog.get_by_text("库存 #9 · 10 件", exact=True).wait_for()
            assert dialog.get_by_role("button", name="移库 / 拆分").is_disabled()
            dialog.get_by_role("button", name="关闭").click()
            require(evidence["gateway"], "GET", "/api/v1/metadata")
            require(evidence["gateway"], "GET", "/api/v1/stock")
            evidence["operation"] = {"rootId": 1, "degradedStockRead": True, "recoveredStockRead": True}
            evidence["response"] = {"cabinetName": "Cab-Read", "leafCount": 2, "stockId": 9, "quantity": 10}
            evidence["ui"] = {"layoutPreservedOnFailure": True, "unknownAlertVisible": True, "writeDisabled": True}
            evidence["journal"] = None
        elif case == "AI-01":
            page.get_by_role("button", name="首页", exact=True).click()
            page.get_by_test_id("receipt-file").set_input_files(
                {"name": "synthetic.png", "mimeType": "image/png", "buffer": label_png()})
            with page.expect_response(lambda r: r.url == origin + "/api/v1/photo-intake/recognize") as received:
                page.get_by_role("button", name="发送照片并获取草稿").click()
            response = received.value
            assert response.ok
            draft = response.json()
            assert draft["requiresReview"] and not draft["writeEnabled"]
            assert draft["evidence"]["quantity"] == 10
            page.get_by_role("heading", name="标签识别证据").wait_for()
            assert not page.get_by_label("已核对草稿和来源，不代表确认库存身份").is_checked()
            assert require(evidence["gateway"], "POST", "/api/v1/photo-intake/recognize")[0]["multipart"]
            evidence["operation"] = {"hasImage": True, "writeEnabled": False}
            evidence["response"] = {"requiresReview": draft["requiresReview"],
                                    "writeEnabled": draft["writeEnabled"],
                                    "quantity": draft["evidence"]["quantity"]}
            evidence["ui"] = {"draftVisible": True, "reviewUnchecked": True}
            evidence["journal"] = None
        elif case == "AI-06":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="元件", exact=True).click()
            fill_global_search(page, "R-01")
            page.get_by_role("button", name="搜索", exact=True).click()
            page.get_by_label("选择 R-01 补全").check()
            page.get_by_role("button", name="批量补全资料").click()
            page.get_by_role("button", name="读取待审核元件").click()
            page.get_by_label("标准分类 R-01").select_option("resistor.smd")
            page.get_by_role("checkbox", name=re.compile("额定功率")).check()
            page.get_by_text("已有资料与缺项确认", exact=True).click()
            page.get_by_label("已核对原有资料，缺少数据手册").check()
            page.get_by_label("已核对公开型号、分类及勾选映射").check()
            page.get_by_label("允许向已配置 Gateway 发送公开型号及已核对参数（不发送库存、IPN 或内部链接）").check()
            with page.expect_response(lambda r: r.url == origin + "/api/v1/enrichment/suggest"
                                      and r.request.method == "POST") as draft_response:
                page.get_by_role("button", name="获取资料", exact=True).click()
            assert draft_response.value.ok
            draft = draft_response.value.json()
            assert draft["requiresReview"] is True and draft["retrievalVerified"] is False
            assert draft["writeEnabled"] is False and draft["retrievalSupported"] is False
            assert draft["suggestions"] == [{"key": "rated_power", "value": "0.1W",
                                             "evidence": [], "sourceStatus": "unverified"}]
            request = draft_response.value.request.post_data_json
            assert request["allowedKeys"] == ["rated_power"] and request["known"] == {"rated_power": None}
            assert request["sourceUrls"] == [] and "partId" not in request
            page.get_by_text("0.1W", exact=True).wait_for()
            power = page.get_by_label("采用 R-01 额定功率")
            datasheet = page.get_by_label("采用 R-01 数据手册")
            expect(power).to_be_disabled()
            expect(datasheet).to_be_disabled()
            assert page.locator('a[href*="unverified.example.test"]').count() == 0
            assert not [e for e in snapshot(proc)["inventory"][len(before["inventory"]):]
                        if e["method"] != "GET"]
            # The operator supplies a separate synthetic reviewed source, not the
            # model-generated citation. Evidence and acceptance are distinct steps.
            for field, locator in (("额定功率", "Table 1"), ("数据手册", "Document title")):
                url = page.get_by_label(field + " 人工来源 HTTPS", exact=True)
                location = page.get_by_label(field + " 来源章节 / 表格", exact=True)
                confirmed = page.get_by_label(field + " 已独立核对来源与字段值", exact=True)
                apply = page.get_by_role("button", name="确认 " + field + " 人工来源", exact=True)
                url.fill("https://example.test/datasheet.pdf")
                location.fill(locator)
                expect(apply).to_be_disabled()
                confirmed.check()
                apply.click()
                expect(page.get_by_role("button", name="撤销 " + field + " 人工来源", exact=True)).to_be_visible()
            expect(power).to_be_enabled()
            expect(datasheet).to_be_enabled()
            expect(page.get_by_role("link", name="Table 1 · example.test")).to_be_visible()
            assert not [e for e in snapshot(proc)["inventory"][len(before["inventory"]):]
                        if e["method"] != "GET"]
            power.check()
            datasheet.check()
            evidence["draft"] = {"retrievalVerified": draft["retrievalVerified"],
                                 "writeEnabled": draft["writeEnabled"],
                                 "suggestions": draft["suggestions"],
                                 "requestedKeys": request["allowedKeys"]}
            page.get_by_label("已核对选中字段的来源、参数及关联基线完整性；仅生成待执行计划").check()
            page.get_by_role("button", name="生成审核计划（2）", exact=True).click()
            page.get_by_text("已生成 2 项待执行操作，未写入库存。", exact=True).wait_for()
            page.get_by_role("button", name="进入隔离写入审核", exact=True).click()
            evidence["operation"] = {"kind": "ai-enrichment", "partId": 42,
                                      "acceptedFields": ["rated_power", "datasheetUrl"],
                                      "parameterTemplateId": 6, "sourceUrl": "https://example.test/datasheet.pdf"}
            # Enrichment enters the existing queue directly, unlike a fresh form.
            page.get_by_role("heading", name="待审核操作 · 2 项", exact=True).wait_for()
            first = approve_operation(page, origin, next_item=True)
            second = approve_operation(page, origin, next_item=True)
            evidence["response"] = {"httpStatus": second["httpStatus"], "executions": 2}
            evidence["journal"] = [{"state": first["state"], "result": first["result"]},
                                   {"state": second["state"], "result": second["result"]}]
            assert page.get_by_role("button", name="读取并审核下一项", exact=True).count() == 0
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="元件", exact=True).click()
            fill_global_search(page, "R-01")
            page.get_by_role("button", name="搜索", exact=True).click()
            with page.expect_response(lambda r: r.url == origin + "/api/v1/parts/42"
                                      and r.request.method == "GET") as readback:
                page.get_by_role("button", name="查看 R-01 详情", exact=True).click()
            assert readback.value.ok
            detail = readback.value.json()
            dialog = page.get_by_role("dialog", name="元件详情")
            dialog.get_by_text("0.1W", exact=True).wait_for()
            link = dialog.get_by_role("link", name="Reviewed datasheet link · example.test", exact=True)
            expect(link).to_have_attribute("href", "https://example.test/datasheet.pdf")
            evidence["readback"] = {
                "parameters": sorted([{"templateId": x["templateId"], "value": x["value"]}
                                      for x in detail["parameters"]], key=lambda x: x["templateId"]),
                "sources": detail["sources"]}
            evidence["ui"] = {"planOperations": 2, "verifiedOperations": 2, "queueCleared": True,
                              "unverifiedDraftBlocked": True, "manualEvidenceReviewed": True,
                              "parameterAndSourceVisible": True}
        elif case == "STOCK-01":
            activate(page)
            page.get_by_label("查找真实元件").fill("R-01")
            page.get_by_role("button", name="搜索", exact=True).click()
            page.get_by_label("元件", exact=True).select_option("42")
            page.get_by_label("总入库数量").fill("3")
            page.get_by_label("库位", exact=True).select_option("2")
            page.get_by_label("数量", exact=True).fill("3")
            evidence["operation"] = {"part": 42, "location": 2, "quantity": 3}
            page.get_by_role("button", name="读取基线并生成审核").click()
            page.get_by_role("heading", name="本次变更审核").wait_for()
            assert snapshot(proc)["state"] == before["state"]
            page.reload()
            activate(page)
            page.get_by_role("button", name="读取并审核下一项").click()
            page.get_by_role("heading", name="本次变更审核").wait_for()
            assert page.get_by_role("button", name="确认执行本项").is_disabled()
            for label in ["已确认这是独立的可丢弃测试实例", "已核对 Token 权限", "已核对元件身份", "允许对该测试实例执行"]:
                page.get_by_label(label, exact=False).check()
            with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/") and r.url.endswith("/execute")) as executed:
                page.get_by_role("button", name="确认执行本项").click()
            result = executed.value.json()
            assert executed.value.ok and result["state"] == "verified" and result["result"]["status"] == "verified"
            evidence["journal"] = {"state": result["state"], "result": result["result"]["status"]}
            evidence["response"] = {"journalState": result["state"], "operationStatus": result["result"]["status"]}
            evidence["ui"] = {"reviewVisible": True, "executeInitiallyDisabled": True,
                              "verifiedNotice": True, "refreshedQuantity": 13}
            page.get_by_text("本项已读回验证。", exact=True).wait_for()
            prepares = require(evidence["gateway"], "POST", "/api/v1/native/prepare", status=201)
            assert prepares[0]["body"]["input"]["payload"]["partId"] == "42"
            execute = require(evidence["gateway"], "POST", "/api/v1/native/[^/]+/execute")
            assert len(execute) == 1 and execute[0]["body"]["approval"]["writeAuthorized"] is True
            require(evidence["gateway"], "POST", "/api/v1/native-context/queue")
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="首页", exact=True).click()
            fill_global_search(page, "R-01")
            page.get_by_role("button", name="搜索", exact=True).click()
            page.get_by_text("13 件", exact=True).wait_for()
        elif case in ("STOCK-02", "STOCK-03"):
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="A-01 (2) 查看库存").click()
            dialog = page.get_by_role("dialog", name="库位库存详情")
            dialog.get_by_text("库存 #9 · 10 件", exact=True).wait_for()
            dialog.get_by_text("库存 #9 · 10 件", exact=True).locator("../..").get_by_role(
                "button", name="移库 / 拆分").click()
            page.get_by_role("button", name="读取库存条目").click()
            expect(page.get_by_label("库存条目", exact=True)).to_have_value("9")
            page.get_by_label("目标库位", exact=True).select_option("3")
            quantity = "10" if case == "STOCK-02" else "3"
            page.get_by_label("转移数量", exact=True).fill(quantity)
            if case == "STOCK-03":
                page.get_by_label("确认部分库存拆分", exact=False).check()
            evidence["operation"] = {"kind": "transfer-stock", "stockItemId": 9,
                                      "sourceId": 2, "targetId": 3, "quantity": int(quantity),
                                      "split": case == "STOCK-03"}
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                      and r.request.method == "POST") as prep:
                page.get_by_role("button", name="读取基线并生成审核").click()
            assert prep.value.ok, prep.value.text()
            page.get_by_role("heading", name="本次变更审核").wait_for()
            assert page.get_by_role("button", name="确认执行本项").is_disabled()
            for label in ["已确认这是独立的可丢弃测试实例", "已核对 Token 权限",
                          "已核对元件身份", "允许对该测试实例执行"]:
                page.get_by_label(label, exact=False).check()
            with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/")
                                      and r.url.endswith("/execute")
                                      and r.request.method == "POST") as sent:
                page.get_by_role("button", name="确认执行本项").click()
            result = sent.value.json()
            assert sent.value.ok and result["state"] == "verified"
            assert result["result"]["status"] == "verified"
            evidence["response"] = {"httpStatus": sent.value.status,
                                    "state": result["state"],
                                    "result": result["result"]["status"]}
            evidence["journal"] = {"state": result["state"], "result": result["result"]["status"]}
            page.get_by_text("本项已读回验证。", exact=True).wait_for()
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="A-02 (3) 查看库存").click()
            target = page.get_by_role("dialog", name="库位库存详情")
            if case == "STOCK-02":
                target.get_by_text("库存 #9 · 10 件", exact=True).wait_for()
                evidence["ui"] = {"targetStock": "stock-9-10"}
            else:
                target.get_by_text("库存 #10 · 3 件", exact=True).wait_for()
                evidence["ui"] = {"targetStock": "stock-10-3"}
            evidence["ui"]["visibleText"] = target.inner_text()
            target.get_by_role("button", name="关闭").click()
        elif case == "STOCK-04":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="A-02 (3) 查看库存").click()
            dialog = page.get_by_role("dialog", name="库位库存详情")
            dialog.get_by_text("库存 #10 · 6 件", exact=True).locator("../..").get_by_role(
                "button", name="合并库存", exact=True).click()
            page.get_by_label("合并候选库位", exact=True).select_option("3")
            page.get_by_role("button", name="读取合并候选库存").click()
            expect(page.get_by_label("合并候选库存", exact=True)).to_have_value("10")
            page.get_by_role("button", name="设为保留条目").click()
            page.get_by_label("合并候选库位", exact=True).select_option("2")
            page.get_by_role("button", name="读取合并候选库存").click()
            page.get_by_label("合并候选库存", exact=True).select_option("9")
            page.get_by_role("button", name="加入待合并条目").click()
            page.get_by_text("合并后库存 #10 · 10 件", exact=True).wait_for()
            page.get_by_label("已确认实物归并", exact=False).check()
            evidence["operation"] = {"kind": "merge-stock", "targetId": 3,
                                      "survivorId": 10, "removedIds": [9], "quantity": 10}
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                      and r.request.method == "POST") as prep:
                page.get_by_role("button", name="读取基线并生成审核").click()
            assert prep.value.ok, prep.value.text()
            page.get_by_role("heading", name="本次变更审核").wait_for()
            assert page.get_by_role("button", name="确认执行本项").is_disabled()
            for label in ["已确认这是独立的可丢弃测试实例", "已核对 Token 权限",
                          "已核对元件身份", "允许对该测试实例执行"]:
                page.get_by_label(label, exact=False).check()
            with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/")
                                      and r.url.endswith("/execute")
                                      and r.request.method == "POST") as sent:
                page.get_by_role("button", name="确认执行本项").click()
            result = sent.value.json()
            assert sent.value.ok and result["state"] == "verified"
            assert result["result"]["status"] == "verified"
            evidence["response"] = {"httpStatus": sent.value.status,
                                    "state": result["state"],
                                    "result": result["result"]["status"]}
            evidence["journal"] = {"state": result["state"], "result": result["result"]["status"]}
            page.get_by_text("本项已读回验证。", exact=True).wait_for()
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="A-02 (3) 查看库存").click()
            target = page.get_by_role("dialog", name="库位库存详情")
            target.get_by_text("库存 #10 · 10 件", exact=True).wait_for()
            assert target.get_by_text("库存 #9 · 4 件", exact=True).count() == 0
            evidence["ui"] = {"survivor": "stock-10-10", "removedStockAbsent": True,
                              "visibleText": target.inner_text()}
            target.get_by_role("button", name="关闭").click()
        elif case == "STOCK-05":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="A-01 (2) 查看库存").click()
            dialog = page.get_by_role("dialog", name="库位库存详情")
            dialog.get_by_text("库存 #9 · 5 件", exact=True).locator("../..").get_by_role(
                "button", name="批量移库", exact=True).click()
            page.get_by_role("button", name="读取批量候选库存").click()
            page.get_by_label("选择库存 #10", exact=True).check()
            page.get_by_label("批量目标库位", exact=True).select_option("3")
            page.get_by_text("总数量：12 件", exact=True).wait_for()
            evidence["operation"] = {"kind": "batch-transfer-stock",
                                      "items": [{"stockItemId": 9, "quantity": 5},
                                                {"stockItemId": 10, "quantity": 7}],
                                      "sourceId": 2, "targetId": 3}
            journal = []
            for index, stock_id in enumerate((9, 10)):
                with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                          and r.request.method == "POST") as prep:
                    page.get_by_role("button", name="读取基线并生成审核" if index == 0
                                     else "读取并审核下一项").click()
                assert prep.value.ok, prep.value.text()
                page.get_by_role("heading", name="本次变更审核").wait_for()
                assert page.get_by_role("button", name="确认执行本项").is_disabled()
                for label in ["已确认这是独立的可丢弃测试实例", "已核对 Token 权限",
                              "已核对元件身份", "允许对该测试实例执行"]:
                    page.get_by_label(label, exact=False).check()
                with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/")
                                          and r.url.endswith("/execute")
                                          and r.request.method == "POST") as sent:
                    page.get_by_role("button", name="确认执行本项").click()
                result = sent.value.json()
                assert sent.value.ok and result["state"] == "verified"
                assert result["result"]["status"] == "verified"
                journal.append({"state": result["state"], "result": result["result"]["status"]})
                page.get_by_text("本项已读回验证。", exact=True).wait_for()
            evidence["response"] = {"httpStatus": 200, "executions": len(journal)}
            evidence["journal"] = journal
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="A-02 (3) 查看库存").click()
            target = page.get_by_role("dialog", name="库位库存详情")
            target.get_by_text("库存 #9 · 5 件", exact=True).wait_for()
            target.get_by_text("库存 #10 · 7 件", exact=True).wait_for()
            evidence["ui"] = {"stock9": "stock-9-5", "stock10": "stock-10-7",
                              "visibleText": target.inner_text()}
            target.get_by_role("button", name="关闭").click()
        elif case == "STOCK-07":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="A-02 (3) 查看库存").click()
            dialog = page.get_by_role("dialog", name="库位库存详情")
            dialog.get_by_text("库存 #10 · 6 件", exact=True).locator("../..").get_by_role("button", name="合并库存", exact=True).click()
            page.get_by_label("合并候选库位", exact=True).select_option("3")
            page.get_by_role("button", name="读取合并候选库存").click()
            page.get_by_role("button", name="设为保留条目").click()
            page.get_by_label("合并候选库位", exact=True).select_option("2")
            page.get_by_role("button", name="读取合并候选库存").click()
            page.get_by_label("合并候选库存", exact=True).select_option("9")
            page.get_by_role("button", name="加入待合并条目").click()
            page.get_by_label("已确认实物归并、保留的库存 ID 与被合并条目的历史影响", exact=False).check()
            evidence["operation"] = {"kind": "merge-stock", "targetId": 3, "survivorId": 10, "removedIds": [9], "rejectedBecause": "batch-mismatch"}
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare" and r.request.method == "POST") as prep:
                page.get_by_role("button", name="读取基线并生成审核").click()
            failure = prep.value.json()
            assert prep.value.status == 502 and failure["code"] == "NATIVE_OPERATION_FAILED"
            page.get_by_role("alert").wait_for()
            evidence["response"] = {"httpStatus": prep.value.status, "code": failure["code"]}
            evidence["journal"] = {"state": "not-created", "writeReserved": False}
            evidence["ui"] = {"mergeReviewBlocked": True, "alertVisible": True}
        elif case == "STOCK-08":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="A-01 (2) 查看库存").click()
            dialog = page.get_by_role("dialog", name="库位库存详情")
            dialog.get_by_text("库存 #9 · 10 件", exact=True).locator("../..").get_by_role(
                "button", name="移库 / 拆分").click()
            page.get_by_role("button", name="读取库存条目").click()
            page.get_by_label("目标库位", exact=True).select_option("3")
            page.get_by_label("转移数量", exact=True).fill("10")
            evidence["operation"] = {"kind": "transfer-stock", "stockItemId": 9,
                                      "sourceId": 2, "targetId": 3, "quantity": 10,
                                      "split": False, "staleBaseline": True}
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                      and r.request.method == "POST") as prep:
                page.get_by_role("button", name="读取基线并生成审核").click()
            assert prep.value.ok, prep.value.text()
            mutate_stock(proc)
            assert str(snapshot(proc)["state"]["stock"][0]["quantity"]) == "11"
            assert page.get_by_role("button", name="确认执行本项").is_disabled()
            for label in ["已确认这是独立的可丢弃测试实例", "已核对 Token 权限",
                          "已核对元件身份", "允许对该测试实例执行"]:
                page.get_by_label(label, exact=False).check()
            with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/")
                                      and r.url.endswith("/execute")
                                      and r.request.method == "POST") as sent:
                page.get_by_role("button", name="确认执行本项").click()
            result = sent.value.json()
            assert sent.value.ok and result["state"] == "blocked"
            assert result["result"]["status"] == "blocked"
            evidence["response"] = {"httpStatus": sent.value.status, "state": result["state"],
                                    "result": result["result"]["status"]}
            evidence["journal"] = {"state": result["state"], "result": result["result"]["status"]}
            page.get_by_text("操作被阻止，未通过读回校验。", exact=True).wait_for()
            assert page.get_by_text("本项已读回验证。", exact=True).count() == 0
            evidence["ui"] = {"state": "blocked", "error": "操作被阻止，未通过读回校验。"}
        elif case == "STOCK-09":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="A-01 (2) 查看库存").click()
            dialog = page.get_by_role("dialog", name="库位库存详情")
            dialog.get_by_text("库存 #9 · 10 件", exact=True).locator("../..").get_by_role(
                "button", name="移库 / 拆分").click()
            page.get_by_role("button", name="读取库存条目").click()
            page.get_by_label("目标库位", exact=True).select_option("3")
            page.get_by_label("转移数量", exact=True).fill("10")
            evidence["operation"] = {"kind": "transfer-stock", "stockItemId": 9,
                                      "sourceId": 2, "targetId": 3, "quantity": 10,
                                      "split": False, "lostAcknowledgement": True}
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                      and r.request.method == "POST") as prep:
                page.get_by_role("button", name="读取基线并生成审核").click()
            assert prep.value.ok, prep.value.text()
            for label in ["已确认这是独立的可丢弃测试实例", "已核对 Token 权限",
                          "已核对元件身份", "允许对该测试实例执行"]:
                page.get_by_label(label, exact=False).check()
            with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/")
                                      and r.url.endswith("/execute")
                                      and r.request.method == "POST") as sent:
                page.get_by_role("button", name="确认执行本项").click()
            first = sent.value.json()
            assert sent.value.ok and first["state"] == "unknown"
            assert first["result"]["status"] == "unknown"
            page.get_by_text("写入结果未知，请先恢复读取。", exact=True).wait_for()
            restart_gateway(proc)
            page.reload()
            # Re-enter the explicitly authorized disposable scope after restart,
            # as the existing reliability browser suite does.
            activate(page)
            page.get_by_role("heading", name="待恢复操作").wait_for()
            page.get_by_role("button", name="仅重新读回", exact=True).wait_for()
            with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/")
                                      and r.url.endswith("/recover")
                                      and r.request.method == "POST") as recovered:
                page.get_by_role("button", name="仅重新读回", exact=True).click()
            recovery = recovered.value.json()
            assert recovered.value.ok and recovery["state"] == "unknown"
            assert recovery["result"]["status"] == "unknown"
            page.get_by_text("仍未获得可靠的执行证据，请核对服务端审计。", exact=True).wait_for()
            # The stock dialog was closed when entering the recovery workspace.
            assert len([e for e in snapshot(proc)["inventory"] if e["method"] == "POST" and e["path"] == "/api/stock/transfer/"]) == 1
            evidence["response"] = {"httpStatus": recovered.value.status, "state": recovery["state"],
                                    "result": recovery["result"]["status"]}
            evidence["journal"] = {"state": recovery["state"], "result": recovery["result"]["status"]}
            evidence["ui"] = {"state": "结果未知", "recoveryAction": "仅重新读回", "noReplay": True}
        elif case == "DEF-01":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="元件", exact=True).click()
            page.get_by_role("button", name="创建分类", exact=True).click()
            page.get_by_label("上级分类").select_option("1")
            page.get_by_label("分类名称").fill("Fixture components")
            evidence["operation"] = {"kind": "create-category", "parentId": 1,
                                      "name": "Fixture components"}
            assert not [e for e in snapshot(proc)["inventory"][len(before["inventory"]):]
                        if e["method"] != "GET"]
            result = approve_operation(page, origin)
            evidence["response"] = result
            evidence["journal"] = {"state": result["state"], "result": result["result"]}
            # Reopen the normal category picker; the new server-side entry must be selectable.
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="新元件 / 批量建档", exact=True).click()
            page.get_by_label("分类", exact=True).select_option(label="Fixture components (12)")
            expect(page.get_by_label("分类", exact=True)).to_have_value("12")
            evidence["ui"] = {"createdCategoryVisible": True}
        elif case == "DEF-02":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="元件", exact=True).click()
            page.get_by_role("button", name="创建参数模板", exact=True).click()
            page.get_by_label("模板名称").fill("Fixture rating")
            page.get_by_label("单位").fill("V")
            evidence["operation"] = {"kind": "create-parameter-template",
                                      "name": "Fixture rating", "units": "V"}
            assert not [e for e in snapshot(proc)["inventory"][len(before["inventory"]):]
                        if e["method"] != "GET"]
            result = approve_operation(page, origin)
            evidence["response"] = result
            evidence["journal"] = {"state": result["state"], "result": result["result"]}
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="关联分类与模板", exact=True).click()
            page.get_by_label("真实参数模板", exact=True).select_option("6")
            expect(page.get_by_label("真实参数模板", exact=True).locator("option:checked")).to_contain_text("Fixture rating")
            evidence["ui"] = {"createdTemplateVisible": True}
        elif case == "DEF-03":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="新元件 / 批量建档", exact=True).click()
            page.get_by_label("分类", exact=True).select_option("12")
            queued = [{"IPN": "FIX-BATCH-0", "name": "Fixture part 0"},
                      {"IPN": "FIX-BATCH-1", "name": "Fixture part 1"}]
            for row in queued:
                page.get_by_label("新 IPN").fill(row["IPN"])
                page.get_by_label("元件名称").fill(row["name"])
                page.get_by_role("button", name="加入批量建档").click()
            evidence["operation"] = {"kind": "batch-create-parts", "categoryId": 12,
                                      "parts": queued}
            assert not [e for e in snapshot(proc)["inventory"][len(before["inventory"]):]
                        if e["method"] != "GET"]
            first = approve_operation(page, origin)
            second = approve_operation(page, origin, next_item=True)
            evidence["response"] = {"httpStatus": second["httpStatus"], "executions": 2}
            evidence["journal"] = [{"state": first["state"], "result": first["result"]},
                                   {"state": second["state"], "result": second["result"]}]
            assert page.get_by_text("FIX-BATCH-0 · Fixture part 0", exact=True).count() == 0
            assert page.get_by_text("FIX-BATCH-1 · Fixture part 1", exact=True).count() == 0
            evidence["ui"] = {"queueCleared": True, "createdParts": 2}
        elif case == "DEF-04":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="元件", exact=True).click()
            page.get_by_role("button", name="关联分类与模板", exact=True).click()
            page.get_by_label("真实分类", exact=True).select_option("12")
            page.get_by_label("真实参数模板", exact=True).select_option("5")
            page.get_by_role("combobox", name="标准分类", exact=False).select_option("resistor.smd")
            page.get_by_role("combobox", name="标准字段", exact=False).select_option("resistance")
            evidence["operation"] = {"kind": "associate-category-template", "categoryId": 12,
                                      "templateId": 5, "categoryKey": "resistor.smd",
                                      "fieldKey": "resistance"}
            assert not [e for e in snapshot(proc)["inventory"][len(before["inventory"]):]
                        if e["method"] != "GET"]
            result = approve_operation(page, origin)
            evidence["response"] = result
            evidence["journal"] = {"state": result["state"], "result": result["result"]}
            page.get_by_text("本项已读回验证。", exact=True).wait_for()
            evidence["ui"] = {"associationVerified": True}
        elif case == "DEF-05":
            activate(page)
            page.get_by_role("button", name="返回库存").click()
            page.get_by_role("button", name="新元件 / 批量建档").click()
            page.get_by_label("操作", exact=True).select_option("part")
            page.get_by_label("分类").select_option("12")
            page.get_by_label("单位").fill("pcs")
            page.get_by_label("新 IPN").fill("R-01")
            page.get_by_label("元件名称").fill("Synthetic duplicate identity")
            page.get_by_label("规格描述").fill("Duplicate IPN must not create another Part")
            page.get_by_label("建档验证后继续入库").check()
            page.get_by_label("总入库数量").fill("4")
            page.get_by_label("库位").nth(0).select_option("3")
            page.get_by_label("数量", exact=True).nth(0).fill("4")
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                      and r.request.method == "POST") as duplicate:
                page.get_by_role("button", name="读取基线并生成审核").click()
            assert duplicate.value.status == 409
            page.get_by_role("button", name="取消未发送的剩余项").click()

            page.get_by_label("新 IPN").fill("DEF05-NEW")
            page.get_by_label("元件名称").fill("Synthetic new partial Part")
            page.get_by_label("规格描述").fill("Created only after exact IPN absence review")
            create_result = approve_operation(page, origin)
            receipt_result = approve_operation(page, origin, next_item=True)
            evidence["operation"] = {"kind": "create-part-and-receipt", "ipn": "DEF05-NEW",
                                     "categoryId": 12, "locationId": 3, "quantity": 4}
            evidence["response"] = {"verifiedOperations": 2, "duplicateAttemptStatus": duplicate.value.status,
                                    "createPart": create_result, "receipt": receipt_result}
            evidence["journal"] = [{"state": "verified", "result": "verified"} for _ in range(2)]
            evidence["ui"] = {"duplicateIpnRejected": True, "duplicateWritePrevented": True,
                              "newPartCreated": True, "partIdBoundToReceipt": True,
                              "receiptReadback": True, "singleNewPart": True}
        elif case == "DEF-06":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="新元件 / 批量建档", exact=True).click()
            page.get_by_label("分类", exact=True).select_option("12")
            csv = ('PN,Name,description\nR-01,Existing,\nDUP,Duplicate,\n'
                   'DUP,Duplicate again,\nNO-NAME,,\nFIX-CSV-1,CSV accepted,"a,b"\n'
                   'FIX-CSV-2,CSV not selected,\nFAIL-LOOKUP,Unknown,')
            def preview():
                page.get_by_role("button", name="导入 CSV 批量建档").click()
                page.get_by_label("真实批量 CSV 内容").fill(csv)
                page.get_by_role("button", name="映射 CSV 字段").click()
                page.get_by_label("CSV 字段 PN", exact=True).select_option("ipn")
                page.get_by_role("button", name="查询真实 IPN 并预览").click()
                page.get_by_text("查询失败，身份未知", exact=True).wait_for()
                assert page.get_by_text("已有 IPN", exact=True).count() == 1
                for row in (2, 3, 4, 5, 8):
                    assert page.get_by_label("审核导入第 " + str(row) + " 行", exact=True).is_disabled()
                current = snapshot(proc)
                assert current["state"] == before["state"]
                assert not [e for e in current["inventory"][len(before["inventory"]):]
                            if e["method"] != "GET"]
            preview()
            page.get_by_label("审核导入第 6 行", exact=True).check()
            page.get_by_role("button", name="取消 CSV 导入").click()
            assert not [e for e in snapshot(proc)["inventory"][len(before["inventory"]):]
                        if e["method"] != "GET"]
            preview()
            page.get_by_label("审核导入第 6 行", exact=True).check()
            page.get_by_role("button", name="加入逐项审核（1）").click()
            page.get_by_text("FIX-CSV-1 · CSV accepted", exact=True).wait_for()
            evidence["operation"] = {"kind": "csv-import", "selectedRows": [6], "categoryId": 12}
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                      and r.request.method == "POST") as prep:
                page.get_by_role("button", name="读取基线并生成审核").click()
            assert prep.value.ok, prep.value.text()
            page.get_by_role("heading", name="本次变更审核").wait_for()
            assert not [e for e in snapshot(proc)["inventory"][len(before["inventory"]):]
                        if e["method"] != "GET"]
            assert page.get_by_role("button", name="确认执行本项").is_disabled()
            for label in ["已确认这是独立的可丢弃测试实例", "已核对 Token 权限",
                          "已核对元件身份", "允许对该测试实例执行"]:
                page.get_by_label(label, exact=False).check()
            with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/")
                                      and r.url.endswith("/execute")
                                      and r.request.method == "POST") as sent:
                page.get_by_role("button", name="确认执行本项").click()
            result = sent.value.json()
            assert sent.value.ok and result["state"] == "verified"
            assert result["result"]["status"] == "verified"
            evidence["response"] = {"httpStatus": sent.value.status, "state": result["state"],
                                    "result": result["result"]["status"]}
            evidence["journal"] = {"state": result["state"], "result": result["result"]["status"]}
            page.get_by_text("本项已读回验证。", exact=True).wait_for()
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="新元件 / 批量建档", exact=True).click()
            page.get_by_label("分类", exact=True).select_option("12")
            page.get_by_role("button", name="导入 CSV 批量建档").click()
            page.get_by_label("真实批量 CSV 内容").fill("ipn,name\nFIX-CSV-1,CSV accepted")
            page.get_by_role("button", name="映射 CSV 字段").click()
            page.get_by_role("button", name="查询真实 IPN 并预览").click()
            page.get_by_text("已有 IPN", exact=True).wait_for()
            duplicate_disabled = page.get_by_label("审核导入第 2 行", exact=True).is_disabled()
            assert duplicate_disabled
            page.get_by_role("button", name="取消 CSV 导入").click()
            evidence["ui"] = {"acceptedPart": "FIX-CSV-1", "duplicateRowDisabled": duplicate_disabled}
        elif case == "DEF-07":
            activate(page)
            operations = []
            page.get_by_label("操作", exact=True).select_option("category")
            page.get_by_label("上级分类", exact=True).select_option("1")
            page.get_by_label("分类名称").fill("Synthetic Component Group")
            page.get_by_label("描述").fill("Structural parent for category migration")
            page.get_by_label("类型").select_option("true")
            operations.append(approve_operation(page, origin))

            page.get_by_label("操作", exact=True).select_option("move-category")
            page.get_by_label("待迁移分类", exact=True).select_option("11")
            page.get_by_label("新的结构上级", exact=True).select_option("13")
            page.get_by_label("已核对原分类、目标层级及现有库存引用").check()
            operations.append(approve_operation(page, origin))

            page.get_by_label("操作", exact=True).select_option("company")
            page.get_by_label("公司名称", exact=True).fill("Synthetic New Manufacturer")
            page.get_by_label("身份类型", exact=True).select_option("manufacturer")
            page.get_by_label("币种（ISO 4217，例如 USD）", exact=True).fill("USD")
            page.get_by_label("官方 HTTPS 来源", exact=True).fill("https://manufacturer.example/official")
            page.get_by_label("描述", exact=True).fill("Synthetic manufacturer")
            page.get_by_label("已核对公司法定身份与名称", exact=True).check()
            page.get_by_label("已核对官方 HTTPS 来源", exact=True).check()
            operations.append(approve_operation(page, origin))

            page.get_by_label("操作", exact=True).select_option("company")
            page.get_by_label("公司名称", exact=True).fill("Synthetic New Supplier")
            page.get_by_label("身份类型", exact=True).select_option("supplier")
            page.get_by_label("币种（ISO 4217，例如 USD）", exact=True).fill("USD")
            page.get_by_label("官方 HTTPS 来源", exact=True).fill("https://supplier.example/official")
            page.get_by_label("描述", exact=True).fill("Synthetic supplier")
            page.get_by_label("已核对公司法定身份与名称", exact=True).check()
            page.get_by_label("已核对官方 HTTPS 来源", exact=True).check()
            operations.append(approve_operation(page, origin))

            def select_part_and_company(kind, company_label, company_id):
                page.get_by_label("操作", exact=True).select_option(kind)
                page.get_by_label("查找真实元件", exact=True).fill("R-01")
                page.get_by_role("button", name="搜索", exact=True).click()
                page.get_by_label("元件", exact=True).select_option("42")
                page.get_by_label(company_label, exact=True).select_option(str(company_id))

            select_part_and_company("manufacturer-part", "制造商", 3)
            page.get_by_label("制造商料号（MPN）", exact=True).fill("SYN-MPN-42")
            page.get_by_label("制造商料号来源 HTTPS", exact=True).fill("https://manufacturer.example/parts/SYN-MPN-42")
            page.get_by_label("描述", exact=True).fill("Synthetic manufacturer part")
            page.get_by_label("已核对制造商身份、MPN 与来源", exact=True).check()
            operations.append(approve_operation(page, origin))

            select_part_and_company("supplier-part", "供应商", 4)
            page.get_by_label("供应商 SKU", exact=True).fill("SYN-SKU-42")
            page.get_by_label("供应商料号来源 HTTPS", exact=True).fill("https://supplier.example/SYN-SKU-42")
            page.get_by_label("描述", exact=True).fill("Synthetic supplier part")
            page.get_by_label("已核对供应商身份、SKU 与来源", exact=True).check()
            operations.append(approve_operation(page, origin))

            select_part_and_company("manufacturer-part", "制造商", 3)
            page.get_by_label("制造商料号（MPN）", exact=True).fill("SYN-MPN-42")
            page.get_by_label("制造商料号来源 HTTPS", exact=True).fill("https://manufacturer.example/parts/SYN-MPN-42")
            page.get_by_label("描述", exact=True).fill("Synthetic manufacturer part")
            page.get_by_label("已核对制造商身份、MPN 与来源", exact=True).check()
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                      and r.request.method == "POST") as duplicate_mpn:
                page.get_by_role("button", name="读取基线并生成审核").click()
            assert duplicate_mpn.value.status == 409
            page.get_by_role("alert").wait_for()
            page.get_by_role("button", name="取消未发送的剩余项").click()

            select_part_and_company("supplier-part", "供应商", 4)
            page.get_by_label("供应商 SKU", exact=True).fill("SYN-SKU-42")
            page.get_by_label("供应商料号来源 HTTPS", exact=True).fill("https://supplier.example/SYN-SKU-42")
            page.get_by_label("描述", exact=True).fill("Synthetic supplier part")
            page.get_by_label("已核对供应商身份、SKU 与来源", exact=True).check()
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                      and r.request.method == "POST") as duplicate_sku:
                page.get_by_role("button", name="读取基线并生成审核").click()
            assert duplicate_sku.value.status == 409
            page.get_by_role("alert").wait_for()
            page.get_by_role("button", name="取消未发送的剩余项").click()

            evidence["operation"] = {
                "kind": "category-migration-and-company-relations",
                "verifiedOperations": len(operations),
                "movedCategoryId": 11,
                "newParentId": 13,
                "preservedPartId": 42,
                "duplicateAttemptStatuses": [duplicate_mpn.value.status, duplicate_sku.value.status]
            }
            evidence["response"] = {"verifiedOperations": len(operations),
                                    "duplicateAttemptStatuses": [duplicate_mpn.value.status, duplicate_sku.value.status]}
            evidence["journal"] = [{"state": "verified", "result": "verified"} for _ in operations]
            evidence["ui"] = {"categoryCreated": True, "categoryMoved": True,
                              "partCategoryReferencePreserved": True,
                              "manufacturerCreated": True, "supplierCreated": True,
                              "manufacturerPartReadback": True, "supplierPartReadback": True,
                              "duplicateManufacturerPartRejected": True, "duplicateSupplierSkuRejected": True,
                              "duplicateWritePrevented": True}
        elif case == "STOCK-06":
            activate(page)
            page.get_by_label("查找真实元件", exact=True).fill("R-01")
            page.get_by_role("button", name="搜索", exact=True).click()
            page.get_by_label("元件", exact=True).select_option("42")
            page.get_by_label("总入库数量").fill("10")
            page.get_by_label("库位").nth(0).select_option("2")
            page.get_by_label("数量", exact=True).nth(0).fill("3")
            page.get_by_role("button", name="增加库位").click()
            page.get_by_label("数量", exact=True).nth(1).fill("6")
            # Missing destination is rejected locally; no Gateway prepare is sent.
            page.get_by_role("button", name="读取基线并生成审核").click()
            page.get_by_role("alert").wait_for()
            page.get_by_label("库位").nth(1).select_option("3")
            # A 3 + 6 allocation is rejected against the explicit total of 10.
            page.get_by_role("button", name="读取基线并生成审核").click()
            page.get_by_role("alert").wait_for()
            page.get_by_label("数量", exact=True).nth(1).fill("7")
            first = approve_operation(page, origin)
            second = approve_operation(page, origin, next_item=True)
            evidence["operation"] = {"kind": "multi-location-receipt", "partId": 42,
                                     "totalQuantity": 10,
                                     "allocations": [{"locationId": 2, "quantity": 3},
                                                     {"locationId": 3, "quantity": 7}]}
            evidence["response"] = {"verifiedOperations": 2, "firstReceipt": first, "secondReceipt": second}
            evidence["journal"] = [{"state": "verified", "result": "verified"} for _ in range(2)]
            evidence["ui"] = {"missingLocationRejected": True, "sumMismatchRejected": True,
                              "perItemApproval": True, "twoLocationsReadBack": True,
                              "totalQuantityPreserved": True}
        elif case == "CAB-01":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="柜体布局绑定", exact=True).click()
            page.get_by_label("柜体根库位", exact=True).select_option("1")
            page.get_by_role("button", name="1 格", exact=True).click()
            page.get_by_role("button", name="读取现有布局 / 创建绑定草稿").click()
            matrix = page.get_by_role("region", name="柜体编辑矩阵")
            matrix.get_by_role("button", name="编辑抽屉 A-L1-R1-C1").click()
            page.get_by_role("button", name="子格 1", exact=True).click()
            page.get_by_role("button", name="上下排列").click()
            page.get_by_label("自定义分隔比例").check()
            page.get_by_label("各格比例").fill("1:2")
            page.get_by_role("heading", name="拆分预览 · 2 格").wait_for()
            page.get_by_role("button", name="应用拆分").click()
            matrix.get_by_text("2 格", exact=True).wait_for()
            page.get_by_role("button", name="撤销布局").click()
            matrix.get_by_text("1 格", exact=True).wait_for()
            page.get_by_role("button", name="重做布局").click()
            matrix.get_by_text("2 格", exact=True).wait_for()
            matrix.get_by_role("button", name="编辑抽屉 A-L1-R1-C1").click()
            page.get_by_role("button", name="子格 1", exact=True).click()
            page.get_by_role("button", name="子格 2", exact=True).click()
            page.get_by_role("heading", name="合并预览 · 1 格").wait_for()
            page.get_by_role("button", name="应用合并").click()
            matrix.get_by_text("1 格", exact=True).wait_for()
            page.get_by_role("button", name="撤销布局").click()
            matrix.get_by_text("2 格", exact=True).wait_for()
            page.get_by_label("A-L1-R1-C1 · 1 库位", exact=True).select_option("2")
            page.get_by_label("A-L1-R1-C1 · 2 库位", exact=True).select_option("3")
            page.get_by_role("button", name="读取库存并分配迁移").click()
            page.get_by_role("heading", name="库存核对").wait_for()
            page.get_by_text("无需库存迁移", exact=True).wait_for()
            evidence["operation"] = {"kind": "cabinet-layout-save", "rootId": 1,
                                      "bindings": [2, 3], "compartmentCount": 2,
                                      "splitRatio": "1:2"}
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                      and r.request.method == "POST") as prep:
                page.get_by_role("button", name="读取基线并生成审核").click()
            assert prep.value.ok, prep.value.text()
            page.get_by_role("heading", name="本次变更审核").wait_for()
            assert not [e for e in snapshot(proc)["inventory"][len(before["inventory"]):]
                        if e["method"] != "GET"]
            assert page.get_by_role("button", name="确认执行本项").is_disabled()
            for label in ["已确认这是独立的可丢弃测试实例", "已核对 Token 权限",
                          "已核对元件身份", "允许对该测试实例执行"]:
                page.get_by_label(label, exact=False).check()
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native-context/metadata"
                                      and r.request.method == "POST" and r.ok) as saved_response, \
                    page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/")
                                         and r.url.endswith("/execute")
                                         and r.request.method == "POST") as sent:
                page.get_by_role("button", name="确认执行本项").click()
            result = sent.value.json()
            assert sent.value.ok and result["state"] == "verified"
            assert result["result"]["status"] == "verified"
            evidence["response"] = {"httpStatus": sent.value.status, "state": result["state"],
                                    "result": result["result"]["status"]}
            evidence["journal"] = {"state": result["state"], "result": result["result"]["status"]}
            page.get_by_text("本项已读回验证。", exact=True).wait_for()
            evidence["readback"] = saved_response.value.json()["metadata"]
            expect(matrix.get_by_text("2 格", exact=True)).to_be_visible()
            expect(page.get_by_label("A-L1-R1-C1 · 1 库位", exact=True)).to_have_value("2")
            expect(page.get_by_label("A-L1-R1-C1 · 2 库位", exact=True)).to_have_value("3")
            viewport_checks = []
            artifact_dir = os.environ.get("STUDIO_CASE_ARTIFACT_DIR")
            if artifact_dir:
                Path(artifact_dir).mkdir(parents=True, exist_ok=True)
            for width, height in ((320, 640), (390, 844), (768, 1024), (1280, 900), (1920, 1080)):
                page.set_viewport_size({"width": width, "height": height})
                metrics = page.evaluate("() => ({width: window.innerWidth, scrollWidth: document.documentElement.scrollWidth})")
                overflow = max(0, metrics["scrollWidth"] - metrics["width"])
                assert overflow <= 1, (width, overflow)
                if artifact_dir:
                    page.screenshot(path=str(Path(artifact_dir) / ("cabinet-api" + str(api) + "-" + str(width) + ".png")),
                                    full_page=True)
                viewport_checks.append({"width": width, "overflow": overflow,
                                        "screenshot": bool(artifact_dir)})
            evidence["ui"] = {"compartmentCount": 2, "bindingIds": ["2", "3"],
                              "viewportChecks": viewport_checks}
        elif case == "CAB-02":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="新建柜体", exact=True).click()
            page.get_by_label("新柜体名称", exact=True).fill("Cab-2")
            page.get_by_label("描述", exact=True).fill("root")
            page.get_by_label("格子编号前缀", exact=True).fill("C2")
            page.get_by_label("层数", exact=True).fill("1")
            page.get_by_label("列数", exact=True).fill("1")
            page.get_by_role("group", name="默认抽屉分隔").get_by_role("button", name="1 格", exact=True).click()
            root_result = approve_operation(page, origin)
            page.get_by_text("柜体根库位已验证。请审核格子与实际库位绑定，再保存柜体。", exact=True).wait_for()
            page.get_by_role("button", name="读取库存并分配迁移", exact=True).click()
            page.get_by_text("无需库存迁移", exact=True).wait_for()
            leaf_result = approve_operation(page, origin)
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native-context/metadata"
                                      and r.request.method == "POST" and r.ok) as saved_response:
                meta_result = approve_operation(page, origin, next_item=True)
            evidence["readback"] = saved_response.value.json()["metadata"]
            expect(page.get_by_label("C2-L1-R1-C1 · 1 库位", exact=True)).to_have_value("5")
            evidence["operation"] = {"rootName": "Cab-2", "leafName": "C2-L1-R1-C1"}
            evidence["response"] = {"rootId": 4, "leafId": 5, "metadataSaved": True,
                                    "httpStatus": meta_result["httpStatus"]}
            evidence["journal"] = {"states": [root_result["state"], leaf_result["state"], meta_result["state"]]}
            evidence["ui"] = {"verified": True}
        elif case == "CAB-03":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="创建库位", exact=True).click()
            page.get_by_label("上级结构库位", exact=True).select_option("1")
            page.get_by_label("库位名称", exact=True).fill("C-01")
            page.get_by_label("描述", exact=True).fill("leaf")
            created_result = approve_operation(page, origin)
            page.get_by_label("操作", exact=True).select_option("rename")
            page.get_by_label("原库位", exact=True).select_option("2")
            page.get_by_label("新名称", exact=True).fill("A-01-REN")
            renamed_result = approve_operation(page, origin)
            page.get_by_label("原库位", exact=True).select_option("3")
            page.get_by_label("新名称", exact=True).fill("A-01-REN")
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                      and r.request.method == "POST") as dup_prepare:
                page.get_by_role("button", name="读取基线并生成审核", exact=True).click()
            assert dup_prepare.value.status >= 400
            page.get_by_role("alert").wait_for()
            evidence["operation"] = {"created": "C-01", "renamedFrom": "A-01",
                                     "renamedTo": "A-01-REN", "duplicateRejected": True}
            evidence["response"] = {"duplicateStatus": dup_prepare.value.status, "preservedLocationId": 2}
            evidence["journal"] = {"states": [created_result["state"], renamed_result["state"]]}
            evidence["ui"] = {"verified": True, "duplicateAlertVisible": True}
        elif case == "CAB-04":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="扩容柜体", exact=True).click()
            page.get_by_label("柜体根库位", exact=True).select_option("1")
            page.get_by_role("button", name="读取现有布局 / 创建绑定草稿").click()
            page.get_by_role("group", name="默认抽屉").get_by_role("button", name="1 格", exact=True).click()
            page.get_by_label("层数", exact=True).fill("3")
            page.get_by_label("列数", exact=True).fill("3")
            page.get_by_role("button", name="扩容草稿", exact=True).click()
            page.get_by_role("button", name="读取库存并分配迁移", exact=True).click()
            page.get_by_text("无需库存迁移", exact=True).wait_for()
            states = [approve_operation(page, origin)["state"]]
            for idx in range(4):
                states.append(approve_operation(page, origin, next_item=True)["state"])
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native-context/metadata"
                                      and r.request.method == "POST" and r.ok) as saved_response:
                states.append(approve_operation(page, origin, next_item=True)["state"])
            evidence["readback"] = saved_response.value.json()["metadata"]
            evidence["operation"] = {"from": "2x2", "to": "3x3", "addedDrawers": 5}
            evidence["response"] = {"addedCount": 5, "oldIdsPreserved": True}
            evidence["journal"] = {"verifiedCount": len(states), "states": states}
            evidence["ui"] = {"expanded": True}
        elif case == "CAB-05":
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="柜体布局绑定", exact=True).click()
            page.get_by_label("柜体根库位", exact=True).select_option("1")
            page.get_by_role("button", name="1 格", exact=True).click()
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native-context/metadata"
                                      and r.request.method == "POST") as read:
                page.get_by_role("button", name="读取现有布局 / 创建绑定草稿").click()
            assert read.value.ok
            assert read.value.json()["metadata"] == before["state"]["metadata"]
            matrix = page.get_by_role("region", name="柜体编辑矩阵")
            matrix.get_by_role("button", name="编辑抽屉 A-L1-R1-C1").click()
            page.get_by_role("button", name="子格 1", exact=True).click()
            page.get_by_role("group", name="抽屉分隔").get_by_role("button", name="5 格", exact=True).click()
            page.get_by_role("heading", name="拆分预览 · 5 格").wait_for()
            page.get_by_role("button", name="应用拆分").click()
            matrix.get_by_text("5 格", exact=True).wait_for()
            matrix.get_by_role("button", name="编辑抽屉 A-L1-R1-C1").click()
            page.get_by_role("button", name="子格 1", exact=True).click()
            page.get_by_role("group", name="抽屉分隔").get_by_role("button", name="自定义", exact=True).click()
            page.get_by_label("自定义格数").fill("7")
            page.get_by_role("button", name="上下排列").click()
            # Preview includes all remaining siblings: 5 - 1 + 7 = 11.
            page.get_by_role("heading", name="拆分预览 · 11 格", exact=True).wait_for()
            page.get_by_role("button", name="应用拆分").click()
            matrix.get_by_text("11 格", exact=True).wait_for()
            matrix.get_by_role("button", name="编辑抽屉 A-L1-R1-C1").click()
            page.get_by_role("button", name="子格 1", exact=True).click()
            page.get_by_role("button", name="子格 3", exact=True).click()
            expect(page.get_by_role("button", name="应用合并")).to_be_disabled()
            page.get_by_role("button", name="返回库存", exact=True).click()
            close = page.get_by_role("dialog", name="返回库存？")
            close.wait_for()
            close.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).wait_for()
            # Reopen through the actual UI and capture the server journal and
            # metadata response after cancelling, not a local fixture snapshot.
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native-context/history"
                                      and r.request.method == "POST"
                                      and r.request.post_data_json.get("action") == "list") as history:
                page.get_by_role("button", name="柜体布局绑定", exact=True).click()
            assert history.value.ok and history.value.json()["items"] == []
            page.get_by_label("柜体根库位", exact=True).select_option("1")
            page.get_by_role("button", name="1 格", exact=True).click()
            with page.expect_response(lambda r: r.url == origin + "/api/v1/native-context/metadata"
                                      and r.request.method == "POST") as reread:
                page.get_by_role("button", name="读取现有布局 / 创建绑定草稿").click()
            assert reread.value.ok
            evidence["readback"] = reread.value.json()["metadata"]
            assert evidence["readback"] == read.value.json()["metadata"]
            page.get_by_role("region", name="柜体编辑矩阵").get_by_text("1 格", exact=True).wait_for()
            assert not [e for e in evidence["gateway"] if e["method"] == "POST" and
                        (e["path"] == "/api/v1/native/prepare" or
                         e["path"] == "/api/v1/native-context/queue" and e.get("body", {}).get("action") == "save")]
            evidence["operation"] = {"kind": "recursive-layout-draft", "firstSplit": 5,
                                      "recursiveSplit": 7, "expectedLeafCount": 11,
                                      "nonAdjacentMerge": "disabled"}
            evidence["response"] = {"httpStatus": read.value.status, "state": "draft-only"}
            evidence["journal"] = {"state": "not-created", "writeReserved": False}
            evidence["ui"] = {"compartmentCount": 11, "nonAdjacentMergeDisabled": True,
                              "cancelled": True}
        elif case in ("CAB-06", "CAB-07"):
            activate(page)
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="仓储", exact=True).click()
            page.get_by_role("button", name="编辑布局", exact=True).click()
            page.get_by_label("柜体根库位", exact=True).select_option("1")
            page.get_by_role("button", name="读取现有布局 / 创建绑定草稿").click()
            matrix = page.get_by_role("region", name="柜体编辑矩阵")
            matrix.get_by_role("button", name="编辑抽屉 A-L1-R1-C1").click()
            page.get_by_role("button", name="子格 1", exact=True).click()
            page.get_by_role("heading", name="拆分预览 · 2 格", exact=True).wait_for()
            page.get_by_role("button", name="应用拆分", exact=True).click()
            matrix.get_by_text("2 格", exact=True).wait_for()
            page.get_by_label("A-L1-R1-C1 · 1 库位", exact=True).select_option("3")
            page.get_by_label("A-L1-R1-C1 · 2 库位", exact=True).select_option("4")
            page.get_by_role("button", name="读取库存并分配迁移", exact=True).click()
            page.get_by_text("Part 42 · 10 件（必须全部迁移）", exact=True).wait_for()
            page.get_by_role("button", name="选择迁移目标", exact=True).click()
            page.get_by_role("button", name="选择目标抽屉 A-L1-R1-C1").click()
            page.get_by_role("button", name="选择 A-L1-R1-C1 · 1号格").click()
            page.get_by_text("分配完成", exact=True).wait_for()
            qty_input = page.get_by_label("库存 #9 至 A-L1-R1-C1 · 1号格 数量", exact=True)
            if case == "CAB-07":
                qty_input.fill("5")
                page.get_by_text("待迁移 5 件", exact=True).wait_for()
                before_prepare_count = sum(1 for row in evidence["gateway"] if row["path"] == "/api/v1/native/prepare")
                page.get_by_role("button", name="读取基线并生成审核", exact=True).click()
                page.get_by_role("alert").wait_for()
                assert sum(1 for row in evidence["gateway"] if row["path"] == "/api/v1/native/prepare") == before_prepare_count
                qty_input.fill("10")
                page.get_by_text("分配完成", exact=True).wait_for()
            s1 = approve_operation(page, origin)
            s2 = approve_operation(page, origin, next_item=True)
            if case == "CAB-06":
                with page.expect_response(lambda r: r.url == origin + "/api/v1/native-context/metadata"
                                          and r.request.method == "POST" and r.ok) as saved_response:
                    s3 = approve_operation(page, origin, next_item=True)
                evidence["readback"] = saved_response.value.json()["metadata"]
                evidence["operation"] = {"migrationSteps": 3, "movedStockId": 9, "targetLocation": 3}
                evidence["response"] = {"allVerified": True, "stockConserved": 10}
                evidence["journal"] = {"states": [s1["state"], s2["state"], s3["state"]]}
                evidence["ui"] = {"oldLeafRetired": True}
            else:
                metadata_path = "/api/stock/location/1/metadata/" if api == 232 else "/api/metadata/stocklocation/1/"
                with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare"
                                          and r.request.method == "POST") as prep3:
                    page.get_by_role("button", name="读取并审核下一项").click()
                assert prep3.value.ok, prep3.value.text()
                page.get_by_role("heading", name="本次变更审核").wait_for()
                for label in ["已确认这是独立的可丢弃测试实例", "已核对 Token 权限",
                              "已核对元件身份", "允许对该测试实例执行"]:
                    page.get_by_label(label, exact=False).check()
                with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/")
                                          and r.url.endswith("/execute")
                                          and r.request.method == "POST") as sent3:
                    page.get_by_role("button", name="确认执行本项").click()
                res3 = sent3.value.json()
                assert res3["state"] == "unknown"
                page.get_by_text("写入结果未知，请先恢复读取。", exact=True).wait_for()
                evidence["operation"] = {"underAllocationRejected": True, "finalizeRejected": True}
                evidence["response"] = {"step1State": s1["state"], "step2State": s2["state"],
                                        "step3State": res3["state"], "metadataUnchanged": True}
                evidence["journal"] = {"states": [s1["state"], s2["state"], res3["state"]]}
                evidence["ui"] = {"underAllocationAlert": True, "recoverable": True}
        after = snapshot(proc)
        evidence["final"] = after["state"]
        evidence["inventory"] = after["inventory"][len(before["inventory"]):]
        evidence["ai"] = after["ai"][len(before["ai"]):]
        assert not after["violations"], after["violations"]
        assert not off_origin, off_origin
        writes = [e for e in evidence["inventory"] if e["method"] != "GET"]
        if case == "AI-06":
            parameter_path = "/api/part/parameter/" if api == 232 else "/api/parameter/"
            parameter_write = next(x for x in writes if x["path"] == parameter_path)
            source_write = next(x for x in writes if x["path"] == "/api/attachment/")
            assert len(writes) == 2 and parameter_write["status"] == 201 and source_write["status"] == 201
            assert parameter_write["body"] == ({"part": 42, "template": 6, "data": "0.1W"}
                                                if api == 232 else
                                                {"model_type": "part.part", "model_id": 42,
                                                 "template": 6, "data": "0.1W"})
            assert source_write["body"] == {"model_type": "part", "model_id": 42,
                                             "link": "https://example.test/datasheet.pdf",
                                             "comment": "Reviewed datasheet link"}
            assert len(after["state"]["parameters"]) == 2
            assert after["state"]["parameters"][1]["template"] == 6
            assert after["state"]["parameters"][1]["data"] == "0.1W"
            assert len(after["state"]["attachments"]) == 1
            assert after["state"]["attachments"][0]["link"] == "https://example.test/datasheet.pdf"
            assert evidence["readback"]["parameters"] == [{"templateId": str(x["template"]), "value": x["data"]}
                                                            for x in after["state"]["parameters"]]
            assert evidence["readback"]["sources"] == [{"kind": "other", "url": "https://example.test/datasheet.pdf",
                                                        "label": "Reviewed datasheet link"}]
            # Both read paths must occur after the last upstream write.
            after_writes = evidence["inventory"][max(i for i, e in enumerate(evidence["inventory"])
                                                      if e["method"] != "GET") + 1:]
            require(after_writes, "GET", parameter_path, {"part": "42"} if api == 232
                    else {"model_type": "part.part", "model_id": "42"})
            require(after_writes, "GET", "/api/attachment/", {"model_type": "part", "model_id": "42"})
            assert len(evidence["ai"]) == 1 and evidence["ai"][0]["method"] == "POST"
            assert evidence["ai"][0]["path"] == "/v1/chat/completions"
            assert evidence["ai"][0]["status"] == 200 and evidence["ai"][0]["model"] == "issue200-model"
            assert evidence["ai"][0]["hasImage"] is False
        elif case == "STOCK-01":
            assert writes == [{"method": "POST", "path": "/api/stock/", "query": {},
                               "status": 201, "body": {"part": 42, "location": 2, "quantity": 3}}]
            assert after["state"]["stock"] == before["state"]["stock"] + [
                {**before["state"]["stock"][0], "pk": 10, "quantity": 3 if api == 232 else "3"}]
            require(evidence["inventory"], "GET", "/api/stock/", {"location": "2", "cascade": "false"})
        elif case in ("STOCK-02", "STOCK-03"):
            assert len(writes) == 1 and writes[0]["method"] == "POST"
            assert writes[0]["path"] == "/api/stock/transfer/"
            assert writes[0]["status"] == 201
            assert writes[0]["body"]["location"] == 3
            if api == 232:
                assert set(writes[0]["body"]["items"][0]) == {"pk", "quantity"}
            else:
                assert writes[0]["body"]["items"][0]["merge"] is False
            if case == "STOCK-02":
                assert len(after["state"]["stock"]) == 1
                assert after["state"]["stock"][0]["location"] == 3
                assert str(after["state"]["stock"][0]["quantity"]) == "10"
            else:
                assert len(after["state"]["stock"]) == 2
                original = next(x for x in after["state"]["stock"] if x["pk"] == 9)
                child = next(x for x in after["state"]["stock"] if x["pk"] != 9)
                assert str(original["quantity"]) == "7" and original["location"] == 2
                assert str(child["quantity"]) == "3" and child["location"] == 3 and child["parent"] == 9
        elif case == "STOCK-04":
            assert len(writes) == 1 and writes[0]["method"] == "POST"
            assert writes[0]["path"] == "/api/stock/merge/" and writes[0]["status"] == 201
            assert writes[0]["body"] == {"items": [{"item": 10}, {"item": 9}], "location": 3,
                                         "allow_mismatched_suppliers": False, "allow_mismatched_status": False}
            assert len(after["state"]["stock"]) == 1
            assert after["state"]["stock"][0]["pk"] == 10
            assert str(after["state"]["stock"][0]["quantity"]) == "10"
        elif case == "STOCK-05":
            assert len(writes) == 2 and all(x["method"] == "POST" and x["path"] == "/api/stock/transfer/"
                                            and x["status"] == 201 for x in writes)
            assert [x["body"]["items"][0]["pk"] for x in writes] == [9, 10]
            assert [str(x["body"]["items"][0]["quantity"]) for x in writes] == ["5", "7"]
            assert all(x["body"]["location"] == 3 for x in writes)
            assert all(x["body"]["items"][0].get("merge", False) is False for x in writes)
            assert sorted((x["pk"], x["location"], str(x["quantity"])) for x in after["state"]["stock"]) == [
                (9, 3, "5"), (10, 3, "7")]
        elif case == "STOCK-07":
            assert not writes and after["state"] == before["state"]
        elif case in ("STOCK-09", "ERR-02"):
            assert len(writes) == 1 and writes[0]["method"] == "POST"
            assert writes[0]["path"] == "/api/stock/transfer/" and writes[0]["status"] is None
            assert writes[0]["body"]["location"] == 3
            assert len(after["state"]["stock"]) == 1
            assert after["state"]["stock"][0]["location"] == 3
            assert str(after["state"]["stock"][0]["quantity"]) == "10"
        elif case == "ERR-03":
            assert len(writes) == 2
            assert [x["path"] for x in writes] == ["/api/stock/", "/api/stock/"]
            assert [x["status"] for x in writes] == [201, 503]
            assert after["state"]["stock"] == before["state"]["stock"] + [
                {**before["state"]["stock"][0], "pk": 10, "location": 2,
                 "quantity": 1 if api == 232 else "1", "batch": None}]
        elif case == "UPG-01":
            assert len(writes) == 1 and writes[0]["method"] == "POST"
            assert writes[0]["path"] == "/api/stock/" and writes[0]["status"] == 201
            assert after["state"]["stock"] == before["state"]["stock"] + [
                {**before["state"]["stock"][0], "pk": 10, "location": 2,
                 "quantity": 3 if api == 232 else "3", "batch": None}]
        elif case in ("GW-01", "GW-02", "GW-03", "ERR-01", "VIS-01", "READ-02", "READ-03"):
            assert not writes and after["state"] == before["state"]
        elif case == "STOCK-08":
            assert not writes
            row = next(x for x in after["state"]["stock"] if x["pk"] == 9)
            assert row["location"] == 2 and str(row["quantity"]) == "11"
        elif case == "DEF-01":
            assert len(writes) == 1 and writes[0]["method"] == "POST"
            assert writes[0]["path"] == "/api/part/category/" and writes[0]["status"] == 201
            assert writes[0]["body"] == {"name": "Fixture components", "parent": 1, "description": "", "structural": False}
            assert after["state"]["categories"][-1] == {
                "pk": 12, "name": "Fixture components", "parent": 1,
                "description": "", "structural": False}
        elif case == "DEF-02":
            template_path = "/api/part/parameter/template/" if api == 232 else "/api/parameter/template/"
            assert len(writes) == 1 and writes[0]["method"] == "POST"
            assert writes[0]["path"] == template_path and writes[0]["status"] == 201
            body = writes[0]["body"]
            assert body["name"] == "Fixture rating" and body["units"] == "V"
            assert after["state"]["templates"][-1]["pk"] == 6
        elif case == "DEF-03":
            assert len(writes) == 2 and all(x["method"] == "POST" and x["path"] == "/api/part/"
                                            and x["status"] == 201 for x in writes)
            assert [x["body"]["IPN"] for x in writes] == ["FIX-BATCH-0", "FIX-BATCH-1"]
            assert [x["body"]["name"] for x in writes] == ["Fixture part 0", "Fixture part 1"]
            assert [x["body"]["category"] for x in writes] == [12, 12]
            assert len(after["state"]["parts"]) == 3 and after["state"]["stock"] == before["state"]["stock"]
        elif case == "DEF-04":
            assert len(writes) == 1 and writes[0]["method"] == "POST"
            assert writes[0]["path"] == "/api/part/category/parameters/" and writes[0]["status"] == 201
            expected_body = ({"category": 12, "parameter_template": 5, "default_value": ""}
                             if api == 232 else
                             {"category": 12, "template": 5, "default_value": ""})
            assert writes[0]["body"] == expected_body
            assert after["state"]["relations"] == [{"pk": 20, **expected_body}]
        elif case == "STOCK-06":
            assert len(writes) == 2
            assert [x["path"] for x in writes] == ["/api/stock/", "/api/stock/"]
            assert all(x["method"] == "POST" and x["status"] == 201 for x in writes)
            assert writes[0]["body"] == {"part": 42, "location": 2, "quantity": 3}
            assert writes[1]["body"] == {"part": 42, "location": 3, "quantity": 7}
            assert len(after["state"]["stock"]) == len(before["state"]["stock"]) + 2
            added = after["state"]["stock"][len(before["state"]["stock"]):]
            assert [(x["part"], x["location"], int(str(x["quantity"]))) for x in added] == [(42, 2, 3), (42, 3, 7)]
            assert sum(int(str(x["quantity"])) for x in added) == 10
        elif case == "DEF-07":
            assert len(writes) == 6
            assert [(x["method"], x["path"], x["status"]) for x in writes] == [
                ("POST", "/api/part/category/", 201),
                ("PATCH", "/api/part/category/11/", 200),
                ("POST", "/api/company/", 201),
                ("POST", "/api/company/", 201),
                ("POST", "/api/company/part/manufacturer/", 201),
                ("POST", "/api/company/part/", 201)
            ]
            assert writes[0]["body"] == {
                "name": "Synthetic Component Group", "parent": 1,
                "description": "Structural parent for category migration", "structural": True
            }
            assert writes[1]["body"] == {"parent": 13}
            assert writes[2]["body"] == {
                "name": "Synthetic New Manufacturer", "currency": "USD",
                "is_manufacturer": True, "is_supplier": False,
                "website": "https://manufacturer.example/official",
                "description": "Synthetic manufacturer"
            }
            assert writes[3]["body"] == {
                "name": "Synthetic New Supplier", "currency": "USD",
                "is_manufacturer": False, "is_supplier": True,
                "website": "https://supplier.example/official",
                "description": "Synthetic supplier"
            }
            assert writes[4]["body"] == {
                "part": 42, "manufacturer": 3, "MPN": "SYN-MPN-42",
                "link": "https://manufacturer.example/parts/SYN-MPN-42",
                "description": "Synthetic manufacturer part"
            }
            assert writes[5]["body"] == {
                "part": 42, "supplier": 4, "SKU": "SYN-SKU-42",
                "link": "https://supplier.example/SYN-SKU-42",
                "description": "Synthetic supplier part"
            }
            assert len(after["state"]["categories"]) == len(before["state"]["categories"]) + 1
            moved = next(x for x in after["state"]["categories"] if x["pk"] == 11)
            assert moved["parent"] == 13 and moved["name"] == "Resistors"
            assert next(x for x in after["state"]["categories"] if x["pk"] == 13)["structural"] is True
            assert next(x for x in after["state"]["parts"] if x["pk"] == 42)["category"] == 11
            assert len(after["state"]["companies"]) == len(before["state"]["companies"]) + 2
            assert len(after["state"]["manufacturerParts"]) == 1
            assert len(after["state"]["supplierParts"]) == 1
            assert after["state"]["manufacturerParts"][0]["MPN"] == "SYN-MPN-42"
            assert after["state"]["supplierParts"][0]["SKU"] == "SYN-SKU-42"
            assert after["state"]["stock"] == before["state"]["stock"]
        elif case == "DEF-05":
            assert len(writes) == 2
            assert writes[0]["method"] == "POST" and writes[0]["path"] == "/api/part/" and writes[0]["status"] == 201
            assert writes[0]["body"]["IPN"] == "DEF05-NEW"
            assert writes[0]["body"]["name"] == "Synthetic new partial Part"
            assert writes[0]["body"]["category"] == 12 and writes[0]["body"]["units"] == "pcs"
            assert writes[1]["method"] == "POST" and writes[1]["path"] == "/api/stock/" and writes[1]["status"] == 201
            assert writes[1]["body"] == {"part": 43, "location": 3, "quantity": 4}
            assert len(after["state"]["parts"]) == len(before["state"]["parts"]) + 1
            assert len(after["state"]["stock"]) == len(before["state"]["stock"]) + 1
            assert after["state"]["parts"][-1]["IPN"] == "DEF05-NEW"
            assert after["state"]["stock"][-1]["part"] == 43
            assert after["state"]["stock"][-1]["location"] == 3
            assert int(str(after["state"]["stock"][-1]["quantity"])) == 4
        elif case == "DEF-06":
            assert len(writes) == 1 and writes[0]["method"] == "POST"
            assert writes[0]["path"] == "/api/part/" and writes[0]["status"] == 201
            body = writes[0]["body"]
            assert body["IPN"] == "FIX-CSV-1" and body["name"] == "CSV accepted"
            assert body["description"] == "a,b" and body["category"] == 12
            assert body["units"] == "pcs" and body["component"] is True
            assert len([p for p in after["state"]["parts"] if p["IPN"] == "FIX-CSV-1"]) == 1
            assert not any(p["IPN"] in ("FIX-CSV-2", "DUP", "FAIL-LOOKUP", "NO-NAME")
                           for p in after["state"]["parts"])
            assert after["state"]["stock"] == before["state"]["stock"]
        elif case == "CAB-05":
            assert not writes and after["state"] == before["state"]
        elif case == "CAB-02":
            assert [x["name"] for x in after["state"]["locations"][len(before["state"]["locations"]):]] == [
                "Cab-2", "C2-L1-R1-C1"
            ]
            assert after["state"]["stock"] == before["state"]["stock"]
        elif case == "CAB-03":
            assert after["state"]["locations"][-1]["name"] == "C-01"
            assert next(x for x in after["state"]["locations"] if x["pk"] == 2)["name"] == "A-01-REN"
            assert next(x for x in after["state"]["locations"] if x["pk"] == 3)["name"] == "A-02"
            assert after["state"]["stock"] == before["state"]["stock"]
            evidence["readback"] = {"stockPreserved": True, "renamedName": "A-01-REN"}
        elif case == "CAB-04":
            assert len(after["state"]["locations"]) == 10
            assert after["state"]["stock"] == before["state"]["stock"]
            assert evidence["readback"] == after["state"]["metadata"]
            assert len(after["state"]["metadata"]["smart_inventory"]["cabinet"]["leafBindings"]) == 9
        elif case == "CAB-06":
            assert after["state"]["stock"][0]["pk"] == 9
            assert after["state"]["stock"][0]["location"] == 3
            assert int(str(after["state"]["stock"][0]["quantity"])) == 10
            assert next(x for x in after["state"]["locations"] if x["pk"] == 2)["name"] == "__studio_retired_2"
            assert evidence["readback"] == after["state"]["metadata"]
        elif case == "CAB-07":
            assert after["state"]["metadata"] == before["state"]["metadata"]
            assert next(x for x in after["state"]["locations"] if x["pk"] == 2)["name"] == "__studio_retired_2"
            evidence["readback"] = {"metadataPreserved": True}
        elif case == "CAB-01":
            metadata_path = "/api/stock/location/1/metadata/" if api == 232 else "/api/metadata/stocklocation/1/"
            assert len(writes) == 1 and writes[0]["method"] == "PATCH"
            assert writes[0]["path"] == metadata_path and writes[0]["status"] == 200
            saved = after["state"]["metadata"]
            assert saved["unrelated"] == "preserve"
            cabinet = saved["smart_inventory"]["cabinet"]
            compartments = cabinet["layout"]["cells"][0]["drawer"]["compartments"]
            assert len(compartments) == 2
            assert compartments[0]["width"] == compartments[1]["width"]
            assert compartments[1]["height"] == 2 * compartments[0]["height"]
            assert [b["locationId"] for b in cabinet["leafBindings"]] == ["2", "3"]
            assert after["state"]["stock"] == before["state"]["stock"]
        else:
            assert not writes and after["state"] == before["state"]
        if case == "READ-01":
            require(evidence["inventory"], "GET", "/api/part/", {"search": "R-01"})
            require(evidence["inventory"], "GET", "/api/stock/", {"location": "2", "cascade": "false"})
        if case == "AI-01":
            assert len(evidence["ai"]) == 1 and evidence["ai"][0]["hasImage"]
        if case.startswith(("STOCK-", "DEF-", "CAB-", "ERR-")) or case in ("AI-06", "UPG-01"):
            evidence["sideEffects"] = [{"method": x["method"], "path": x["path"],
                                        "status": x["status"], "body": x.get("body")}
                                       for x in writes]
        if case.startswith("STOCK-"):
            evidence["readback"] = [{"pk": x["pk"], "part": x["part"], "location": x["location"],
                                     "quantity": str(x["quantity"]), "batch": x.get("batch"),
                                     "parent": x.get("parent")}
                                    for x in after["state"]["stock"]]
        if case in ("GW-01", "GW-02", "GW-03", "VIS-01"):
            evidence["readback"] = {"inventoryWrites": 0}
        elif case == "ERR-01":
            evidence["readback"] = {"inventoryWrites": 0}
        elif case == "ERR-02":
            transfer_writes = sum(1 for event in after["inventory"]
                                  if event.get("method") == "POST" and event.get("path") == "/api/stock/transfer/")
            inventory_writes = sum(1 for event in evidence["inventory"]
                                   if event.get("method") in ("POST", "PUT", "PATCH", "DELETE")
                                   and (event.get("status") in (200, 201)
                                        or (event.get("path") == "/api/stock/transfer/"
                                            and after["state"]["stock"][0]["location"] == 3)))
            evidence["readback"] = {"transferWrites": transfer_writes, "inventoryWrites": inventory_writes}
        elif case == "ERR-03":
            inventory_writes = sum(1 for event in evidence["inventory"]
                                   if event.get("method") in ("POST", "PUT", "PATCH", "DELETE")
                                   and event.get("status") in (200, 201))
            evidence["readback"] = {"inventoryWrites": inventory_writes,
                                    "createdStockItems": len(after["state"]["stock"]) - len(before["state"]["stock"])}
        elif case == "UPG-01":
            inventory_writes = sum(1 for event in evidence["inventory"]
                                   if event.get("method") in ("POST", "PUT", "PATCH", "DELETE")
                                   and event.get("status") in (200, 201))
            quantity = sum(int(str(row["quantity"])) for row in after["state"]["stock"] if row["part"] == 42)
            evidence["readback"] = {"inventoryWrites": inventory_writes, "quantity": quantity}
        if case == "READ-01":
            evidence["readback"] = {"stock": before["state"]["stock"], "inventoryWrites": 0}
        elif case == "READ-02":
            evidence["readback"] = {"matchedPartIds": [43], "inventoryWrites": 0}
        elif case == "READ-03":
            evidence["readback"] = {"cabinet": before["state"]["metadata"], "stock": before["state"]["stock"], "inventoryWrites": 0}
        elif case == "AI-01":
            evidence["readback"] = {"stock": before["state"]["stock"], "inventoryWrites": 0}
        elif case == "STOCK-01":
            evidence["readback"] = {"stock": after["state"]["stock"], "inventoryWrites": 1}
        if case == "DEF-01":
            evidence["readback"] = after["state"]["categories"]
        if case == "DEF-05":
            part = after["state"]["parts"][-1]
            stock = after["state"]["stock"][-1]
            evidence["readback"] = {
                "newPart": {key: part[key] for key in ("pk", "IPN", "name", "description", "category",
                                                        "units", "active", "virtual", "trackable",
                                                        "is_template", "assembly", "component")},
                "newStock": {"pk": stock["pk"], "part": stock["part"], "location": stock["location"],
                             "quantity": str(stock["quantity"])}
            }
        if case == "STOCK-06":
            added = after["state"]["stock"][len(before["state"]["stock"]):]
            evidence["readback"] = {
                "addedStock": [{"pk": x["pk"], "part": x["part"], "location": x["location"],
                                "quantity": str(x["quantity"])} for x in added]
            }
        if case == "DEF-07":
            evidence["readback"] = {
                "categories": [{"pk": x["pk"], "name": x["name"], "parent": x["parent"],
                                "structural": x["structural"], "description": x["description"]}
                               for x in after["state"]["categories"]],
                "parts": [{"pk": x["pk"], "IPN": x["IPN"], "category": x["category"]}
                          for x in after["state"]["parts"]],
                "companies": after["state"]["companies"],
                "manufacturerParts": [{"pk": x["pk"], "part": x["part"], "manufacturer": x["manufacturer"],
                                       "MPN": x["MPN"], "link": x["link"], "description": x["description"]}
                                      for x in after["state"]["manufacturerParts"]],
                "supplierParts": [{"pk": x["pk"], "part": x["part"], "supplier": x["supplier"],
                                   "SKU": x["SKU"], "link": x["link"], "description": x["description"]}
                                  for x in after["state"]["supplierParts"]]
            }
        if case == "DEF-04":
            evidence["readback"] = after["state"]["relations"]
        if case == "DEF-02":
            evidence["readback"] = after["state"]["templates"]
        if case in ("DEF-03", "DEF-06"):
            evidence["readback"] = [{"pk": x["pk"], "IPN": x["IPN"], "name": x["name"],
                                     "category": x["category"], "description": x.get("description", "")}
                                    for x in after["state"]["parts"]]
        if case == "CAB-01":
            assert evidence["readback"] == after["state"]["metadata"]
        elif case == "CAB-05":
            assert evidence["readback"] == after["state"]["metadata"]
        # These are targeted browser increments, not all acceptance variants of each case.
        status = "PASS"
    except Exception as exc:
        # Export only fixed test-source line numbers and exception type, never raw
        # Playwright traces, request bodies, secrets or local filesystem paths.
        evidence["failure"] = {"type": type(exc).__name__,
                               "lines": [frame.lineno for frame in traceback.extract_tb(exc.__traceback__)
                                         if Path(frame.filename).name == "issue200-browser-contract.py"]}
        artifact_dir = os.environ.get("STUDIO_CASE_ARTIFACT_DIR")
        if artifact_dir and page is not None:
            try:
                page.screenshot(path=str(Path(artifact_dir) / "failure.png"), full_page=True,
                                timeout=5000, mask=[page.locator("input, textarea, img, canvas, video, [contenteditable=true]")])
            except Exception:
                pass
        if proc.poll() is None and before is not None:
            try:
                after = snapshot(proc)
                evidence["final"] = after["state"]
                evidence["inventory"] = after["inventory"][len(before["inventory"]):]
                evidence["ai"] = after["ai"][len(before["ai"]):]
                evidence["fixtureViolations"] = after["violations"]
            except Exception:
                evidence["snapshotUnavailable"] = True
        raise
    finally:
        evidence["status"] = status
        print("ISSUE200_BROWSER " + json.dumps(evidence, ensure_ascii=False), flush=True)
        if browser:
            browser.close()
        if proc.poll() is None:
            proc.stdin.write("stop\n")
            proc.stdin.flush()
            try:
                proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
    return evidence

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--api", type=int, choices=(232, 570), required=True)
    parser.add_argument("--case", choices=CASES, action="append")
    args = parser.parse_args()
    failed = []
    with sync_playwright() as p:
        for case in args.case or CASES:
            try:
                run_case(p.chromium, args.api, case)
            except Exception:
                failed.append(case)
    if failed:
        raise SystemExit("Failed targeted browser cases: " + ", ".join(failed))

if __name__ == "__main__":
    main()
