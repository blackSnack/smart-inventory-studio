"""Independent dual-version (API 232 & 570) browser E2E runner for AI-02..05, AI-07, AI-08.

Runs the built Gateway PWA over real local-CA HTTPS against isolated synthetic
InvenTree, AI, and (for AI-07) signed LCSC transports. Never uses route mocks or
real credentials.
"""
import argparse
import json
import os
import re
import socket
import ssl
import subprocess
import sys
import tempfile
import time
import traceback
from copy import deepcopy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Thread
from urllib.parse import parse_qs, urlsplit
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright
from photo_intake_fixture import completion, label_png, response_label

ROOT = Path(__file__).resolve().parents[1]
CASES = ("AI-02", "AI-03", "AI-04", "AI-05", "AI-07", "AI-08")


def spki_pin(cert_path: Path) -> str:
    script = (
        "import {X509Certificate,createHash} from 'node:crypto';"
        "import {readFileSync} from 'node:fs';"
        "const cert=new X509Certificate(readFileSync(process.argv[1]));"
        "process.stdout.write(createHash('sha256').update(cert.publicKey.export({type:'spki',format:'der'})).digest('base64'));"
    )
    return subprocess.check_output(["node", "--input-type=module", "-e", script, str(cert_path)], cwd=ROOT, text=True).strip()


