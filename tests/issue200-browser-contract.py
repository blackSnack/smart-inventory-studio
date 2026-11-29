"""Issue #200 targeted actual PWA + HTTPS + stateful upstream checks.
Run after build:core and web build:gateway, with existing Playwright Chromium.
No route mocks, real credentials, global TLS bypass, or host environment changes.
"""
import argparse
import os
import json
import re
import ssl
import subprocess
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from photo_intake_fixture import label_png

ROOT = Path(__file__).resolve().parents[1]
CASES = ("READ-01", "AI-01", "STOCK-01")

def snapshot(proc):
    proc.stdin.write("snapshot\n")
    proc.stdin.flush()
    line = proc.stdout.readline()
    assert line, "fixture host exited before snapshot"
    return json.loads(line)

def configure(page, provider, url, secret):
    panel = page.get_by_role("heading", name=provider, exact=True).locator("..").locator("..")
    panel.get_by_role("button", name="配置连接").click()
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

def run_case(chromium, api, case):
    proc = subprocess.Popen(["node", str(ROOT / "tests/issue200-browser-host.mjs"), str(api)],
                            cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            text=True, encoding="utf-8")
    browser = None
    before = None
    page = None
    status = "FAIL"
    evidence = {"caseId": case, "apiVersion": api, "layer": "browser-https",
                "gateway": [], "initial": None, "final": None}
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
        if case == "READ-01":
            page.get_by_role("button", name="仓储", exact=True).click()
            assert page.get_by_role("button", name="库存转移 / 拆分", exact=True).is_disabled()
            page.get_by_role("button", name="A-01 (2) 查看库存").click()
            dialog = page.get_by_role("dialog", name="库位库存详情")
            dialog.get_by_text("库存 #9 · 10 件", exact=True).wait_for()
            assert dialog.get_by_role("button", name="移库 / 拆分").is_disabled()
            dialog.get_by_role("button", name="关闭").click()
            page.get_by_role("button", name="首页", exact=True).click()
            page.get_by_label("全局库存搜索").fill("R-01")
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
            evidence["response"] = {"requiresReview": draft["requiresReview"], "writeEnabled": draft["writeEnabled"], "quantity": draft["evidence"]["quantity"]}
            evidence["ui"] = {"draftVisible": True, "reviewUnchecked": True}
        elif case == "STOCK-01":
            activate(page)
            page.get_by_label("查找真实元件").fill("R-01")
            page.get_by_role("button", name="搜索", exact=True).click()
            page.get_by_label("元件", exact=True).select_option("42")
            page.get_by_label("总入库数量").fill("3")
            page.get_by_label("库位", exact=True).select_option("2")
            page.get_by_label("数量", exact=True).fill("3")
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
            page.get_by_text("本项已读回验证。", exact=True).wait_for()
            prepares = require(evidence["gateway"], "POST", "/api/v1/native/prepare", status=201)
            assert prepares[0]["body"]["input"]["payload"]["partId"] == "42"
            execute = require(evidence["gateway"], "POST", "/api/v1/native/[^/]+/execute")
            assert len(execute) == 1 and execute[0]["body"]["approval"]["writeAuthorized"] is True
            require(evidence["gateway"], "POST", "/api/v1/native-context/queue")
            page.get_by_role("button", name="返回库存", exact=True).click()
            page.get_by_role("button", name="首页", exact=True).click()
            page.get_by_label("全局库存搜索").fill("R-01")
            page.get_by_role("button", name="搜索", exact=True).click()
            page.get_by_text("13 件", exact=True).wait_for()
            evidence["operation"] = {"part": 42, "location": 2, "quantity": 3}
            evidence["response"] = {"journalState": result["state"], "operationStatus": result["result"]["status"]}
            evidence["ui"] = {"reviewVisible": True, "executeInitiallyDisabled": True, "verifiedNotice": True, "refreshedQuantity": 13}
        after = snapshot(proc)
        evidence["final"] = after["state"]
        evidence["inventory"] = after["inventory"][len(before["inventory"]):]
        evidence["ai"] = after["ai"][len(before["ai"]):]
        assert not after["violations"], after["violations"]
        assert not off_origin, off_origin
        writes = [e for e in evidence["inventory"] if e["method"] != "GET"]
        if case == "STOCK-01":
            assert writes == [{"method": "POST", "path": "/api/stock/", "query": {},
                               "status": 201, "body": {"part": 42, "location": 2, "quantity": 3}}]
            assert after["state"]["stock"] == before["state"]["stock"] + [
                {**before["state"]["stock"][0], "pk": 10, "quantity": 3 if api == 232 else "3"}]
            require(evidence["inventory"], "GET", "/api/stock/", {"location": "2", "cascade": "false"})
        else:
            assert not writes and after["state"] == before["state"]
        if case == "READ-01":
            require(evidence["inventory"], "GET", "/api/part/", {"search": "R-01"})
            require(evidence["inventory"], "GET", "/api/stock/", {"location": "2", "cascade": "false"})
        if case == "AI-01":
            assert len(evidence["ai"]) == 1 and evidence["ai"][0]["hasImage"]
        evidence["readback"] = {"stock": after["state"]["stock"], "inventoryWrites": len(writes)}
        # These are targeted browser increments, not all acceptance variants of each case.
        status = "PASS"
    except Exception as exc:
        if page is not None and os.environ.get("STUDIO_CASE_FAILURE_SCREENSHOT"):
            try:
                page.screenshot(path=os.environ["STUDIO_CASE_FAILURE_SCREENSHOT"],
                                full_page=True, timeout=5000,
                                mask=[page.locator("input, textarea, img, canvas, video, [contenteditable=true]")])
            except Exception:
                pass
        evidence["failure"] = type(exc).__name__ + ": " + str(exc)[:1000]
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
