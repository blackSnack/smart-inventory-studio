from photo_intake_fixture import label_png
from pathlib import Path
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler,BaseHTTPRequestHandler
import json
from functools import partial
from threading import Thread
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]/'web'/'dist'
artifacts=Path('artifacts');artifacts.mkdir(exist_ok=True)
server=ThreadingHTTPServer(('127.0.0.1',0),partial(SimpleHTTPRequestHandler,directory=str(root)))
Thread(target=server.serve_forever,daemon=True).start()
requests=[]
enrichment_requests=[]
connection_requests=[]
class Gateway(BaseHTTPRequestHandler):
 def cors(self):
  self.send_header('Access-Control-Allow-Origin','*');self.send_header('Access-Control-Allow-Methods','POST, OPTIONS');self.send_header('Access-Control-Allow-Headers','authorization,content-type')
 def do_OPTIONS(self):
  self.send_response(204);self.cors();self.end_headers()
 def do_POST(self):
  try:
   body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
   assert self.path=='/v1/chat/completions' and self.headers.get('Authorization')=='Bearer fixture-key'
   if len(body['messages'])==1:
    assert body['model']=='fixture-model' and body['messages'][0]['role']=='user' and isinstance(body['messages'][0]['content'],str)
    assert 'connection test' in body['messages'][0]['content'] and 'stock' not in body['messages'][0]['content'] and 'image_url' not in body['messages'][0]['content']
    connection_requests.append('text-only')
    if len(connection_requests)==1:
     self.send_response(503);self.cors();self.end_headers();return
    response=json.dumps({'choices':[{'message':{'content':'OK'},'finish_reason':'stop'}]}).encode()
    self.send_response(200);self.cors();self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(response)));self.end_headers();self.wfile.write(response);return
   if isinstance(body['messages'][1]['content'],str):
    ctx=json.loads(body['messages'][1]['content']);assert body['model']=='fixture-model' and 'partId' not in ctx and 'stock' not in ctx and ctx['mpn'] in ('R-47K','R-56K','R-68K')
    enrichment_requests.append(ctx['name'])
    if ctx['mpn']=='R-68K' and enrichment_requests.count(ctx['name'])==1:
     self.send_response(429);self.cors();self.end_headers();return
    evidence=[{'url':'https://example.test/r.pdf','locator':'page 3'}]
    suggestions=[{'key':'rated_power','value':'0.1W','evidence':evidence},{'key':'resistance','value':'20kΩ','evidence':evidence},{'key':'datasheetUrl','value':'https://example.test/r.pdf','evidence':evidence}]
    response=json.dumps({'choices':[{'message':{'content':json.dumps({'suggestions':suggestions})}}]}).encode()
    self.send_response(200);self.cors();self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(response)));self.end_headers();self.wfile.write(response);return
   assert body['model']=='fixture-model' and body['messages'][1]['content'][1]['image_url']['url'].startswith('data:image/jpeg;base64,')
   requests.append('valid-photo-post')
   if len(requests)==1:
    self.send_response(503);self.cors();self.end_headers();return
   if len(requests)==3:
    draft={'kind':'multiple','readability':'partial','rawText':'Two separate packages visible in one synthetic photo','parameters':{},'packages':[
     {'readability':'clear','rawText':'YAGEO RC0603FR-0710KL 10kΩ 0603 10 PCS 贴片电阻','name':'YAGEO resistor','manufacturer':'YAGEO','mpn':'RC0603FR-0710KL','supplier':None,'sku':None,'category':'resistor.smd','parameters':{'resistance':'10kΩ','package':'0603'}},
     {'readability':'partial','rawText':'NOBRAND-001 0603 20 PCS','name':'NOBRAND-001','manufacturer':None,'mpn':'NOBRAND-001','supplier':None,'sku':None,'category':'resistor.smd','parameters':{'package':'0603'}}
    ]}
   elif len(requests)==4:
    draft={'kind':'bare','readability':'partial','rawText':'','category':'resistor.smd','parameters':{}}
   else:
    draft={'kind':'package','readability':'clear','rawText':'LCSC C123456 · AI 33k resistor · SMD resistor · 33kΩ ±1% 0603 QTY: 7','name':'AI 33k resistor','manufacturer':None,'mpn':None,'supplier':'LCSC','sku':'C123456','category':'capacitor.ceramic','parameters':{'resistance':'33kΩ','tolerance':'±1%','package':'0603','rated_power':'0.125 W'}}
   response=json.dumps({'choices':[{'message':{'content':json.dumps(draft)}}]}).encode()
   self.send_response(200);self.cors();self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(response)));self.end_headers();self.wfile.write(response)
  except Exception:
   requests.append('invalid-request');self.send_response(400);self.cors();self.end_headers()
