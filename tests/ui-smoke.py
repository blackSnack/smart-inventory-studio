from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import os
import shutil
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]

with TemporaryDirectory(prefix='studio-root-redirect-') as tmp:
  site = Path(tmp) / 'site'
  preview = site / 'react-preview'
  preview.mkdir(parents=True)
  shutil.copyfile(ROOT / 'index.html', site / 'index.html')
  (preview / 'index.html').write_text(
      '<!doctype html><title>Studio Preview Stub</title><main>react-preview-loaded</main>',
      encoding='utf-8',
  )
  server = ThreadingHTTPServer(
      ('127.0.0.1', 0),
      partial(SimpleHTTPRequestHandler, directory=str(site)),
  )
  Thread(target=server.serve_forever, daemon=True).start()
  base = f'http://127.0.0.1:{server.server_port}'
  try:
    with sync_playwright() as w:
      browser = w.chromium.launch(
          executable_path=os.environ.get('CHROMIUM_EXECUTABLE') or None,
          args=['--no-sandbox'],
      )
      try:
        context = browser.new_context(viewport={'width': 390, 'height': 844})
        page = context.new_page()
        errors = []
        off_origin = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on(
            'request',
            lambda req: off_origin.append(req.url)
            if req.url.startswith(('http://', 'https://')) and not req.url.startswith(base + '/')
            else None,
        )
        page.goto(base + '/')
        page.wait_for_url(base + '/react-preview/')
        assert page.get_by_text('react-preview-loaded', exact=True).is_visible()

        page.goto(base + '/?src=root#gateway')
        page.wait_for_url(base + '/react-preview/?src=root#gateway')
        assert page.get_by_text('react-preview-loaded', exact=True).is_visible()
        assert not errors, errors
        assert not off_origin, off_origin
        context.close()

        nojs_context = browser.new_context(
            viewport={'width': 390, 'height': 844},
            java_script_enabled=False,
        )
        nojs_page = nojs_context.new_page()
        nojs_page.goto(base + '/')
        nojs_page.wait_for_url(base + '/react-preview/')
        assert nojs_page.get_by_text('react-preview-loaded', exact=True).is_visible()

        fallback_page = nojs_context.new_page()
        raw_html = (ROOT / 'index.html').read_text(encoding='utf-8')
        assert 'http-equiv="refresh"' in raw_html and './react-preview/' in raw_html
        fallback_page.set_content(raw_html.replace('http-equiv="refresh"', 'data-http-equiv="refresh"'))
        refresh = fallback_page.locator('meta[data-http-equiv="refresh"]').get_attribute('content')
        assert refresh and './react-preview/' in refresh, refresh
        cta = fallback_page.get_by_role('link', name='立即进入 Studio 预览')
        assert cta.is_visible()
        assert cta.get_attribute('href') == './react-preview/'
        box = cta.bounding_box()
        assert box and box['height'] >= 44, box
        gw = fallback_page.get_by_role('link', name='连接本地 Gateway')
        assert gw.is_visible()
        assert gw.get_attribute('href') == './react-preview/#gateway'
        nojs_context.close()
      finally:
        browser.close()
  finally:
    server.shutdown()
    server.server_close()

print('PASS: root index.html redirects to ./react-preview/ preserving query/hash and provides accessible fallback.')