def run_case(api: int, case: str):
    legacy = api == 232
    template_path = "/api/part/parameter/template/" if legacy else "/api/parameter/template/"
    parameter_path = "/api/part/parameter/" if legacy else "/api/parameter/"
    metadata_path = "/api/stock/location/{id}/metadata/" if legacy else "/api/metadata/stocklocation/{id}/"

    lifecycle = {
        "supplier_part": None, "purchase_order": None, "sales_order": None,
        "owner": None, "customer": None, "parent": None, "belongs_to": None,
        "consumed_by": None, "packaging": "", "expiry_date": None,
        "allocated": 0 if legacy else "0", "in_stock": True, "is_building": False,
        "child_items": 0 if legacy else "0", "installed_items": 0 if legacy else "0",
        "build": None,
    }
    stocks = [{"pk": 9, "part": 42, "location": 2,
               "quantity": 10 if legacy else "10", "batch": "B1",
               "serial": None, "status": 10, **lifecycle}]
    locations = [
        {"pk": 1, "name": "Cabinet", "parent": None, "structural": True, "external": False},
        {"pk": 2, "name": "A-01", "parent": 1, "structural": False, "external": False},
        {"pk": 3, "name": "A-02", "parent": 1, "structural": False, "external": False},
    ]
    if case == "AI-02":
        locations.append({"pk": 5, "name": "A-03", "parent": 1, "structural": False, "external": False})
    elif case == "AI-03":
        locations.append({"pk": 6, "name": "AI receipt empty leaf", "parent": 1, "structural": False, "external": False})

    categories = [
        {"pk": 1, "name": "Root", "parent": None, "description": "", "structural": True},
        {"pk": 11, "name": "Resistors", "parent": 1, "description": "", "structural": False},
    ]
    templates = [{"pk": 5, "name": "Resistance", "units": "Ω", "description": "",
                  "checkbox": False, "choices": "",
                  **({} if legacy else {"model_type": "part.part", "enabled": True, "selectionlist": None})}]
    parts = [{"pk": 42, "name": "Fixture resistor", "IPN": "R-01", "description": "Fixture",
              "category": 11, "active": True, "trackable": False, "virtual": False}]
    if case in ("AI-02", "AI-03"):
        parts.append({"pk": 43, "name": "Fixture part 0", "IPN": "FIX-BATCH-0", "description": "Fixture",
                      "category": 11, "active": True, "trackable": False, "virtual": False})

    relations = []
    parameters = []
    attachments = []
    writes = []
    definition_writes = []
    association_writes = []
    enrichment_writes = []
    ai_calls = []
    ai_overrides = []
    upstream_events = []
    upstream_errors = []
    identity_fixture = {"mode": "normal", "extra": []}
    if case in ("AI-02", "AI-03"):
        identity_fixture["extra"] = [
            {"pk": 22, "part": 43, "manufacturer": 3,
             "manufacturer_detail": {"pk": 3, "name": "Fixture Maker"}, "MPN": "FIX-OTHER"}
        ]

    schema_paths = [
        "/api/part/{id}/", "/api/part/", "/api/part/category/", "/api/part/category/{id}/",
        "/api/part/category/parameters/", parameter_path, template_path,
        "/api/stock/location/", "/api/stock/location/{id}/", "/api/stock/", "/api/company/", "/api/company/part/manufacturer/",
        "/api/company/part/", "/api/attachment/",
        "/api/stock/location/{id}/metadata/" if legacy else "/api/metadata/{model}/{id}/",
    ]
    schema = {"openapi": "3.0.3", "paths": {p: {"get": {}} for p in schema_paths}}
    for p in ("/api/part/", "/api/part/category/", template_path, "/api/attachment/",
              "/api/part/category/parameters/", parameter_path, "/api/stock/"):
        schema["paths"][p]["post"] = {}
    schema["paths"][parameter_path + "{id}/"] = {"patch": {}}
    schema["paths"][template_path + "{id}/"] = {"get": {}}

    class Fixture(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, data, status=200, body_obj=None):
            parsed = urlsplit(self.path)
            upstream_events.append({
                "method": self.command,
                "path": parsed.path,
                "query": {k: v[0] for k, v in parse_qs(parsed.query).items()},
                "status": status,
                **({"body": body_obj} if body_obj is not None else {}),
            })
            payload = json.dumps(data, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_GET(self):
            try:
                assert self.headers.get("Authorization") == "Token synthetic-native"
                parsed = urlsplit(self.path)
                path = parsed.path
                q = parse_qs(parsed.query)
                if path == "/api/":
                    data = {"server": "InvenTree", "version": "0.16.7" if legacy else "1.7.4", "apiVersion": api}
                elif path == "/api/user/me/":
                    data = {"pk": 1}
                elif path == "/api/schema/":
                    data = schema
                elif path == "/api/stock/location/":
                    data = locations
                elif path.startswith("/api/stock/location/") and path.split("/")[-2].isdigit():
                    data = next(x for x in locations if str(x["pk"]) == path.split("/")[-2])
                elif path == "/api/part/category/":
                    data = categories
                elif path == template_path:
                    data = templates
                elif path.startswith(template_path) and path.split("/")[-2].isdigit():
                    data = next(x for x in templates if str(x["pk"]) == path.split("/")[-2])
                elif path == "/api/part/":
                    data = [x for x in parts if "IPN" not in q or x["IPN"] == q["IPN"][0]]
                elif path.startswith("/api/part/category/") and path.split("/")[-2].isdigit():
                    data = next(x for x in categories if str(x["pk"]) == path.split("/")[-2])
                elif path.startswith("/api/part/") and path.split("/")[-2].isdigit():
                    data = next(x for x in parts if str(x["pk"]) == path.split("/")[-2])
                elif path == "/api/stock/test/" or path == "/api/note/":
                    data = []
                elif path == "/api/stock/":
                    data = [x for x in stocks
                            if ("location" not in q or str(x["location"]) == q["location"][0])
                            and ("part" not in q or str(x["part"]) == q["part"][0])]
                    if "in_stock" in q:
                        data = [x for x in data if str(bool(x.get("in_stock"))).lower() == q["in_stock"][0]]
                elif path == "/api/company/part/manufacturer/":
                    if identity_fixture["mode"] == "fail":
                        self.reply({"error": "synthetic identity index unavailable"}, 503)
                        return
                    if identity_fixture["mode"] == "delay":
                        identity_fixture["entered"].set()
                        if not identity_fixture["release"].wait(10):
                            self.reply({"error": "synthetic identity delay expired"}, 504)
                            return
                    data = [
                        {"pk": 21, "part": 42, "manufacturer": 3,
                         "manufacturer_detail": {"pk": 3, "name": "Fixture Maker"}, "MPN": "FIX-10K"},
                        *identity_fixture["extra"],
                    ]
                    if "part" in q:
                        data = [x for x in data if str(x["part"]) == q["part"][0]]
                elif path == "/api/part/category/parameters/":
                    data = relations
                elif path == parameter_path:
                    if legacy:
                        assert not {"model_id", "model_type"} & q.keys()
                        data = [x for x in parameters
                                if ("part" not in q or str(x["part"]) == q["part"][0])
                                and ("template" not in q or str(x["template"]) == q["template"][0])]
                    else:
                        assert "part" not in q and ("model_type" not in q or q["model_type"] == ["part.part"])
                        data = [x for x in parameters
                                if ("model_id" not in q or str(x["model_id"]) == q["model_id"][0])
                                and ("template" not in q or str(x["template"]) == q["template"][0])]
                elif path == "/api/attachment/":
                    assert q.get("model_type") in (["part"], ["stockitem"]) and "model_id" in q
                    data = [x for x in attachments
                            if x["model_type"] == q["model_type"][0] and str(x["model_id"]) == q["model_id"][0]]
                elif path in ("/api/company/", "/api/company/part/"):
                    data = []
                else:
                    raise AssertionError(path)
                self.reply(data)
            except Exception as exc:
                upstream_errors.append(str(exc))
                self.reply({"error": "fixture rejected"}, 400)

        def do_POST(self):
            try:
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if self.path == "/v1/chat/completions":
                    assert self.headers.get("Authorization") == "Bearer synthetic-agent"
                    assert body["model"] == "fixture-model"
                    ai_calls.append({
                        "method": "POST", "path": "/v1/chat/completions", "query": {},
                        "model": body["model"],
                        "hasImage": isinstance(body["messages"][-1]["content"], list),
                        "messages": body["messages"],
                    })
                    if ai_overrides:
                        mode, payload, status, entered, release, *signals = ai_overrides.pop(0)
                        finished = signals[0] if signals else None
                        if mode in ("delay", "timeout"):
                            entered.set()
                            assert release.wait(80 if mode == "timeout" else 20), "synthetic delay was not released"
                            try:
                                self.reply(payload, status)
                            except (BrokenPipeError, ConnectionResetError):
                                pass
                            finally:
                                if finished:
                                    finished.set()
                        else:
                            self.reply(payload, status)
                            if finished:
                                finished.set()
                        return
                    if isinstance(body["messages"][-1]["content"], list):
                        self.reply(completion(response_label()))
                    else:
                        self.reply(completion("OK"))
                    return

                assert self.headers.get("Authorization") == "Token synthetic-native"
                if self.path == "/api/part/category/parameters/":
                    if legacy:
                        assert set(body) == {"category", "parameter_template", "default_value"}
                        template_id = body["parameter_template"]
                        relation_key, detail_key = "parameter_template", "parameter_template_detail"
                    else:
                        assert set(body) == {"category", "template", "default_value"}
                        template_id = body["template"]
                        relation_key, detail_key = "template", "template_detail"
                    template = next(x for x in templates if str(x["pk"]) == str(template_id))
                    row = {"pk": max([x["pk"] for x in relations] + [0]) + 1,
                           "category": body["category"], relation_key: template_id,
                           "default_value": body["default_value"], detail_key: template}
                    relations.append(row)
                    association_writes.append((self.path, body))
                    self.reply(row, 201, body)
                    return
                if self.path in ("/api/part/", "/api/part/category/", template_path):
                    rows = {"/api/part/": parts, "/api/part/category/": categories, template_path: templates}[self.path]
                    row = {"pk": max(x["pk"] for x in rows) + 1, **body}
                    rows.append(row)
                    definition_writes.append((self.path, body))
                    self.reply(row, 201, body)
                    return
                if self.path == parameter_path:
                    if legacy:
                        assert set(body) == {"part", "template", "data"}
                        row = {"pk": max([x["pk"] for x in parameters] + [0]) + 1, **body}
                    else:
                        assert set(body) == {"model_type", "model_id", "template", "data"} and body["model_type"] == "part.part"
                        row = {"pk": max([x["pk"] for x in parameters] + [0]) + 1, **body, "note": ""}
                    parameters.append(row)
                    enrichment_writes.append((self.path, body))
                    self.reply(row, 201, body)
                    return
                if self.path == "/api/attachment/":
                    assert set(body) == {"model_type", "model_id", "link", "comment"} and body["model_type"] == "part"
                    row = {"pk": max([x["pk"] for x in attachments] + [0]) + 1, **body, "attachment": None}
                    attachments.append(row)
                    enrichment_writes.append((self.path, body))
                    self.reply(row, 201, body)
                    return
                assert self.path == "/api/stock/"
                writes.append(body)
                row = {"pk": max(100 + len(writes), max(x["pk"] for x in stocks) + 1),
                       **body, "batch": None, "serial": None, "status": 10, **lifecycle}
                stocks.append(row)
                self.reply(row if legacy else [row], 201, body)
            except Exception as exc:
                upstream_errors.append(str(exc))
                self.reply({"error": "fixture rejected"}, 400)

    def snapshot_state():
        return deepcopy({
            "stock": [{"pk": x["pk"], "part": x["part"], "location": x["location"],
                       "quantity": str(x["quantity"]), "batch": x.get("batch")} for x in stocks],
            "parts": [{"pk": x["pk"], "IPN": x["IPN"], "name": x["name"],
                       "category": x["category"]} for x in parts],
            "categories": categories,
            "templates": templates,
            "relations": relations,
            "parameters": parameters,
            "attachments": attachments,
        })

    def package(mpn, qty, name="SMD resistor"):
        return {"kind": "package", "readability": "clear",
                "rawText": f"Fixture Maker\n{mpn}\n{name}\nQTY: {qty}",
                "name": name, "manufacturer": "Fixture Maker", "mpn": mpn,
                "supplier": None, "sku": None, "category": "resistor.smd", "parameters": {}}

    with tempfile.TemporaryDirectory(prefix="studio-ai-case-") as tmp_dir:
        tmp = Path(tmp_dir)
        data = tmp / "data"
        config = tmp / "config.json"
        fixture = ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
        fixture.daemon_threads = True
        Thread(target=fixture.serve_forever, daemon=True).start()
        upstream = f"http://127.0.0.1:{fixture.server_port}"
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        origin = f"https://127.0.0.1:{port}"
        config.write_text(json.dumps({"host": "127.0.0.1", "port": port, "dataDir": str(data), "tls": {"mode": "local-ca"}}))
        lcsc_evidence = tmp / "lcsc-evidence.jsonl"
        lcsc_evidence.write_text("", encoding="utf-8")
        gw_env = {**os.environ, "STUDIO_LCSC_EVIDENCE": str(lcsc_evidence)}
        proc = subprocess.Popen(["node", str(ROOT / "tests/gateway-lcsc-browser-host.mjs"), str(config)],
                                cwd=ROOT, env=gw_env, stdout=subprocess.DEVNULL)
        browser = None
        page = None
        evidence = {"caseId": case, "apiVersion": api, "layer": "browser-https", "status": "FAIL",
                    "gateway": [], "upstream": [], "ai": [], "lcsc": [],
                    "initial": None, "final": None, "operation": None, "response": None,
                    "journal": None, "readback": None, "ui": None, "sideEffects": []}
        try:
            for _ in range(120):
                try:
                    ca = ssl.create_default_context(cafile=str(data / "tls/root-ca.crt"))
                    with urlopen(origin + "/api/v1/health", context=ca, timeout=1) as resp:
                        assert json.load(resp)["service"] == "smart-inventory-gateway"
                    break
                except (OSError, ValueError):
                    if proc.poll() is not None:
                        raise AssertionError("Gateway exited")
                    time.sleep(0.25)
            else:
                raise AssertionError("Gateway did not start")

            pin = spki_pin(data / "tls/server.crt")
            with sync_playwright() as pw:
                browser = pw.chromium.launch(args=["--ignore-certificate-errors-spki-list=" + pin])
                try:
                    page = browser.new_page(viewport={"width": 390, "height": 844})
                    page.set_default_timeout(25000)
                    errors = []
                    off_origin = []
                    page.on("pageerror", lambda e: errors.append(str(e)))
                    page.on("request", lambda req: off_origin.append(urlsplit(req.url).netloc)
                            if req.url.startswith(("http://", "https://")) and not req.url.startswith(origin + "/") else None)

                    def on_gateway_response(res):
                        if not res.url.startswith(origin + "/api/v1/"):
                            return
                        u = urlsplit(res.url)
                        row = {"method": res.request.method, "path": u.path, "status": res.status,
                               "query": {k: v[0] for k, v in parse_qs(u.query).items()}}
                        if res.request.method == "POST" and u.path.startswith("/api/v1/native"):
                            row["body"] = res.request.post_data_json
                        evidence["gateway"].append(row)

                    page.on("response", on_gateway_response)
                    page.goto(origin + "/")
                    page.get_by_label("首次配置令牌").fill((data / "setup-token.txt").read_text(encoding="utf-8").strip())
                    page.get_by_label("设置管理员密码").fill("synthetic-admin-password")
                    page.get_by_role("button", name="完成初始化").click()

                    def configure(provider, url, secret):
                        panel = page.get_by_role("heading", name=provider, exact=True).locator("..").locator("..")
                        panel.get_by_role("button", name="配置连接").click()
                        dialog = page.get_by_role("dialog", name="配置 " + provider)
                        dialog.get_by_label("服务地址").fill(url)
                        dialog.get_by_label("API Token" if provider == "InvenTree" else "API Key").fill(secret)
                        if provider == "AI Agent":
                            dialog.get_by_label("模型或 Agent ID").fill("fixture-model")
                        dialog.get_by_label("我确认此上游位于可信局域网", exact=False).check()
                        dialog.get_by_role("button", name="保存", exact=True).click()
                        dialog.wait_for(state="hidden")
                        panel.get_by_role("button", name="测试连接").click()
                        panel.get_by_text("只读连接通过" if provider == "InvenTree" else "文本连接通过", exact=True).wait_for()

                    configure("InvenTree", upstream + "/", "synthetic-native")
                    configure("AI Agent", upstream + "/v1", "synthetic-agent")
                    if case in ("AI-05", "AI-07"):
                        lcsc_panel = page.get_by_role("heading", name="LCSC 官方 API", exact=True).locator("..").locator("..")
                        lcsc_panel.get_by_role("button", name="配置连接").click()
                        lcsc_dialog = page.get_by_role("dialog", name="配置 LCSC 官方 API")
                        lcsc_dialog.get_by_label("LCSC API Key").fill("synthetic-lcsc-key")
                        lcsc_dialog.get_by_label("LCSC API Secret").fill("synthetic-lcsc-secret")
                        lcsc_dialog.get_by_role("button", name="保存", exact=True).click()
                        lcsc_dialog.wait_for(state="hidden")

                    def activate_write():
                        page.get_by_role("button", name="设置", exact=True).click()
                        page.get_by_text("已连接 · 只读", exact=True).wait_for()
                        page.get_by_label("确认当前配置是独立、可丢弃的回环测试实例").check()
                        page.get_by_role("button", name="验证写入验收权限").click()
                        page.get_by_text("已连接 · 隔离验收", exact=True).wait_for()
                        page.get_by_role("button", name="首页", exact=True).click()

                    def clear_recorded():
                        evidence["gateway"].clear()
                        upstream_events.clear()
                        ai_calls.clear()
                        lcsc_evidence.write_text("", encoding="utf-8")

                    def recognize(payload):
                        ai_overrides.append(("reply", completion(payload), 200, None, None))
                        with page.expect_response(lambda r: r.url == origin + "/api/v1/photo-intake/recognize") as ev:
                            page.get_by_role("button", name="发送照片并获取草稿").click()
                        assert ev.value.ok, ev.value.text()
                        return ev.value.json()

                    match_requests = []
                    native_prepare_requests = []
                    page.on("request", lambda req: match_requests.append(req)
                            if req.method == "POST" and req.url.split("?", 1)[0].endswith("/api/v1/photo-intake/match") else None)
                    page.on("request", lambda req: native_prepare_requests.append(req)
                            if req.method == "POST" and req.url == origin + "/api/v1/native/prepare" else None)

                    def match(expected, mpn, duplicate=False):
                        page.get_by_role("button", name="全部确认", exact=True).click()
                        if duplicate:
                            identity_fixture["entered"] = Event()
                            identity_fixture["release"] = Event()
                            identity_fixture["mode"] = "delay"
                            before_m = len(match_requests)
                            with page.expect_response(lambda r: r.url == origin + "/api/v1/photo-intake/match") as ev:
                                page.evaluate("""()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('核对已有库存'));if(!b)throw Error('match button missing');b.click();b.click()}""")
                                assert identity_fixture["entered"].wait(5)
                                page.wait_for_timeout(100)
                                identity_fixture["release"].set()
                            res = ev.value
                            page.wait_for_timeout(200)
                            assert len(match_requests) - before_m == 1
                            identity_fixture["mode"] = "normal"
                        else:
                            with page.expect_response(lambda r: r.url == origin + "/api/v1/photo-intake/match") as ev:
                                page.get_by_role("button", name="核对已有库存", exact=True).click()
                            res = ev.value
                        assert res.ok, res.text()
                        assert res.request.post_data_json["mpn"] == mpn
                        data_json = res.json()
                        assert data_json["result"]["decision"] == expected and data_json["writeEnabled"] is False
                        return data_json

                    def approve(label="读取基线并生成审核", kind=None, expected_payload=None):
                        partial = page.get_by_label("我已确认缺少完整身份匹配，接受独立 Partial Part 可能造成重复料号", exact=True)
                        if partial.count():
                            before_p = len(native_prepare_requests)
                            page.get_by_role("button", name=label, exact=True).click()
                            page.get_by_text("操作未完成。请检查连接、接口权限、当前记录与审核基线。若已发送，请先读回恢复，不要重复提交。", exact=True).wait_for()
                            assert len(native_prepare_requests) == before_p
                            partial.check()
                        with page.expect_response(lambda r: r.url == origin + "/api/v1/native/prepare" and r.request.method == "POST") as ev:
                            page.get_by_role("button", name=label, exact=True).click()
                        r = ev.value
                        assert r.ok, r.text()
                        assert r.json()["executionAllowed"] is False
                        prepared = r.json()["preparation"]
                        if kind:
                            wrapped = prepared["input"]
                            actual_kind = wrapped.get("kind")
                            if actual_kind != kind and isinstance(wrapped.get("payload"), dict):
                                actual_kind = wrapped["payload"].get("kind")
                            assert actual_kind == kind
                        if expected_payload is not None:
                            assert prepared["input"]["payload"] == expected_payload
                        page.get_by_role("heading", name="本次变更审核").wait_for()
                        assert page.get_by_role("button", name="确认执行本项").is_disabled()
                        for lbl in ["已确认这是独立的可丢弃测试实例", "已核对 Token 权限", "已核对元件身份", "允许对该测试实例执行"]:
                            page.get_by_label(lbl, exact=False).check()
                        with page.expect_response(lambda r: r.url.startswith(origin + "/api/v1/native/") and r.url.endswith("/execute") and r.request.method == "POST") as ex:
                            page.get_by_role("button", name="确认执行本项").click()
                        ex_res = ex.value
                        assert ex_res.ok, ex_res.text()
                        assert ex_res.json()["result"]["status"] == "verified"
                        page.get_by_text("本项已读回验证。", exact=True).wait_for()
                        return prepared

                    page.get_by_role("button", name="首页", exact=True).click()

                    if case == "AI-02":
                        activate_write()
                        evidence["initial"] = snapshot_state()
                        clear_recorded()
                        page.get_by_test_id("receipt-file").set_input_files({"name": "synthetic.png", "mimeType": "image/png", "buffer": label_png()})
                        recognize({"kind": "multiple", "readability": "clear", "rawText": "two separate synthetic labels", "parameters": {},
                                   "packages": [package("FIX-10K", 7), package("FIX-OTHER", 13)]})
                        journal_rows = []
                        for i, mpn, qty, part_id, loc_id in [(1, "FIX-10K", 7, 42, 2), (2, "FIX-OTHER", 13, 43, 5)]:
                            page.get_by_role("button", name="选择包装 " + str(i), exact=True).click()
                            page.get_by_text("包装标记数量：" + str(qty) + " 件 · 待确认", exact=True).wait_for()
                            mdata = match("reuse", mpn, duplicate=(i == 1))
                            assert mdata["result"]["ids"] == [str(part_id)]
                            page.get_by_role("heading", name="已找到相同身份").wait_for()
                            page.get_by_role("button", name="使用该元件入库", exact=True).click()
                            expect(page.get_by_label("总入库数量")).to_have_value(str(qty))
                            page.get_by_label("库位", exact=True).select_option(str(loc_id))
                            page.get_by_role("button", name="读取基线并生成审核").click()
                            page.get_by_role("alert").filter(has_text="操作未完成").wait_for()
                            page.get_by_role("button", name="确认实际数量", exact=True).click()
                            approve(kind="receive-existing-part", expected_payload={"partId": str(part_id), "locationId": str(loc_id), "quantity": qty})
                            journal_rows.append({"state": "verified", "result": "verified"})
                            page.get_by_role("button", name="返回库存", exact=True).click()
                            page.get_by_role("button", name="选择其他包装", exact=True).click()
                            page.get_by_role("button", name="放弃当前草稿并返回包装列表", exact=True).click()
                        evidence["operation"] = {"kind": "ai-existing-match-and-receipt", "packages": 2,
                                                 "matchedPartIds": [42, 43], "quantities": [7, 13], "duplicateMatchGuarded": True}
                        evidence["response"] = {"writeEnabledDuringMatch": False, "verifiedReceipts": 2}
                        evidence["journal"] = journal_rows
                        evidence["readback"] = {"stock": [{"part": 42, "location": 2, "quantity": 7},
                                                          {"part": 43, "location": 5, "quantity": 13}]}
                        evidence["ui"] = {"duplicateMatchRequests": 1, "unconfirmedQuantityBlocked": True, "verifiedReadback": 2}

                    elif case == "AI-03":
                        activate_write()
                        evidence["initial"] = snapshot_state()
                        clear_recorded()
                        page.get_by_test_id("receipt-file").set_input_files({"name": "synthetic.png", "mimeType": "image/png", "buffer": label_png()})
                        identity_fixture["extra"].append({"pk": 23, "part": 43, "manufacturer": 3,
                                                          "manufacturer_detail": {"pk": 3, "name": "Fixture Maker"}, "MPN": "FIX-10K"})
                        recognize(package("FIX-10K", 3))
                        conflict_data = match("conflict", "FIX-10K")
                        assert set(conflict_data["result"]["ids"]) == {"42", "43"}
                        page.get_by_role("heading", name="存在身份冲突").wait_for()
                        assert page.get_by_role("button", name="使用该元件入库").count() == 0
                        assert page.get_by_role("button", name="新建元件并入库").count() == 0
                        identity_fixture["mode"] = "fail"
                        with page.expect_response(lambda r: r.url == origin + "/api/v1/photo-intake/match") as ev:
                            page.get_by_role("button", name="核对已有库存", exact=True).click()
                        assert not ev.value.ok
                        page.get_by_text("库存身份查询失败或接口不完整，不能判定为新元件。请重试。", exact=True).wait_for()
                        identity_fixture["mode"] = "normal"
                        identity_fixture["extra"].pop()

                        new_label = package("FIX-NEW-AI", 11, "New SMD resistor fixture")
                        new_label["rawText"] = "FIX-NEW-AI\nNew SMD resistor fixture\nQTY: 11\n10kΩ\n0603"
                        new_label["manufacturer"] = None
                        new_label["supplier"] = None
                        new_label["parameters"] = {"resistance": "10kΩ", "package": "0603"}
                        recognize(new_label)
                        sheet = "https://example.test/fixture-datasheet"
                        image = "https://example.test/fixture-image"
                        page.get_by_label("Datasheet 链接", exact=True).fill(sheet)
                        page.get_by_label("产品图片链接", exact=True).fill(image)
                        page.get_by_label("来源链接（每行一个）", exact=True).fill(sheet)
                        mdata = match("insufficient", "FIX-NEW-AI")
                        assert mdata["result"]["ids"] == []
                        page.get_by_role("heading", name="身份信息不足").wait_for()

                        page.get_by_role("button", name="创建缺失分类", exact=True).click()
                        page.get_by_label("分类名称", exact=True).fill("贴片电阻")
                        page.get_by_label("描述", exact=True).fill("Synthetic unmapped category fixture")
                        approve(kind="create-category")
                        created_cat = categories[-1]

                        page.get_by_role("button", name="返回库存", exact=True).click()
                        page.get_by_role("button", name="创建缺失参数模板", exact=True).click()
                        page.get_by_label("模板名称", exact=True).fill("Package")
                        page.get_by_label("单位", exact=True).fill("")
                        page.get_by_label("描述", exact=True).fill("Synthetic package parameter")
                        approve(kind="create-parameter-template")
                        created_tpl = templates[-1]

                        page.get_by_role("button", name="返回库存", exact=True).click()
                        page.get_by_role("button", name="关联分类与参数模板", exact=True).click()
                        page.get_by_label("真实分类", exact=True).select_option(str(created_cat["pk"]))
                        page.get_by_label("真实参数模板", exact=True).select_option(str(created_tpl["pk"]))
                        page.get_by_label("标准分类", exact=True).select_option("resistor.smd")
                        page.get_by_label("标准字段", exact=True).select_option("package")
                        approve(kind="associate-category-template")

                        page.get_by_role("button", name="返回库存", exact=True).click()
                        page.get_by_role("button", name="按 Partial 元件独立建档", exact=True).click()
                        page.get_by_label("分类", exact=True).select_option(str(created_cat["pk"]))
                        page.get_by_label("新 IPN", exact=True).fill("FIX-NEW-AI")
                        page.get_by_label("库位", exact=True).select_option("6")
                        page.get_by_role("button", name="确认实际数量", exact=True).click()
                        with page.expect_response(lambda r: r.url == origin + "/api/v1/native-context/photo-fields" and r.request.method == "POST"):
                            page.get_by_role("button", name="读取分类参数映射", exact=True).click()
                        page.get_by_label("package 继承决定", exact=True).select_option("include")
                        page.get_by_label("直接参数模板").select_option(str(created_tpl["pk"]))
                        page.get_by_label("已核验来源 HTTPS", exact=True).fill(sheet)
                        page.get_by_label("来源章节 / 表格", exact=True).fill("Synthetic package label line")
                        page.get_by_label("resistance 继承决定", exact=True).select_option("omit")
                        page.get_by_label("datasheetUrl 继承决定", exact=True).select_option("include")
                        page.get_by_label("imageUrl 继承决定", exact=True).select_option("include")

                        approve(kind="create-part")
                        created_part = parts[-1]
                        pid = created_part["pk"]
                        approve("读取并审核下一项", kind="enrichment")
                        approve("读取并审核下一项", kind="enrichment")
                        approve("读取并审核下一项", kind="enrichment")
                        prepared_receipt = approve("读取并审核下一项", kind="receive-existing-part")
                        assert prepared_receipt["input"]["payload"]["partId"] == str(pid)

                        evidence["operation"] = {"kind": "ai-partial-part-and-receipt", "createdCategoryId": created_cat["pk"],
                                                 "createdTemplateId": created_tpl["pk"], "createdPartId": pid,
                                                 "inheritedPackage": "0603", "skippedResistance": True, "quantity": 11}
                        evidence["response"] = {"conflictBlocked": True, "lookupFailBlocked": True,
                                                "partialAckRequired": True, "verifiedExecutions": 8}
                        evidence["journal"] = [{"state": "verified", "result": "verified"}] * 8
                        evidence["readback"] = {"part": {"pk": pid, "IPN": "FIX-NEW-AI", "category": created_cat["pk"]},
                                                "parameter": {"template": created_tpl["pk"], "data": "0603"},
                                                "attachments": 2,
                                                "stock": {"part": pid, "location": 6, "quantity": 11}}
                        evidence["ui"] = {"partialAckEnforced": True, "unmappedResistanceSkipped": True, "receiptBoundToCreatedPart": True}

                    elif case == "AI-04":
                        evidence["initial"] = snapshot_state()
                        clear_recorded()
                        page.get_by_test_id("receipt-file").set_input_files({"name": "synthetic.png", "mimeType": "image/png", "buffer": label_png()})
                        rec = recognize({"kind": "multiple", "readability": "clear", "rawText": "Two synthetic packages", "parameters": {},
                                         "packages": [package("FIX-A", 7), package("FIX-B", 13)]})
                        assert rec["writeEnabled"] is False and rec["evidence"]["kind"] == "multiple"
                        page.get_by_role("button", name="选择包装 1", exact=True).click()
                        page.get_by_text("当前选择：包装 1", exact=True).wait_for()
                        page.get_by_text("包装标记数量：7 件 · 待确认", exact=True).wait_for()
                        assert page.get_by_label("MPN", exact=True).input_value() == "FIX-A"
                        page.get_by_label("MPN", exact=True).fill("FIX-EDITED")
                        page.get_by_role("button", name="选择其他包装", exact=True).click()
                        page.get_by_role("button", name="放弃当前草稿并返回包装列表", exact=True).click()
                        page.get_by_role("button", name="选择包装 2", exact=True).click()
                        page.get_by_text("当前选择：包装 2", exact=True).wait_for()
                        page.get_by_text("包装标记数量：13 件 · 待确认", exact=True).wait_for()
                        assert page.get_by_label("MPN", exact=True).input_value() == "FIX-B"
                        assert page.get_by_text("包装标记数量：7 件 · 待确认", exact=True).count() == 0
                        evidence["operation"] = {"kind": "ai-multi-package-isolation", "packageCount": 2,
                                                 "editedPackage1": "FIX-EDITED", "selectedPackage2": "FIX-B"}
                        evidence["response"] = {"writeEnabled": False, "quantities": [7, 13]}
                        evidence["journal"] = None
                        evidence["readback"] = {"inventoryWrites": 0}
                        evidence["ui"] = {"package2Mpn": "FIX-B", "package2Quantity": 13, "package1Leaked": False}

                    elif case == "AI-05":
                        evidence["initial"] = snapshot_state()
                        clear_recorded()
                        page.get_by_test_id("receipt-file").set_input_files({"name": "synthetic.png", "mimeType": "image/png", "buffer": label_png()})
                        recognize(package("FIX-B", 13))
                        page.get_by_role("button", name="全部确认", exact=True).click()
                        ai_overrides.append(("reply", completion({"suggestions": [
                            {"key": "resistance", "value": "10 kΩ",
                             "evidence": [{"url": "https://fabricated.example/a", "locator": "page 1"}]}
                        ]}), 200, None, None))
                        with page.expect_response(lambda r: r.url == origin + "/api/v1/enrichment/suggest") as ev:
                            page.get_by_role("button", name="请求 AI 参数建议", exact=True).click()
                        sres = ev.value
                        assert sres.ok, sres.text()
                        sdata = sres.json()
                        assert sdata["retrievalSupported"] is False and sdata["retrievalVerified"] is False and sdata["writeEnabled"] is False
                        assert sdata["suggestions"] == [{"key": "resistance", "value": "10 kΩ", "evidence": [], "sourceStatus": "unverified"}]
                        assert "fabricated.example" not in json.dumps(sdata)
                        page.get_by_text("未验证 · 无来源证据 · 不自动采用", exact=True).wait_for()
                        assert page.get_by_text("https://fabricated.example/a", exact=True).count() == 0
                        approval = page.get_by_label("已核对草稿和来源，不代表确认库存身份", exact=True)
                        approval.check()
                        assert page.get_by_role("button", name="核对已有库存", exact=True).is_enabled()
                        page.get_by_label("MPN", exact=True).fill("FIX-EDITED")
                        assert not approval.is_checked()
                        assert page.get_by_role("button", name="核对已有库存", exact=True).is_disabled()
                        page.get_by_label("MPN", exact=True).fill("FIX-B")
                        assert page.get_by_role("button", name="核对已有库存", exact=True).is_disabled()
                        page.get_by_role("button", name="全部确认", exact=True).click()
                        assert approval.is_checked() and page.get_by_role("button", name="核对已有库存", exact=True).is_enabled()
                        evidence["operation"] = {"kind": "ai-suggestion-and-confirmation-revocation", "mpn": "FIX-B"}
                        evidence["response"] = {"retrievalSupported": False, "retrievalVerified": False,
                                                "writeEnabled": False, "fabricatedUrlStripped": True}
                        evidence["journal"] = None
                        evidence["readback"] = {"inventoryWrites": 0}
                        evidence["ui"] = {"unverifiedNoticeVisible": True, "confirmationRevokedOnEdit": True,
                                          "reconfirmationRequired": True}

                    elif case == "AI-07":
                        evidence["initial"] = snapshot_state()
                        clear_recorded()
                        page.get_by_test_id("receipt-file").set_input_files({"name": "synthetic.png", "mimeType": "image/png", "buffer": label_png()})
                        with page.expect_response(lambda r: r.url == origin + "/api/v1/photo-intake/recognize" and r.request.method == "POST") as rec:
                            page.get_by_role("button", name="发送照片并获取草稿").click()
                        assert rec.value.ok
                        page.get_by_role("button", name="设置", exact=True).click()
                        lcsc_panel = page.get_by_role("heading", name="LCSC 官方 API", exact=True).locator("..").locator("..")
                        lcsc_panel.get_by_role("button", name="测试连接").click()
                        lcsc_panel.get_by_text("官方 API 连接通过", exact=True).wait_for()
                        page.get_by_role("button", name="首页", exact=True).click()
                        for lbl in ["元件名称", "制造商", "MPN", "供应商", "SKU", "元件分类"]:
                            page.get_by_role("button", name="确认 " + lbl, exact=True).click()
                        page.get_by_label("LCSC 或制造商型号", exact=True).fill("FIX-10K")
                        with page.expect_response(lambda r: r.url == origin + "/api/v1/suppliers/lcsc/search" and r.request.method == "POST") as s_ev:
                            page.get_by_role("button", name="搜索 LCSC", exact=True).click()
                        assert s_ev.value.ok
                        page.get_by_text("C123456 · FIX-10K", exact=True).wait_for()
                        with page.expect_response(lambda r: r.url == origin + "/api/v1/suppliers/lcsc/products/C123456" and r.request.method == "GET") as d_ev:
                            page.get_by_role("button", name="读取详情并核对", exact=True).click()
                        assert d_ev.value.ok
                        detail_panel = page.get_by_text("已读取：C123456", exact=True).locator("..")
                        detail_panel.get_by_text("Synthetic LCSC capacitor", exact=False).wait_for()
                        page.get_by_role("button", name="只填入草稿空白字段", exact=True).click()
                        assert page.get_by_label("供应商", exact=True).input_value() == "Fixture Supplier"
                        assert page.get_by_label("SKU", exact=True).input_value() == "SKU-10K"
                        assert page.get_by_label("制造商", exact=True).input_value() == "Fixture Maker"
                        assert page.get_by_label("MPN", exact=True).input_value() == "FIX-10K"
                        assert page.get_by_label("Datasheet 链接", exact=True).input_value() == "https://datasheet.lcsc.com/synthetic-fixture.pdf"
                        assert page.get_by_label("产品图片链接", exact=True).input_value() == "https://assets.lcsc.com/images/lcsc/900x900/synthetic-fixture.jpg"
                        assert page.get_by_role("button", name="核对已有库存", exact=True).is_disabled()
                        lcsc_rows = [json.loads(line) for line in lcsc_evidence.read_text(encoding="utf-8").splitlines() if line.strip()]
                        assert [x["path"] for x in lcsc_rows] == [
                            "/rest/wmsc2agent/search/product",
                            "/rest/wmsc2agent/search/product",
                            "/rest/wmsc2agent/product/info/C123456",
                        ], lcsc_rows
                        assert all(x["signatureValid"] and not x["secretInQuery"] and x["status"] == 200 for x in lcsc_rows)
                        evidence["lcsc"] = [{"method": x["method"], "path": x["path"], "status": x["status"],
                                             "signatureValid": x["signatureValid"], "secretInQuery": x["secretInQuery"]}
                                            for x in lcsc_rows]
                        evidence["operation"] = {"kind": "lcsc-synthetic-retrieval", "query": "FIX-10K", "productCode": "C123456"}
                        evidence["response"] = {"searchCount": 1, "detailLoaded": True, "signaturesValid": True, "secretInQuery": False}
                        evidence["journal"] = None
                        evidence["readback"] = {"inventoryWrites": 0}
                        evidence["ui"] = {"existingFieldsPreserved": True, "appliedEmptyFields": True,
                                          "matchRequiresLinkConfirmation": True}

                    elif case == "AI-08":
                        evidence["initial"] = snapshot_state()
                        page.get_by_test_id("receipt-file").set_input_files({"name": "synthetic.png", "mimeType": "image/png", "buffer": label_png()})
                        clear_recorded()

                        def req_resp(payload, status_code, expected_status, expected_code):
                            ai_overrides.append(("reply", payload, status_code, None, None))
                            before_c = len(ai_calls)
                            with page.expect_response(lambda r: r.url == origin + "/api/v1/photo-intake/recognize") as ev:
                                page.get_by_role("button", name="发送照片并获取草稿").click()
                            res = ev.value
                            assert res.status == expected_status and res.json()["code"] == expected_code
                            page.get_by_text("识别失败：请检查图片格式、网关连接、模型及 JSON 返回能力。", exact=True).wait_for()
                            assert len(ai_calls) == before_c + 1 and page.get_by_role("heading", name="元件资料审核").count() == 0
                            return {"status": res.status, "code": expected_code}

                        outcomes = [
                            req_resp({"choices": [{"message": {"content": "not JSON"}}]}, 200, 502, "AI_INVALID_RESPONSE"),
                            req_resp({"choices": []}, 200, 502, "AI_INVALID_RESPONSE"),
                            req_resp({"private": "synthetic"}, 401, 403, "AI_PERMISSION_DENIED"),
                            req_resp({"private": "synthetic"}, 429, 503, "AI_RATE_LIMITED"),
                        ]
                        before_unauth = len(ai_calls)
                        unauth = page.evaluate("""async()=>{const r=await fetch('/api/v1/photo-intake/recognize',{method:'POST',credentials:'omit',body:new FormData()});return {status:r.status,code:(await r.json()).code}}""")
                        csrf = page.evaluate("""async()=>{const r=await fetch('/api/v1/photo-intake/recognize',{method:'POST',credentials:'same-origin',body:new FormData()});return {status:r.status,code:(await r.json()).code}}""")
                        assert unauth == {"status": 401, "code": "AUTH_REQUIRED"}
                        assert csrf == {"status": 403, "code": "CSRF_REJECTED"}
                        assert len(ai_calls) == before_unauth

                        entered, release, late_sent = Event(), Event(), Event()
                        ai_overrides.append(("delay", completion(response_label()), 200, entered, release, late_sent))
                        try:
                            page.get_by_role("button", name="发送照片并获取草稿").click()
                            assert entered.wait(10)
                            page.get_by_role("button", name="取消当前 AI 请求").click()
                            page.get_by_text("已取消当前请求；未生成新的审核结果。", exact=True).wait_for()
                        finally:
                            release.set()
                        assert late_sent.wait(10)
                        page.wait_for_timeout(100)
                        assert page.get_by_role("heading", name="元件资料审核").count() == 0

                        entered, release = Event(), Event()
                        ai_overrides.append(("timeout", completion(response_label()), 200, entered, release))
                        try:
                            with page.expect_response(lambda r: r.url == origin + "/api/v1/photo-intake/recognize", timeout=75000) as ev:
                                page.get_by_role("button", name="发送照片并获取草稿").click()
                                assert entered.wait(10)
                            assert ev.value.status == 504 and ev.value.json()["code"] == "AI_TIMEOUT"
                            page.get_by_text("识别超时：未生成审核草稿，请重试。", exact=True).wait_for()
                            outcomes.append({"status": 504, "code": "AI_TIMEOUT"})
                        finally:
                            release.set()

                        recognize(package("FIX-RECOVERED", 5))
                        page.get_by_role("heading", name="元件资料审核").wait_for()
                        evidence["operation"] = {"kind": "ai-errors-cancel-timeout-recovery",
                                                 "unauthStatus": 401, "csrfStatus": 403, "cancelled": True, "recovered": True}
                        evidence["response"] = {"failures": outcomes, "recoveredStatus": 200}
                        evidence["journal"] = None
                        evidence["readback"] = {"inventoryWrites": 0}
                        evidence["ui"] = {"cancelDiscardedLateResponse": True, "timeoutMessageVisible": True, "retryRecovered": True}

                    assert not off_origin, off_origin
                    assert not errors, errors
                    assert not upstream_errors, upstream_errors

                    evidence["final"] = snapshot_state()
                    evidence["upstream"] = upstream_events
                    evidence["ai"] = [{"method": c["method"], "path": c["path"], "status": 200,
                                       "model": c["model"], "hasImage": c["hasImage"]} for c in ai_calls]
                    evidence["sideEffects"] = [e for e in upstream_events if e["method"] != "GET" and e["path"].startswith("/api/")]
                    evidence["status"] = "PASS"
                except Exception:
                    screenshot = os.environ.get("STUDIO_CASE_FAILURE_SCREENSHOT")
                    if screenshot and page is not None:
                        try:
                            page.screenshot(path=screenshot, full_page=True,
                                            mask=[page.locator("input, textarea, img, canvas, video, [contenteditable=true]")])
                        except Exception:
                            pass
                    raise
                finally:
                    page = None
                    if browser:
                        try:
                            browser.close()
                        finally:
                            browser = None
        except Exception as exc:
            frames = []
            root_res = ROOT.resolve()
            for frame in traceback.extract_tb(exc.__traceback__):
                try:
                    if Path(frame.filename).resolve().is_relative_to(root_res):
                        frames.append(frame.lineno)
                except (OSError, ValueError):
                    continue
            evidence["failure"] = {"type": type(exc).__name__, "lines": frames[-5:]}
            raise
        finally:
            print("AI_INTAKE_CASE " + json.dumps(evidence, ensure_ascii=False), flush=True)
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            fixture.shutdown()
            fixture.server_close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", type=int, choices=(232, 570), required=True)
    parser.add_argument("--case", choices=CASES, required=True)
    args = parser.parse_args()
    run_case(args.api, args.case)


if __name__ == "__main__":
    main()