gateway_server=ThreadingHTTPServer(('127.0.0.1',0),Gateway)
Thread(target=gateway_server.serve_forever,daemon=True).start()
try:
 with sync_playwright() as p:
  b=p.chromium.launch();context=b.new_context(viewport={'width':390,'height':844});context.add_init_script("Object.defineProperty(window,'BarcodeDetector',{value:undefined,configurable:true})");page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  page.goto(f'http://127.0.0.1:{server.server_port}/');page.get_by_role('heading',name='Studio Workspace').wait_for()
  page.get_by_role('textbox',name='全局搜索').fill('10k 0603');page.get_by_role('button',name='搜索',exact=True).click();page.get_by_text('全仓库 · 2 种元件').wait_for();page.get_by_role('button',name='清除全局搜索').click();page.get_by_text('全仓库 · 4 种元件').wait_for();page.get_by_label('全局搜索',exact=True).fill('10k 0603');page.get_by_text('全仓库 · 2 种元件').wait_for()
  page.get_by_role('button',name='技术参数筛选',exact=True).click();page.get_by_label('筛选分类').select_option('resistor.smd');page.get_by_label('技术参数',exact=True).select_option('tolerance');page.get_by_label('参数值').fill('1%');page.get_by_role('button',name='添加筛选条件').click();page.get_by_role('button',name='应用筛选').click();page.get_by_text('全仓库 · 1 种严格匹配元件').wait_for();assert page.get_by_text('RES-002',exact=False).count()==0;assert not page.get_by_label('筛选分类').is_visible();page.get_by_role('button',name='技术参数筛选（1）').click();page.get_by_role('button',name='清除参数筛选').click();page.get_by_role('button',name='取消',exact=True).click();page.get_by_text('全仓库 · 1 种严格匹配元件').wait_for();page.get_by_role('button',name='技术参数筛选（1）').click();assert page.get_by_label('筛选分类').is_visible()
  page.get_by_role('button',name='清除参数筛选').click();page.get_by_role('button',name='应用筛选').click();page.get_by_role('textbox',name='全局搜索').fill('10µF');page.get_by_role('button',name='搜索',exact=True).click()
  if not page.get_by_label('筛选分类').is_visible():page.get_by_text('技术参数筛选',exact=True).click()
  page.get_by_label('筛选分类').select_option('capacitor.ceramic');page.get_by_label('技术参数',exact=True).select_option('tolerance');page.get_by_label('参数值').fill('10%');page.get_by_role('button',name='添加筛选条件').click();page.get_by_role('button',name='应用筛选').click();page.get_by_text('待确认候选 · 1 种',exact=False).wait_for();page.get_by_text('CAP-002',exact=False).wait_for();page.get_by_role('button',name='技术参数筛选（1）').click();page.get_by_label('显示参数未知的待确认候选').uncheck();page.get_by_role('button',name='应用筛选').click();assert page.get_by_text('CAP-002',exact=False).count()==0
  page.get_by_role('button',name='技术参数筛选（1）').click();page.get_by_role('button',name='清除参数筛选').click();page.get_by_role('button',name='应用筛选').click()
  page.get_by_role('button',name='仓储',exact=True).click();page.get_by_role('button',name='A-01 有库存').click();page.get_by_role('dialog').get_by_text('RES-001',exact=False).wait_for();page.get_by_role('button',name='关闭').click()
  page.get_by_role('button',name='批量建库').click();batch=page.get_by_role('dialog')
  # A delayed file read cannot review stale CSV or overwrite a newer manual edit.
  editor=batch.get_by_label('CSV 内容');original_csv=editor.input_value();preview_button=batch.get_by_role('button',name='生成批量预览')
  page.evaluate("""() => { const original=File.prototype.text; File.prototype.text=function(){return new Promise(resolve=>{window.finishCSVRead=()=>{File.prototype.text=original;resolve('name,category\\nlate stale file,resistor.smd')};});}; }""")
  batch.get_by_label('CSV 文件',exact=True).set_input_files({'name':'delayed.csv','mimeType':'text/csv','buffer':b'name,category\nlate stale file,resistor.smd'})
  page.wait_for_function('typeof window.finishCSVRead === "function"');assert preview_button.is_disabled()
  editor.fill(original_csv+'\n');assert preview_button.is_enabled();page.evaluate('async () => { window.finishCSVRead(); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); }');assert editor.input_value()==original_csv+'\n';editor.fill(original_csv)
  preview_button.click();batch.get_by_text('1 条草稿',exact=False).wait_for();assert batch.get_by_role('button',name='生成批量预览').count()==0;batch.get_by_text('贴片电阻 · 型号未知',exact=True).wait_for();batch.get_by_text('阻值：10 kΩ',exact=False).wait_for();batch.get_by_label('已核对草稿资料',exact=False).check();batch.get_by_role('button',name='返回编辑',exact=True).click();batch.get_by_role('button',name='生成批量预览').click();assert not batch.get_by_label('已核对草稿资料',exact=False).is_checked();batch.get_by_label('已核对草稿资料',exact=False).check();assert batch.get_by_role('button',name='导出已核对草稿（1）').is_enabled();batch.get_by_role('button',name='确认建档（1）').click();batch.wait_for(state='hidden');page.get_by_role('button',name='元件',exact=True).click();page.get_by_label('全局搜索',exact=True).fill('10k resistor');page.get_by_text('0 件',exact=True).wait_for();page.get_by_role('button',name='仓储',exact=True).click()
  page.get_by_role('button',name='扩容柜体').click();dialog=page.get_by_role('dialog');dialog.get_by_label('新增层数').fill('6');dialog.get_by_label('新增列数').fill('5');dialog.get_by_role('button',name='1 格',exact=True).click();dialog.get_by_role('button',name='核对变更').click();dialog.get_by_text('100 个抽屉',exact=False).first.wait_for();dialog.get_by_text('新增 80 个抽屉',exact=False).wait_for();dialog.get_by_role('button',name='关闭').click();page.get_by_role('button',name='放弃变更',exact=True).click()
  page.get_by_role('button',name='编辑布局').click();dialog=page.get_by_role('dialog')
  dialog.get_by_role('button',name='A-L1-R1-C1 有库存',exact=True).click();dialog.get_by_role('button',name='拆分',exact=True).click();dialog.get_by_role('button',name='应用拆分').click();dialog.get_by_role('button',name='核对变更').click();dialog.get_by_role('alert').filter(has_text='该抽屉有库存').wait_for()
  dialog.get_by_role('button',name='返回编辑').click();dialog.get_by_role('button',name='关闭').click();page.get_by_role('button',name='放弃变更',exact=True).click();page.get_by_role('button',name='编辑布局').click();dialog=page.get_by_role('dialog');dialog.get_by_role('button',name='A-L1-R1-C4 已绑定空闲',exact=True).click();dialog.get_by_role('button',name='拆分',exact=True).click();assert dialog.get_by_label('自定义格数').count()==0;dialog.get_by_role('button',name='自定义',exact=True).click();dialog.get_by_label('自定义格数').fill('0');assert dialog.get_by_role('button',name='应用拆分').is_disabled();dialog.get_by_label('自定义格数').fill('7');assert dialog.get_by_role('button',name='应用拆分').is_enabled();dialog.get_by_role('button',name='应用拆分').click();dialog.get_by_role('button',name='子格 7',exact=True).wait_for();dialog.get_by_role('button',name='撤销',exact=True).click();dialog.get_by_role('button',name='子格 1',exact=True).click();dialog.get_by_role('button',name='拆分',exact=True).click();dialog.get_by_role('button',name='3 格',exact=True).click();dialog.get_by_role('button',name='应用拆分').click();dialog.get_by_role('button',name='子格 2').wait_for();dialog.get_by_role('button',name='子格 1').click();dialog.get_by_role('button',name='子格 2').click();dialog.get_by_role('button',name='合并',exact=True).click();dialog.get_by_role('button',name='应用合并').click();assert dialog.get_by_role('button',name='子格 3').count()==0;dialog.get_by_role('button',name='撤销',exact=True).click();dialog.get_by_role('button',name='子格 3').wait_for();dialog.get_by_role('button',name='重做',exact=True).click();assert dialog.get_by_role('button',name='子格 3').count()==0;dialog.get_by_role('button',name='子格 1',exact=True).click();dialog.get_by_role('button',name='子格 2',exact=True).click();dialog.get_by_role('button',name='合并',exact=True).click();dialog.get_by_role('button',name='应用合并').click();assert dialog.get_by_role('button',name='子格 2',exact=True).count()==0;dialog.get_by_role('button',name='子格 1',exact=True).click();dialog.get_by_role('button',name='拆分',exact=True).click();dialog.get_by_role('button',name='2 格',exact=True).click();dialog.get_by_label('自定义分隔比例').check();dialog.get_by_label('各格比例').fill('1:0');assert dialog.get_by_role('button',name='应用拆分').is_disabled();dialog.get_by_label('各格比例').fill('1:2');assert dialog.get_by_role('button',name='应用拆分').is_enabled();assert dialog.locator('.ux-drawer-diagram .ux-drawer-cell').first.evaluate('e=>Math.abs(parseFloat(e.style.width)-100/3)<0.001');dialog.get_by_role('button',name='应用拆分').click();dialog.get_by_role('button',name='子格 2',exact=True).wait_for();dialog.get_by_role('button',name='关闭').click();page.get_by_role('button',name='放弃变更',exact=True).click()
  page.get_by_role('button',name='柜体设置').click();dialog=page.get_by_role('dialog');dialog.get_by_role('button',name='批量修改库位编号').click();dialog.get_by_text('20 项重命名',exact=False).wait_for();dialog.get_by_role('button',name='关闭').click()
  # Save a fresh expansion without retiring the existing A-04 fixture used by receiving.
  page.get_by_role('button',name='扩容柜体').click();dialog=page.get_by_role('dialog');dialog.get_by_label('新增层数').fill('6');dialog.get_by_label('新增列数').fill('5');dialog.get_by_role('button',name='1 格',exact=True).click();dialog.get_by_role('button',name='核对变更').click();dialog.get_by_label('已确认实际柜体',exact=False).check();dialog.get_by_role('button',name='保存布局',exact=True).click();dialog.wait_for(state='hidden');page.get_by_role('button',name='A-L1-R10-C10 空闲',exact=True).wait_for()
  page.reload();page.get_by_role('button',name='仓储',exact=True).click();page.get_by_role('button',name='A-L1-R10-C10 空闲',exact=True).wait_for();page.get_by_role('button',name='A-01 有库存',exact=True).wait_for()
  # Persist an empty drawer split and use a newly created leaf for actual receipt.
  page.get_by_role('button',name='编辑布局').click();dialog=page.get_by_role('dialog');dialog.get_by_role('button',name='A-L1-R10-C10 已绑定空闲',exact=True).click();dialog.get_by_role('button',name='拆分',exact=True).click();dialog.get_by_role('button',name='应用拆分').click();dialog.get_by_role('button',name='核对变更').click();dialog.get_by_label('已确认实际柜体',exact=False).check();dialog.get_by_role('button',name='保存布局',exact=True).click();dialog.wait_for(state='hidden')
  page.get_by_role('button',name='A-L1-R10-C10 空闲',exact=True).click();page.get_by_role('dialog').get_by_role('button',name='A-L1-R10-C10-S1 空闲',exact=True).wait_for();page.get_by_role('dialog').get_by_role('button',name='关闭').click()
  page.get_by_role('button',name='首页',exact=True).click();page.get_by_role('button',name='手动录入').click();page.get_by_label('搜索已有元件').fill('RES-002');page.get_by_role('button',name='选择 RES-002').click();page.get_by_label('本次入库数量').fill('1');page.get_by_role('button',name='添加存放位置').click();page.get_by_label('搜索空闲或同元件库位').fill('A-L1-R10-C10-S1');page.get_by_role('button',name='选择库位 A-L1-R10-C10-S1').click();page.get_by_label('已核对元件身份',exact=False).check();page.get_by_role('button',name='确认入库',exact=True).click()
  page.get_by_role('main',name='入库工作流').wait_for(state='hidden')
  # Wait for the actual receipt completion and inventory readback before reloading.
  page.get_by_role('heading',name='数量与存放位置').wait_for(state='hidden');page.get_by_role('button',name='仓储',exact=True).click();page.get_by_role('button',name='A-L1-R10-C10 有库存',exact=True).wait_for()
  page.reload();page.get_by_role('button',name='仓储',exact=True).click();page.get_by_role('button',name='A-L1-R10-C10 有库存',exact=True).click();page.get_by_role('dialog').get_by_role('button',name='A-L1-R10-C10-S1 有库存',exact=True).click();page.get_by_role('dialog').get_by_text('RES-002',exact=False).wait_for();page.get_by_role('dialog').get_by_role('button',name='关闭').click()
  page.get_by_role('button',name='首页',exact=True).click();page.get_by_role('button',name='手动录入').click()
  page.get_by_role('heading',name='查找已有元件').wait_for();assert page.get_by_role('dialog').count()==0;assert page.locator('input[type=file]').count()==0
  page.get_by_label('搜索已有元件').fill('10k 0603');page.get_by_role('button',name='选择 RES-001').wait_for();page.get_by_role('button',name='选择 RES-002').wait_for()
  page.get_by_text('技术参数筛选',exact=True).click();page.get_by_label('筛选分类').select_option('resistor.smd');page.get_by_label('技术参数',exact=True).select_option('tolerance');page.get_by_label('参数值').fill('1%');page.get_by_role('button',name='添加筛选条件').click();assert page.get_by_role('button',name='选择 RES-002').count()==0
  page.get_by_role('button',name='选择 RES-001').click();page.get_by_role('heading',name='数量与存放位置').wait_for()
  page.get_by_label('本次入库数量').fill('100');page.get_by_role('button',name='添加存放位置').click();assert page.get_by_role('button',name='选择库位 A-02').count()==0
  page.get_by_role('button',name='选择库位 A-01').click();assert page.get_by_label('A-01 数量').input_value()=='100';page.get_by_label('A-01 数量').fill('40');page.get_by_text('还需分配 60 件',exact=True).wait_for()
  page.get_by_role('button',name='添加存放位置').click();page.get_by_role('button',name='选择库位 A-04').click();assert page.get_by_label('A-04 数量').input_value()=='60';page.get_by_role('button',name='上一步').click();page.get_by_role('button',name='选择 RES-001').click();assert page.get_by_label('A-04 数量').input_value()=='60'
  assert page.get_by_role('button',name='确认入库',exact=True).is_disabled();page.get_by_label('已核对元件身份',exact=False).check()
  try: page.get_by_role('button',name='确认入库',exact=True).click(timeout=8000)
  except Exception:
   print('RECEIPT_DIAGNOSTIC:',page.get_by_role('main',name='入库工作流').inner_text(),flush=True);raise
  page.get_by_role('button',name='元件',exact=True).click();page.get_by_role('textbox',name='全局搜索').fill('RES-001');page.get_by_text('300 件',exact=True).wait_for();page.get_by_role('button',name='首页',exact=True).click()
  page.get_by_role('button',name='手动录入').click();page.get_by_role('button',name='新建元件',exact=True).click()
  page.get_by_label('元件分类').select_option('resistor.smd');page.get_by_label('元件名称').fill('Historical 22k resistor');page.get_by_label('阻值 · Ω').fill('22kΩ')
  page.get_by_label('已核对草稿和来源',exact=False).check();page.get_by_role('button',name='核对已有库存').click();page.get_by_role('button',name='确认独立建档').click()
  page.get_by_label('本次入库数量').fill('20');page.get_by_role('button',name='添加存放位置').click();page.get_by_label('搜索空闲或同元件库位').fill('A-05');page.get_by_role('button',name='选择库位 A-05').click();page.get_by_label('已确认独立档案及实际存放空间',exact=False).check();page.get_by_role('button',name='确认入库',exact=True).click()
  page.get_by_role('button',name='元件',exact=True).click();page.get_by_role('textbox',name='全局搜索').fill('Historical 22k');page.get_by_text('20 件',exact=True).wait_for();page.get_by_role('button',name='首页',exact=True).click()
  # All image sources have independent file inputs; only the camera requests capture.
  page.get_by_role('button',name='拍照录入').click();page.get_by_role('heading',name='采集元件照片').wait_for()
  assert page.get_by_test_id('receipt-camera').get_attribute('capture')=='environment'
  assert page.get_by_test_id('receipt-album').get_attribute('capture') is None
  assert page.get_by_test_id('receipt-file').get_attribute('capture') is None
  import struct,zlib
  def chunk(t,d):return struct.pack('!I',len(d))+t+d+struct.pack('!I',zlib.crc32(t+d)&0xffffffff)
  png=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('!2I5B',1,1,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(b'\x00\x33\x66\x99'))+chunk(b'IEND',b'')
  # Check actual activation of the distinct file controls; cancellation must not advance.
  for button,control in [('拍照','receipt-camera'),('从相册选择','receipt-album'),('选择文件','receipt-file')]:
   with page.expect_file_chooser() as fc:page.get_by_role('button',name=button,exact=True).click()
   assert fc.value.element.get_attribute('data-testid')==control
   fc.value.set_files([])
   assert page.get_by_role('heading',name='采集元件照片').is_visible()
  page.get_by_test_id('receipt-album').set_input_files({'name':'album.png','mimeType':'image/png','buffer':png});page.get_by_text('album.png',exact=True).wait_for();assert page.get_by_role('button',name='识别元件',exact=True).is_disabled()
  page.get_by_test_id('receipt-file').set_input_files({'name':'local.png','mimeType':'image/png','buffer':png});page.get_by_text('local.png',exact=True).wait_for();page.get_by_role('button',name='取消录入').click();page.get_by_role('dialog').get_by_role('button',name='继续录入',exact=True).click();page.get_by_text('local.png',exact=True).wait_for();page.get_by_role('button',name='取消录入').click();page.get_by_role('dialog').get_by_role('button',name='放弃录入',exact=True).click()
  # Explicit mock gateway test; no user credentials or external network.
  page.get_by_role('button',name='设置',exact=True).click();page.get_by_text('AI Gateway · 未配置',exact=True).click()
  page.get_by_label('Agent API Base URL').fill(f'http://127.0.0.1:{gateway_server.server_port}/v1');page.get_by_label('API Key',exact=True).fill('fixture-key');page.get_by_label('模型或 Agent ID').fill('fixture-model');page.get_by_role('button',name='测试连接',exact=True).click();page.get_by_role('dialog').get_by_text('连接失败',exact=True).wait_for();page.get_by_role('button',name='测试连接',exact=True).click();page.get_by_role('dialog').get_by_text('文本连接正常',exact=True).wait_for();assert connection_requests==['text-only','text-only'] and requests==[] and enrichment_requests==[];page.get_by_role('button',name='保存配置').click();page.get_by_text('AI Gateway · 文本连接正常',exact=True).wait_for()
  page.get_by_role('button',name='首页',exact=True).click();page.get_by_role('button',name='拍照录入').click();page.get_by_test_id('receipt-camera').set_input_files({'name':'photo.png','mimeType':'image/png','buffer':label_png()});page.get_by_alt_text('待识别元件照片').wait_for();page.wait_for_function("document.querySelector('img[alt=\"待识别元件照片\"]').naturalWidth===560");assert requests==[];page.get_by_role('button',name='识别元件',exact=True).click();page.get_by_text('识别失败，可重试或手动录入。',exact=True).wait_for();assert requests==['valid-photo-post'], requests;page.get_by_role('button',name='识别元件',exact=True).click()
  page.get_by_role('heading',name='核对元件资料').wait_for();page.get_by_alt_text('原始元件照片',exact=True).wait_for();assert page.get_by_label('元件名称',exact=True).input_value()=='AI 33k resistor';assert requests==['valid-photo-post','valid-photo-post'], requests
  page.get_by_text('原始标签文字与编码',exact=True).click();page.get_by_text('qr_code：C123456',exact=True).wait_for();page.get_by_text('code_128：C123456',exact=True).wait_for();assert page.get_by_label('SKU',exact=True).input_value()=='C123456';assert page.get_by_label('元件分类',exact=True).input_value()=='resistor.smd';page.get_by_text('包装标记数量：7 件 · 待确认',exact=True).wait_for();assert page.get_by_role('button',name='核对已有库存').is_disabled();page.get_by_role('button',name='全部确认',exact=True).click();assert page.get_by_role('button',name='核对已有库存').is_enabled();page.get_by_label('容差',exact=True).fill('±5%');assert page.get_by_role('button',name='核对已有库存').is_disabled();page.get_by_label('容差',exact=True).fill('±2%');page.get_by_role('button',name='确认 容差',exact=True).click();page.get_by_label('容差',exact=True).fill('±1%');page.get_by_role('button',name='确认 容差',exact=True).click()
  page.get_by_label('已核对草稿和来源',exact=False).check();page.get_by_role('button',name='核对已有库存').click();page.get_by_role('button',name='确认独立建档').click()
  assert page.get_by_label('本次入库数量').input_value()=='7';page.get_by_role('button',name='确认实际数量',exact=True).click();page.get_by_role('button',name='添加存放位置').click();page.get_by_label('搜索空闲或同元件库位').fill('B-02');page.get_by_role('button',name='选择库位 B-02').click();page.get_by_label('已确认独立档案及实际存放空间',exact=False).check();page.get_by_role('button',name='确认入库',exact=True).click()
  page.get_by_role('button',name='元件',exact=True).click();page.get_by_role('textbox',name='全局搜索').fill('AI 33k');page.get_by_text('7 件',exact=True).wait_for();page.get_by_role('button',name='首页',exact=True).click()
  page.get_by_role('button',name='拍照录入').click();page.get_by_test_id('receipt-camera').set_input_files({'name':'multi-package.png','mimeType':'image/png','buffer':label_png()});page.get_by_role('button',name='识别元件',exact=True).click();page.get_by_role('heading',name='核对元件资料').wait_for();page.get_by_role('button',name='选择包装 1',exact=True).wait_for();page.get_by_role('button',name='选择包装 2',exact=True).wait_for()
  page.screenshot(path=str(artifacts/'ai-intake-multiple-packages.png'),full_page=True)
  for evidence_width,evidence_height in [(768,1024),(1280,900)]:
   page.set_viewport_size({'width':evidence_width,'height':evidence_height});page.wait_for_function('document.documentElement.scrollWidth <= window.innerWidth')
   page.screenshot(path=str(artifacts/f'ai-intake-multiple-packages-{evidence_width}.png'),full_page=True)
  page.set_viewport_size({'width':390,'height':844});page.wait_for_function('document.documentElement.scrollWidth <= window.innerWidth')
  page.get_by_role('button',name='选择包装 1',exact=True).click();assert page.get_by_label('MPN',exact=True).input_value()=='RC0603FR-0710KL';assert page.get_by_label('制造商',exact=True).input_value()=='YAGEO';assert page.get_by_label('SKU',exact=True).input_value()==''
  page.get_by_role('button',name='选择其他包装',exact=True).click();page.get_by_role('button',name='选择包装 2',exact=True).click();assert page.get_by_label('MPN',exact=True).input_value()=='NOBRAND-001';assert page.get_by_label('制造商',exact=True).input_value()=='';assert page.get_by_label('供应商',exact=True).input_value()=='';assert page.get_by_label('SKU',exact=True).input_value()==''
  page.get_by_text('只识别到部分型号',exact=False).wait_for();page.get_by_text('标签分类尚未映射',exact=False).wait_for();page.get_by_text('视觉分类候选：resistor.smd（未自动采用）',exact=True).wait_for();assert page.get_by_label('元件分类',exact=True).input_value()==''
  page.screenshot(path=str(artifacts/'ai-intake-unbranded-unmapped.png'),full_page=True)
  for evidence_width,evidence_height in [(768,1024),(1280,900)]:
   page.set_viewport_size({'width':evidence_width,'height':evidence_height});page.wait_for_function('document.documentElement.scrollWidth <= window.innerWidth')
   page.screenshot(path=str(artifacts/f'ai-intake-unbranded-unmapped-{evidence_width}.png'),full_page=True)
  page.set_viewport_size({'width':390,'height':844});page.wait_for_function('document.documentElement.scrollWidth <= window.innerWidth')
  page.get_by_label('元件分类',exact=True).select_option('resistor.smd');assert page.get_by_text('标签分类尚未映射',exact=False).count()==0
  page.get_by_role('button',name='取消录入').click();page.get_by_role('dialog').get_by_role('button',name='放弃录入',exact=True).click()
  page.get_by_role('button',name='首页',exact=True).click()
  page.get_by_role('button',name='拍照录入').click();page.get_by_test_id('receipt-camera').set_input_files({'name':'bare-fixture.png','mimeType':'image/png','buffer':label_png()});page.get_by_role('button',name='识别元件',exact=True).click()
  page.get_by_text('视觉分类候选：resistor.smd（未自动采用）',exact=True).wait_for();assert page.get_by_label('元件分类',exact=True).input_value()==''
  page.screenshot(path=str(artifacts/'ai-intake-bare-candidate.png'),full_page=True)
  page.get_by_role('button',name='取消录入').click();page.get_by_role('dialog').get_by_role('button',name='放弃录入',exact=True).click()
  # Create an exact source-reviewed record, then enrich only missing fields.
  page.get_by_role('button',name='仓储',exact=True).click();page.get_by_role('button',name='批量建库').click();batch=page.get_by_role('dialog');batch.get_by_label('CSV 内容').fill('name,category,manufacturer,mpn,source_url,param:resistance\nExact 47k,resistor.smd,Example,R-47K,https://example.test/r,47kΩ');batch.get_by_role('button',name='生成批量预览').click();batch.get_by_label('已核对草稿资料',exact=False).check();batch.get_by_role('button',name='确认建档（1）').click();batch.wait_for(state='hidden')
  page.get_by_role('button',name='元件',exact=True).click();page.get_by_role('textbox',name='全局搜索').fill('Exact 47k');page.get_by_text('0 件',exact=True).wait_for();page.locator('button.studio-result').filter(has_text='Exact 47k').click();page.get_by_role('dialog').get_by_role('button',name='补全资料',exact=True).click()
  page.get_by_role('button',name='获取资料',exact=True).click();page.get_by_label('采用 Exact 47k 额定功率').wait_for();assert page.get_by_label('采用 Exact 47k 阻值').is_disabled();page.get_by_label('采用 Exact 47k 额定功率').check();page.get_by_label('采用 Exact 47k 数据手册').check();page.get_by_role('button',name='确认补全（2）').click();page.get_by_role('heading',name='元件',exact=True).wait_for();assert enrichment_requests==['Exact 47k']
  page.locator('button.studio-result').filter(has_text='Exact 47k').click();dialog=page.get_by_role('dialog');dialog.get_by_test_id('detail-rated_power').get_by_text('0.1W',exact=True).wait_for();dialog.get_by_test_id('detail-resistance').get_by_text('47kΩ',exact=True).wait_for();dialog.get_by_text('0 件',exact=True).wait_for();dialog.get_by_text('逐字段资料来源',exact=True).click();dialog.get_by_text('page 3 · https://example.test/r.pdf',exact=True).first.wait_for();dialog.get_by_role('button',name='关闭').click()
  page.get_by_role('button',name='首页',exact=True).click()
  # Two exact records, isolated 429 failure, retry only failed row, review then persist both.
  page.get_by_role('button',name='仓储',exact=True).click();page.get_by_role('button',name='批量建库').click();batch=page.get_by_role('dialog');batch.get_by_label('CSV 内容').fill('name,category,manufacturer,mpn,source_url,param:resistance\nBatch 56k,resistor.smd,Example,R-56K,https://example.test/a,56kΩ\nBatch 68k,resistor.smd,Example,R-68K,https://example.test/b,68kΩ');batch.get_by_role('button',name='生成批量预览').click()
  batch.get_by_label('已核对草稿资料',exact=False).first.wait_for()
  for box in batch.get_by_label('已核对草稿资料',exact=False).all():box.check()
  batch.get_by_role('button',name='确认建档（2）').click();batch.wait_for(state='hidden')
  page.get_by_role('button',name='元件',exact=True).click();page.get_by_label('全局搜索',exact=True).fill('Batch');page.get_by_role('button',name='批量选择',exact=True).click();page.get_by_label('选择 Batch 56k',exact=False).check();page.get_by_label('选择 Batch 68k',exact=False).check();page.get_by_role('button',name='补全资料（2）',exact=True).click()
  page.get_by_role('button',name='获取资料',exact=True).click();page.get_by_text('AI HTTP 429',exact=True).wait_for();page.get_by_role('button',name='重试失败项',exact=True).click();page.get_by_label('采用 Batch 56k 额定功率').check();page.get_by_label('采用 Batch 68k 额定功率').check();assert enrichment_requests.count('Batch 56k')==1 and enrichment_requests.count('Batch 68k')==2
  page.get_by_role('button',name='确认补全（2）',exact=True).click();page.get_by_role('heading',name='元件',exact=True).wait_for()
  for name in ('Batch 56k','Batch 68k'):
   page.get_by_label('全局搜索',exact=True).fill(name);page.locator('button.studio-result').filter(has_text=name).click();dialog=page.get_by_role('dialog');dialog.get_by_test_id('detail-rated_power').get_by_text('0.1W',exact=True).wait_for();dialog.get_by_text('0 件',exact=True).wait_for();dialog.get_by_role('button',name='关闭').click()
  page.get_by_role('button',name='首页',exact=True).click()
  # Occupied split: explicit 100+140 allocation; verify full part stock and persisted layout.
  page.get_by_role('button',name='仓储',exact=True).click();page.get_by_role('button',name='编辑布局').click();dialog=page.get_by_role('dialog');dialog.get_by_role('button',name='A-L1-R1-C1 有库存',exact=True).click();dialog.get_by_role('button',name='拆分',exact=True).click();dialog.get_by_role('button',name='应用拆分').click();dialog.get_by_role('button',name='核对变更').click()
  dialog.get_by_role('heading',name='库存迁移').wait_for();dialog.get_by_label('已确认实际柜体',exact=False).check();assert dialog.get_by_role('button',name='保存布局',exact=True).is_disabled()
  dialog.get_by_role('button',name='添加迁移目标',exact=True).click();dialog.get_by_role('button',name='迁移 A-01 至 A-L1-R1-C1-S1',exact=True).click();dialog.get_by_label('A-01 → A-L1-R1-C1-S1 数量').fill('100');dialog.get_by_role('button',name='添加迁移目标',exact=True).click();dialog.get_by_role('button',name='迁移 A-01 至 A-L1-R1-C1-S2',exact=True).click();assert dialog.get_by_label('A-01 → A-L1-R1-C1-S2 数量').input_value()=='140'
  dialog.get_by_label('已确认实际柜体',exact=False).check();dialog.get_by_role('button',name='保存布局',exact=True).click();dialog.wait_for(state='hidden')
  page.reload();page.get_by_role('button',name='仓储',exact=True).click();page.get_by_role('button',name='A-L1-R1-C1 有库存',exact=True).click();page.get_by_role('dialog').get_by_role('button',name='A-L1-R1-C1-S1 有库存',exact=True).click();page.get_by_role('dialog').get_by_text('RES-001',exact=False).wait_for();page.get_by_role('dialog').get_by_role('button',name='关闭').click()
  page.get_by_role('button',name='元件',exact=True).click();page.get_by_label('全局搜索',exact=True).fill('RES-001');page.get_by_text('300 件',exact=True).wait_for();page.get_by_role('button',name='查看 RES-001').click();page.get_by_role('dialog').get_by_text('A-L1-R1-C1-S1 · 100 件',exact=False).first.wait_for();page.get_by_role('dialog').get_by_role('button',name='关闭').click();page.get_by_role('button',name='首页',exact=True).click()
  # Rename labels only; search new name, retain quantity, receive through the same stable leaf.
  page.get_by_role('button',name='仓储',exact=True).click();page.get_by_role('button',name='柜体设置').click();dialog=page.get_by_role('dialog');dialog.get_by_label('编号前缀').fill('NEW');dialog.get_by_role('button',name='批量修改库位编号',exact=True).click();dialog.get_by_text('NEW-L1-R1-C1-S1',exact=True).wait_for();assert dialog.get_by_role('button',name='确认命名迁移',exact=True).is_disabled();dialog.get_by_label('已确认实物标签按新编号更新').check();dialog.get_by_role('button',name='确认命名迁移',exact=True).click();dialog.wait_for(state='hidden')
  page.reload();page.get_by_role('button',name='仓储',exact=True).click();page.get_by_role('button',name='NEW-L1-R1-C1 有库存',exact=True).click();page.get_by_role('dialog').get_by_role('button',name='NEW-L1-R1-C1-S1 有库存',exact=True).click();page.get_by_role('dialog').get_by_text('RES-001',exact=False).wait_for();page.get_by_role('dialog').get_by_role('button',name='关闭').click()
  page.get_by_role('button',name='元件',exact=True).click();page.get_by_label('全局搜索',exact=True).fill('NEW-L1-R1-C1-S1');page.get_by_text('300 件',exact=True).wait_for()
  page.get_by_role('button',name='首页',exact=True).click();page.get_by_role('button',name='手动录入').click();page.get_by_label('搜索已有元件').fill('NEW-L1-R1-C1-S1');page.get_by_role('button',name='选择 RES-001').click();page.get_by_label('本次入库数量').fill('1');page.get_by_role('button',name='添加存放位置').click();page.get_by_label('搜索空闲或同元件库位').fill('NEW-L1-R1-C1-S1');page.get_by_role('button',name='选择库位 NEW-L1-R1-C1-S1',exact=True).click();page.get_by_label('已核对元件身份',exact=False).check();page.get_by_role('button',name='确认入库',exact=True).click();page.get_by_role('heading',name='数量与存放位置').wait_for(state='hidden');page.get_by_role('button',name='元件',exact=True).click();page.get_by_label('全局搜索',exact=True).fill('NEW-L1-R1-C1-S1');page.get_by_text('301 件',exact=True).wait_for();page.get_by_role('button',name='首页',exact=True).click()
  # Matrix putaway after rename: choose physical drawer and subcompartment, same stable leaf.
  page.get_by_role('button',name='手动录入').click();page.get_by_label('搜索已有元件').fill('RES-001');page.get_by_role('button',name='选择 RES-001').click();page.get_by_label('本次入库数量').fill('2');page.get_by_role('button',name='添加存放位置').click();page.get_by_role('button',name='按矩阵选择',exact=True).click();page.get_by_role('region',name='仓储矩阵').wait_for()
  assert page.get_by_role('button',name='NEW-L1-R1-C2 不可选',exact=True).is_disabled();page.get_by_role('button',name='放大矩阵').click();page.get_by_role('button',name='矩阵向右滚动').click();page.get_by_role('button',name='矩阵向左滚动').click()
  page.get_by_role('button',name='NEW-L1-R1-C1 有库存',exact=True).click();page.get_by_role('dialog').get_by_role('button',name='NEW-L1-R1-C1-S1 有库存',exact=True).click();assert page.get_by_label('NEW-L1-R1-C1-S1 数量').input_value()=='2';page.get_by_label('已核对元件身份',exact=False).check();page.get_by_role('button',name='确认入库',exact=True).click();page.get_by_role('heading',name='数量与存放位置').wait_for(state='hidden')
  page.get_by_role('button',name='元件',exact=True).click();page.get_by_label('全局搜索',exact=True).fill('NEW-L1-R1-C1-S1');page.get_by_text('303 件',exact=True).wait_for();page.get_by_role('button',name='首页',exact=True).click()
  # Create with the default three-way template and expand only the new tier; preserve prior split drawers and prefix.
  page.get_by_role('button',name='仓储',exact=True).click();page.get_by_role('button',name='新建柜体',exact=True).click();dialog=page.get_by_role('dialog');dialog.get_by_label('柜体名称').fill('测试柜 C');dialog.get_by_label('编号前缀').fill('C');dialog.get_by_label('层数',exact=True).fill('2');dialog.get_by_label('列数',exact=True).fill('2');assert dialog.get_by_role('button',name='3 格',exact=True).get_attribute('aria-pressed')=='true';assert dialog.get_by_label('自定义格数').count()==0;dialog.get_by_role('button',name='核对变更').click();dialog.get_by_text('4 个抽屉 · 12 个存储格',exact=False).wait_for();dialog.get_by_label('已确认实际柜体',exact=False).check();dialog.get_by_role('button',name='保存布局',exact=True).click();dialog.wait_for(state='hidden')
  page.get_by_role('button',name='扩容柜体',exact=True).click();dialog=page.get_by_role('dialog');dialog.get_by_label('新增层数').fill('1');dialog.get_by_role('button',name='自定义',exact=True).click();dialog.get_by_label('自定义格数').fill('5');dialog.get_by_role('button',name='核对变更').click();dialog.get_by_text('6 个抽屉 · 22 个存储格',exact=False).wait_for();dialog.get_by_label('已确认实际柜体',exact=False).check();dialog.get_by_role('button',name='保存布局',exact=True).click();dialog.wait_for(state='hidden');page.get_by_role('button',name='C-L1-R3-C1 空闲',exact=True).click();page.get_by_role('dialog').get_by_role('button',name='C-L1-R3-C1-S5 空闲',exact=True).wait_for();page.get_by_role('dialog').get_by_role('button',name='关闭').click()
  page.get_by_role('button',name='C-L1-R1-C1 空闲',exact=True).click();page.get_by_role('dialog').get_by_role('button',name='C-L1-R1-C1-S3 空闲',exact=True).wait_for();assert page.get_by_role('dialog').get_by_role('button',name='C-L1-R1-C1-S4 空闲',exact=True).count()==0;page.get_by_role('dialog').get_by_role('button',name='关闭').click();page.get_by_role('button',name='首页',exact=True).click()
  assert page.evaluate("!Object.values(localStorage).some(v=>v.includes('fixture-key'))")
  page.evaluate('navigator.serviceWorker.ready');page.wait_for_function('!!navigator.serviceWorker.controller');context.set_offline(True);page.reload();page.get_by_role('heading',name='Studio Workspace').wait_for();page.get_by_role('button',name='元件',exact=True).click();page.get_by_role('textbox',name='全局搜索').fill('Historical 22k');page.get_by_text('20 件',exact=True).wait_for();page.get_by_label('全局搜索',exact=True).fill('10k resistor');page.get_by_text('0 件',exact=True).wait_for();page.get_by_role('button',name='首页',exact=True).click();assert not errors,errors
  b.close()
finally: server.shutdown();gateway_server.shutdown()
print('PASS: React navigation, search, strict specification filters, unknown candidates, matrix, split receipt, persistent synthetic receipt, independent camera/album/file inputs, mocked AI review and offline shell (synthetic data).')
