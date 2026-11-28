"""Public Pages must not expose the legacy direct-upstream configuration."""
from functools import partial
from pathlib import Path
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from threading import Thread
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]/'web'/'dist'
server=ThreadingHTTPServer(('127.0.0.1',0),partial(SimpleHTTPRequestHandler,directory=str(root)))
Thread(target=server.serve_forever,daemon=True).start()
try:
 with sync_playwright() as p:
  browser=p.chromium.launch();page=browser.new_page(viewport={'width':390,'height':844})
  page.goto(f'http://127.0.0.1:{server.server_port}/')
  page.get_by_role('button',name='设置',exact=True).click()
  page.get_by_role('heading',name='本地 Gateway',exact=True).wait_for()
  page.get_by_text('当前为公开演示版，未连接真实库存。',exact=True).wait_for()
  for invalid in ['http://192.168.1.50:8443','https://8.8.8.8:8443','https://192.168.1.50:8443/api','https://user:pass@192.168.1.50:8443','https://169.254.169.254:8443']:
   page.get_by_label('Gateway HTTPS 地址').fill(invalid)
   page.get_by_role('button',name='保存地址并连接 Gateway').click()
   assert page.get_by_role('alert').is_visible()
  assert page.get_by_role('button',name='配置 InvenTree').count()==0
  assert page.locator('input[type=password]').count()==0
  assert page.get_by_text('当前库存：演示库存',exact=True).is_visible()
  browser.close()
 print('PASS: public Pages build has no real upstream configuration.')
finally:
 server.shutdown();server.server_close()
