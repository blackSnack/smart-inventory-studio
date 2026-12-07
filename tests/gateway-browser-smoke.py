"""Actual Gateway HTTPS + packaged-mode PWA against synthetic loopback services only."""
import base64, hashlib, json, socket, ssl, subprocess, tempfile, time, os, shutil
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
from urllib.parse import urlparse, parse_qs
from urllib.request import urlopen
from playwright.sync_api import sync_playwright, expect
from photo_intake_fixture import label_png, response_label, completion
from gateway_case_evidence import CaseEvidence, PREPARE, EXECUTE
from gateway_ai_intake_cases import ai_intake_slices, ai_receipt_slices

API_VERSION=int(os.environ.get('STUDIO_INVENTREE_API_VERSION','570'))
if API_VERSION not in (232,570):
    raise SystemExit('STUDIO_INVENTREE_API_VERSION must be 232 or 570')
LEGACY_API=API_VERSION==232
TEMPLATE_PATH='/api/part/parameter/template/' if LEGACY_API else '/api/parameter/template/'
PARAMETER_PATH='/api/part/parameter/' if LEGACY_API else '/api/parameter/'
METADATA_PATH='/api/stock/location/{id}/metadata/' if LEGACY_API else '/api/metadata/stocklocation/{id}/'

class VersionedCaseEvidence(CaseEvidence):
    def finish(self, *, gateway=(), upstream=(), inventory_writes):
        assert self.active is not None
        case,g,u=self.active
        browser,provider=self.gateway[g:],self.upstream[u:]
        self._require(browser,gateway,'gateway')
        self._require(provider,upstream,'upstream')
        mutations=[e for e in provider if e[0] in ('POST','PUT','PATCH','DELETE') and e[1].startswith('/api/')]
        assert len(mutations)==inventory_writes,(case,inventory_writes,mutations)
        print('CASE PASS '+json.dumps({'case':case,'apiVersion':API_VERSION,
              'gateway':self._counts(browser),'upstream':self._counts(provider),
              'inventoryWrites':len(mutations)},ensure_ascii=False),flush=True)
        self.completed.append(case)
        self.active=None

case_evidence=VersionedCaseEvidence()
suite_passed=False

ROOT=Path(__file__).resolve().parents[1]
lifecycle={'supplier_part':None,'purchase_order':None,'sales_order':None,'owner':None,'customer':None,'parent':None,'belongs_to':None,'consumed_by':None,'packaging':'','expiry_date':None,'allocated':'0','in_stock':True,'is_building':False,'child_items':0,'installed_items':0,'build':None}
stocks=[{'pk':9,'part':42,'location':2,'quantity':'10','batch':'B1','serial':None,'status':10,**lifecycle}]
locations=[{'pk':1,'name':'Cabinet','parent':None,'structural':True,'external':False},{'pk':2,'name':'A-01','parent':1,'structural':False,'external':False},{'pk':3,'name':'A-02','parent':1,'structural':False,'external':False}]
categories=[{'pk':1,'name':'Root','parent':None,'description':'','structural':True},{'pk':11,'name':'Resistors','parent':1,'description':'','structural':False}]
templates=[{'pk':5,'name':'Resistance','units':'Ω','description':'','checkbox':False,'choices':''}]
if not LEGACY_API:
    templates[0].update({'model_type':'part.part','enabled':True,'selectionlist':None})
part={'pk':42,'name':'Fixture resistor','IPN':'R-01','description':'Fixture','category':11,'active':True,'trackable':False,'virtual':False}
schema_paths=['/api/part/{id}/','/api/part/','/api/part/category/','/api/part/category/{id}/','/api/part/category/parameters/',PARAMETER_PATH,TEMPLATE_PATH,'/api/stock/location/','/api/stock/','/api/company/','/api/company/part/manufacturer/','/api/company/part/','/api/attachment/']
if LEGACY_API:
    schema_paths.append('/api/stock/location/{id}/metadata/')
else:
    schema_paths.append('/api/metadata/{model}/{id}/')
schema={'openapi':'3.0.3','paths':{p:{'get':{}} for p in schema_paths}}
for path in ('/api/part/','/api/part/category/',TEMPLATE_PATH):
    schema['paths'][path]['post']={}
parts=[part]; definition_writes=[]
relations=[]; association_writes=[]; parameters=[]; attachments=[]; enrichment_writes=[]
schema['paths']['/api/attachment/']['post']={}
schema['paths']['/api/part/category/parameters/']['post']={}
schema['paths'][PARAMETER_PATH]['post']={}
schema['paths'][PARAMETER_PATH+'{id}/']={'patch':{}}
schema['paths'][TEMPLATE_PATH+'{id}/']={'get':{}}
schema['paths']['/api/stock/']['post']={}
schema['paths']['/api/stock/transfer/']={'post':{}}
schema['paths']['/api/stock/merge/']={'post':{}}
merges=[]
schema['paths']['/api/stock/location/']['post']={}
schema['paths']['/api/stock/location/{id}/']={'get':{},'patch':{}}
location_writes=[]; extra_metadata={}
if LEGACY_API:
    schema['paths']['/api/stock/location/{id}/metadata/']={'get':{},'patch':{}}
else:
    schema['paths']['/api/metadata/{model}/{id}/']={'get':{},'patch':{}}
metadata={'unrelated':'preserve'}; metadata_writes=[]
writes=[]; transfers=[]; ai_calls=[]; ai_overrides=[]; upstream_errors=[]
identity_fixture={'mode':'normal','extra':[]}
class Fixture(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def reply(self,data,status=200):
        case_evidence.upstream_response(self.command,self.path,status)
        payload=json.dumps(data,ensure_ascii=False).encode()
        self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(payload)));self.end_headers();self.wfile.write(payload)
    def do_GET(self):
        try:
            assert self.headers.get('Authorization')=='Token synthetic-native'
            path=urlparse(self.path).path;q=parse_qs(urlparse(self.path).query)
            if path=='/api/':data={'server':'InvenTree','version':'0.16.7' if LEGACY_API else '1.7.4','apiVersion':API_VERSION}
            elif path=='/api/user/me/':data={'pk':1}
            elif path=='/api/schema/':data=schema
            elif path=='/api/stock/location/':data=locations
            elif path.startswith('/api/stock/location/') and path.split('/')[-2].isdigit():data=next(x for x in locations if str(x['pk'])==path.split('/')[-2])
            elif path.startswith('/api/metadata/stocklocation/') or (LEGACY_API and path.startswith('/api/stock/location/') and path.endswith('/metadata/')):
                location_id=path.rstrip('/').split('/')[-2] if LEGACY_API else path.split('/')[-2]
                data={'metadata':metadata if location_id=='1' else extra_metadata.get(location_id,{})}
            elif path=='/api/part/category/':data=categories
            elif path==TEMPLATE_PATH:data=templates
            elif path.startswith(TEMPLATE_PATH) and path.split('/')[-2].isdigit():data=next(x for x in templates if str(x['pk'])==path.split('/')[-2])
            elif path=='/api/part/':data=[x for x in parts if 'IPN' not in q or x['IPN']==q['IPN'][0]]
            elif path.startswith('/api/part/category/') and path.split('/')[-2].isdigit():data=next(x for x in categories if str(x['pk'])==path.split('/')[-2])
            elif path.startswith('/api/part/') and path.split('/')[-2].isdigit():data=next(x for x in parts if str(x['pk'])==path.split('/')[-2])
            elif path.startswith('/api/metadata/stockitem/') or (LEGACY_API and path.startswith('/api/stock/') and path.endswith('/metadata/')):data={'metadata':{}}
            elif path=='/api/stock/test/' or path=='/api/note/':data=[]
            elif path.startswith('/api/stock/') and path.split('/')[-2].isdigit():data={**next(x for x in stocks if str(x['pk'])==path.split('/')[-2]),'build':None,'purchase_price':None,'link':'','barcode_hash':'','tags':[],'notes':'','status_custom_key':10,'delete_on_deplete':True}
            elif path=='/api/stock/':
                data=[x for x in stocks if ('location' not in q or str(x['location'])==q['location'][0]) and ('part' not in q or str(x['part'])==q['part'][0])]
                if 'in_stock' in q:data=[x for x in data if str(bool(x.get('in_stock'))).lower()==q['in_stock'][0]]
            elif path=='/api/company/part/manufacturer/':
                if identity_fixture['mode']=='fail':self.reply({'error':'synthetic identity index unavailable'},503);return
                if identity_fixture['mode']=='delay':
                    identity_fixture['entered'].set()
                    if not identity_fixture['release'].wait(10):self.reply({'error':'synthetic identity delay expired'},504);return
                data=[{'pk':21,'part':42,'manufacturer':3,'manufacturer_detail':{'pk':3,'name':'Fixture Maker'},'MPN':'FIX-10K'},*identity_fixture['extra']]
                if 'part' in q:data=[x for x in data if str(x['part'])==q['part'][0]]
            elif path=='/api/part/category/parameters/':data=relations
            elif path==PARAMETER_PATH:
                if LEGACY_API:
                    assert not {'model_id','model_type'}&q.keys()
                    data=[x for x in parameters if ('part' not in q or str(x['part'])==q['part'][0]) and ('template' not in q or str(x['template'])==q['template'][0])]
                else:
                    assert not {'part'}&q.keys() and ('model_type' not in q or q['model_type']==['part.part'])
                    data=[x for x in parameters if ('model_id' not in q or str(x['model_id'])==q['model_id'][0]) and ('template' not in q or str(x['template'])==q['template'][0])]
            elif path=='/api/attachment/':
                assert q.get('model_type') in (['part'],['stockitem']) and 'model_id' in q
                data=[x for x in attachments if x['model_type']==q['model_type'][0] and str(x['model_id'])==q['model_id'][0]]
            elif path in ('/api/company/','/api/company/part/'):data=[]
            else:raise AssertionError(path)
            self.reply(data)
        except Exception as e:upstream_errors.append(str(e));self.reply({'error':'fixture rejected'},400)
    def do_POST(self):
        try:
            body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            if self.path=='/v1/chat/completions':
                assert self.headers.get('Authorization')=='Bearer synthetic-agent'
                assert body['model']=='fixture-model';ai_calls.append(body)
                if ai_overrides:
                    mode,payload,status,entered,release,*signals=ai_overrides.pop(0)
                    finished=signals[0] if signals else None
                    if mode in ('delay','timeout'):
                        entered.set()
                        assert release.wait(80 if mode=='timeout' else 20),'synthetic delay was not released'
                        try:self.reply(payload,status)
                        except (BrokenPipeError,ConnectionResetError):pass # expected cancelled socket
                        finally:
                            if finished:finished.set()
                    else:
                        self.reply(payload,status)
                        if finished:finished.set()
                    return
                if isinstance(body['messages'][-1]['content'],list):self.reply(completion(response_label()))
                else:self.reply(completion('OK'))
                return
            assert self.headers.get('Authorization')=='Token synthetic-native'
            if self.path=='/api/part/category/parameters/':
                if LEGACY_API:
                    assert set(body)=={'category','parameter_template','default_value'}
                    template_id=body['parameter_template']
                    relation_key='parameter_template'
                    detail_key='parameter_template_detail'
                else:
                    assert set(body)=={'category','template','default_value'}
                    template_id=body['template']
                    relation_key='template'
                    detail_key='template_detail'
                assert any(str(x['pk'])==str(body['category']) for x in categories)
                assert any(str(x['pk'])==str(template_id) for x in templates)
                assert not any(str(x['category'])==str(body['category']) and str(x.get('parameter_template',x.get('template')))==str(template_id) for x in relations)
                template=next(x for x in templates if str(x['pk'])==str(template_id))
                row={'pk':max([x['pk'] for x in relations]+[0])+1,'category':body['category'],relation_key:template_id,'default_value':body['default_value'],detail_key:template}
                relations.append(row);association_writes.append((self.path,body));self.reply(row,201);return
            if self.path in ('/api/part/','/api/part/category/',TEMPLATE_PATH):
                rows={'/api/part/':parts,'/api/part/category/':categories,TEMPLATE_PATH:templates}[self.path]
                row={'pk':max(x['pk'] for x in rows)+1,**body};rows.append(row);definition_writes.append((self.path,body));self.reply(row,201);return
            if self.path==PARAMETER_PATH:
                if LEGACY_API:
                    assert set(body)=={'part','template','data'}
                    part_id=body['part']
                    assert any(x['pk']==part_id for x in parts) and any(x['pk']==body['template'] for x in templates)
                    assert not any(x['part']==part_id and x['template']==body['template'] for x in parameters)
                    row={'pk':max([x['pk'] for x in parameters]+[0])+1,**body}
                else:
                    assert set(body)=={'model_type','model_id','template','data'} and body['model_type']=='part.part'
                    part_id=body['model_id']
                    assert any(x['pk']==part_id for x in parts) and any(x['pk']==body['template'] for x in templates)
                    assert not any(x['model_id']==part_id and x['template']==body['template'] for x in parameters)
                    row={'pk':max([x['pk'] for x in parameters]+[0])+1,**body,'note':''}
                parameters.append(row);enrichment_writes.append((self.path,body));self.reply(row,201);return
            if self.path=='/api/attachment/':
                assert set(body)=={'model_type','model_id','link','comment'} and body['model_type']=='part'
                assert any(x['pk']==body['model_id'] for x in parts) and body['link'].startswith('https://example.test/')
                row={'pk':max([x['pk'] for x in attachments]+[0])+1,**body,'attachment':None};attachments.append(row);enrichment_writes.append((self.path,body));self.reply(row,201);return
            if self.path=='/api/stock/location/':
                row={'pk':max(x['pk'] for x in locations)+1,**body};locations.append(row);location_writes.append(body);self.reply(row,201);return
            if self.path=='/api/stock/merge/':
                assert body['allow_mismatched_suppliers'] is False and body['allow_mismatched_status'] is False
                from decimal import Decimal
                keep=next(x for x in stocks if x['pk']==body['items'][0]['item'])
                removed=[x['item'] for x in body['items'][1:]]
                keep['quantity']=str(Decimal(keep['quantity'])+sum(Decimal(x['quantity']) for x in stocks if x['pk'] in removed))
                assert keep['location']==body['location'];stocks[:]=[x for x in stocks if x['pk'] not in removed];merges.append(body);self.reply(body,201);return
            if self.path=='/api/stock/transfer/':
                assert len(body['items'])==1
                if LEGACY_API:assert 'merge' not in body['items'][0]
                else:assert body['items'][0].get('merge') is False and 'merge' in body['items'][0]
                move=body['items'][0];item=next(x for x in stocks if x['pk']==move['pk'])
                from decimal import Decimal
                quantity=Decimal(move['quantity']);remaining=Decimal(item['quantity'])-quantity
                assert quantity>0 and remaining>=0 and item['location']!=body['location']
                transfers.append(body)
                if remaining:
                    stocks.append({**item,'pk':max(x['pk'] for x in stocks)+1,'parent':item['pk'],'location':body['location'],'quantity':str(quantity),'child_items':0})
                    item['quantity']=str(remaining);item['child_items']+=1
                else:item['location']=body['location']
                self.reply(body,201);return
            assert self.path=='/api/stock/'
            writes.append(body);row={'pk':max(100+len(writes),max(x['pk'] for x in stocks)+1),**body,'batch':None,'serial':None,'status':10,**lifecycle};stocks.append(row);self.reply(row if LEGACY_API else [row],201)
        except Exception as e:upstream_errors.append(str(e));self.reply({'error':'fixture rejected'},400)

    def do_PATCH(self):
        try:
            assert self.headers.get('Authorization')=='Token synthetic-native'
            if self.path.startswith(PARAMETER_PATH) and self.path.split('/')[-2].isdigit():
                row=next(x for x in parameters if str(x['pk'])==self.path.split('/')[-2]);body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                assert set(body)=={'data'} and not row['data'].strip();row.update(body);enrichment_writes.append((self.path,body));self.reply(row);return
            assert (self.path.startswith('/api/stock/location/') and self.path.endswith('/metadata/')) if LEGACY_API else self.path.startswith('/api/metadata/stocklocation/')
            root=self.path.rstrip('/').split('/')[-2] if LEGACY_API else self.path.split('/')[-2]
            body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            if root=='1':
                assert body['metadata']['unrelated']=='preserve'
                metadata_writes.append(body);metadata.clear();metadata.update(body['metadata'])
            else:extra_metadata[root]=body['metadata']
            self.reply({'metadata':body['metadata']})
        except Exception as e:upstream_errors.append(str(e));self.reply({'error':'fixture rejected'},400)

with tempfile.TemporaryDirectory(prefix='studio-gateway-browser-') as tmp:
    data=Path(tmp)/'data';config=Path(tmp)/'config.json'
    fixture=ThreadingHTTPServer(('127.0.0.1',0),Fixture);Thread(target=fixture.serve_forever,daemon=True).start()
    upstream='http://127.0.0.1:'+str(fixture.server_port)
    with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
    origin='https://127.0.0.1:'+str(port)
    config.write_text(json.dumps({'host':'127.0.0.1','port':port,'dataDir':str(data),'tls':{'mode':'local-ca'}}))
    lcsc_evidence=Path(tmp)/'lcsc-evidence.jsonl';lcsc_evidence.write_text('')
    gateway_env=dict(os.environ);gateway_env['STUDIO_LCSC_EVIDENCE']=str(lcsc_evidence)
    proc=subprocess.Popen(['node',str(ROOT/'tests/gateway-lcsc-browser-host.mjs'),str(config)],cwd=ROOT,env=gateway_env,stdout=subprocess.DEVNULL)
    public=None
    try:
        # Validate actual TLS with the generated CA. Browser trust is scoped to a
        # temporary NSS profile or one browser process; host trust stores are untouched.
        for _ in range(120):
            try:
                ca=ssl.create_default_context(cafile=str(data/'tls/root-ca.crt'))
                with urlopen(origin+'/api/v1/health',context=ca,timeout=1) as resp:assert json.load(resp)['service']=='smart-inventory-gateway'
                break
            except (OSError,ValueError):
                if proc.poll() is not None:raise AssertionError('Gateway exited')
                time.sleep(.25)
        else:raise AssertionError('Gateway did not start')
        root_ca=data/'tls/root-ca.crt'
        public_dir=Path(tmp)/'public';public_dir.mkdir()
        shutil.copyfile(ROOT/'index.html',public_dir/'index.html')
        shutil.copytree(Path(os.environ['STUDIO_PAGES_DIST']),public_dir/'react-preview')
        public=ThreadingHTTPServer(('127.0.0.1',0),partial(SimpleHTTPRequestHandler,directory=str(public_dir)))
        tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);tls.load_cert_chain(str(data/'tls/server.crt'),str(data/'tls/server.key'));public.socket=tls.wrap_socket(public.socket,server_side=True)
        Thread(target=public.serve_forever,daemon=True).start()
        public_origin='https://127.0.0.1:'+str(public.server_port)
        with sync_playwright() as p, case_evidence.failure_capture(lambda: page):
            browser_name=os.environ.get('STUDIO_BROWSER','chromium')
            if browser_name not in ('chromium','firefox','webkit'):raise RuntimeError('unsupported STUDIO_BROWSER')
            browser_type=getattr(p,browser_name)
            browser_home=Path(tmp)/'browser-home';browser_home.mkdir()
            browser_env=dict(os.environ);browser_env['HOME']=str(browser_home)
            if browser_name=='webkit':
                raise RuntimeError('Linux WebKit has no isolated custom-CA trust profile; refusing TLS bypass or trust-store mutation')
            if browser_name=='chromium':
                nss=browser_home/'.pki'/'nssdb';nss.mkdir(parents=True)
                subprocess.run(['certutil','-N','-d','sql:'+str(nss),'--empty-password'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
                subprocess.run(['certutil','-A','-d','sql:'+str(nss),'-n','Smart Inventory Gateway Test Root','-t','C,,','-i',str(root_ca)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
                browser=browser_type.launch(env=browser_env)
                context=browser.new_context(viewport={'width':390,'height':844})
            elif browser_name=='firefox':
                profile=Path(tmp)/'firefox-profile';profile.mkdir()
                subprocess.run(['certutil','-N','-d','sql:'+str(profile),'--empty-password'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
                subprocess.run(['certutil','-A','-d','sql:'+str(profile),'-n','Smart Inventory Gateway Test Root','-t','C,,','-i',str(root_ca)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
                context=browser_type.launch_persistent_context(str(profile),headless=True,env=browser_env,viewport={'width':390,'height':844})
                browser=None
            else:
                browser=browser_type.launch(env=browser_env)
                context=browser.new_context(viewport={'width':390,'height':844})
            page=context.new_page();page.set_default_timeout(25000)
            page.on('response',lambda res:case_evidence.browser_response(res,origin))
            case_evidence.begin('GW-01')
            page.goto(public_origin+'/')
            page.wait_for_url(public_origin+'/react-preview/')
            page.get_by_role('button',name='设置',exact=True).click()
            page.get_by_label('Gateway HTTPS 地址').fill(origin)
            before=[]
            page.on('request',lambda req:before.append(req.url) if req.url.startswith(origin+'/api/') and page.url.startswith(public_origin) else None)
            page.get_by_role('button',name='保存地址并连接 Gateway').click()
            page.wait_for_url(origin+'/')
            assert not before,before
            errors=[];off_origin=[];page.on('pageerror',lambda e:errors.append(str(e)))
            page.on('request',lambda req:off_origin.append(req.url) if req.url.startswith(('http://','https://')) and not req.url.startswith(origin+'/') else None)
            diagnostics=[]
            page.on('console',lambda msg:diagnostics.append(msg.type+': '+msg.text) if msg.type=='error' else None)
            page.on('requestfailed',lambda req:diagnostics.append(req.url+' '+str(req.failure)))
            page.on('response',lambda res:diagnostics.append(str(res.status)+' '+res.url) if res.status>=400 else None)
            try:
                page.get_by_label('首次配置令牌').wait_for()
                assert page.get_by_text('本地 Gateway · 未登录',exact=True).is_visible()
            except Exception:
                print('Gateway startup diagnostics:',diagnostics,errors)
                print('Initial page:',page.locator('body').inner_text()[:1500])
                raise
            page.get_by_label('首次配置令牌').fill((data/'setup-token.txt').read_text().strip())
            page.get_by_label('设置管理员密码').fill('synthetic-admin-password')
            page.get_by_role('button',name='完成初始化').click()
            def configure(provider,url,secret):
                panel=page.get_by_role('heading',name=provider,exact=True).locator('..').locator('..')
                panel.get_by_role('button',name='配置连接').click()
                dialog=page.get_by_role('dialog',name='配置 '+provider)
                dialog.get_by_label('服务地址').fill(url)
                dialog.get_by_label('API Token' if provider=='InvenTree' else 'API Key').fill(secret)
                if provider=='AI Agent':dialog.get_by_label('模型或 Agent ID').fill('fixture-model')
                assert dialog.get_by_role('button',name='保存',exact=True).is_disabled()
                dialog.get_by_label('我确认此上游位于可信局域网',exact=False).check()
                dialog.get_by_role('button',name='保存',exact=True).click()
                dialog.wait_for(state='hidden')
                panel.get_by_role('button',name='测试连接').click()
                panel.get_by_text('只读连接通过' if provider=='InvenTree' else '文本连接通过',exact=True).wait_for()
            configure('InvenTree',upstream+'/','synthetic-native')
            configure('AI Agent',upstream+'/v1','synthetic-agent')
            lcsc_panel=page.get_by_role('heading',name='LCSC 官方 API',exact=True).locator('..').locator('..')
            lcsc_panel.get_by_role('button',name='配置连接').click()
            lcsc_dialog=page.get_by_role('dialog',name='配置 LCSC 官方 API')
            assert lcsc_dialog.get_by_role('button',name='保存',exact=True).is_disabled()
            lcsc_dialog.get_by_label('LCSC API Key').fill('synthetic-lcsc-key')
            lcsc_dialog.get_by_label('LCSC API Secret').fill('synthetic-lcsc-secret')
            lcsc_dialog.get_by_role('button',name='保存',exact=True).click()
            lcsc_dialog.wait_for(state='hidden')
            page.get_by_role('button',name='退出登录').click()
            page.get_by_label('管理员密码',exact=True).fill('synthetic-admin-password')
            page.get_by_role('button',name='登录 Gateway').click()
            page.get_by_text('已连接 · 只读',exact=True).wait_for()
            case_evidence.finish(gateway=[('POST','/api/v1/setup'),('PUT','/api/v1/admin/connections/inventree'),('PUT','/api/v1/admin/connections/ai'),('PUT','/api/v1/admin/connections/lcsc'),('POST','/api/v1/auth/login')],upstream=[('GET','/api/'),('POST','/v1/chat/completions')],inventory_writes=0)
            case_evidence.begin('READ-01')
            page.get_by_role('button',name='仓储',exact=True).click()
            assert page.get_by_role('button',name='库存转移 / 拆分',exact=True).is_disabled()
            page.get_by_role('button',name='A-01 (2) 查看库存').click()
            location_dialog=page.get_by_role('dialog',name='库位库存详情')
            location_dialog.get_by_text('库存 #9 · 10 件',exact=True).wait_for()
            assert location_dialog.get_by_role('button',name='移库 / 拆分').is_disabled()
            location_dialog.get_by_role('button',name='关闭').click()
            assert not writes and not transfers
            page.get_by_role('button',name='首页',exact=True).click()
            page.get_by_label('全局库存搜索').fill('R-01')
            page.get_by_role('button',name='搜索',exact=True).click()
            page.get_by_text('找到 1 种元件',exact=True).wait_for()
            page.get_by_text('10 件',exact=True).wait_for()
            page.get_by_role('button',name='查看 R-01 详情').click()
            part_dialog=page.get_by_role('dialog',name='元件详情')
            part_dialog.get_by_role('button',name='读取库存条目').click()
            part_dialog.get_by_text('库存 #9 · 10 件',exact=True).wait_for()
            assert part_dialog.get_by_role('button',name='移库 / 拆分').is_disabled()
            part_dialog.get_by_role('button',name='关闭').click()
            case_evidence.finish(gateway=[('GET','/api/v1/parts'),('GET','/api/v1/parts/42'),('GET','/api/v1/stock')],upstream=[('GET','/api/part/'),('GET','/api/stock/')],inventory_writes=0)
            case_evidence.begin('AI-01')
            page.get_by_role('button',name='首页',exact=True).click()
            page.get_by_test_id('receipt-file').set_input_files({'name':'synthetic.png','mimeType':'image/png','buffer':label_png()})
            with page.expect_response(lambda r:r.url==origin+'/api/v1/photo-intake/recognize') as recognized:
                page.get_by_role('button',name='发送照片并获取草稿').click()
            assert recognized.value.ok,recognized.value.text()
            photo_evidence=recognized.value.json()['evidence']
            decoded={(item['format'],item['raw']) for item in photo_evidence['codes']}
            assert ('qr_code','C123456') in decoded and ('code_128','C123456') in decoded,decoded
            assert photo_evidence['draft'].get('sku')!='C123456','locally decoded raw code must not silently replace the reviewed SKU'
            page.get_by_role('button',name='原始数据').click()
            evidence_dialog=page.get_by_role('dialog',name='原始识别数据')
            evidence_dialog.get_by_text('原始标签文字与编码',exact=True).click()
            evidence_dialog.get_by_text('qr_code：C123456',exact=True).wait_for()
            evidence_dialog.get_by_text('code_128：C123456',exact=True).wait_for()
            evidence_dialog.get_by_role('button',name='关闭').first.click()
            assert len(ai_calls)>=2
            assert any(isinstance(c['messages'][-1]['content'],list) and any(x.get('type')=='image_url' and x['image_url']['url'].startswith('data:image/jpeg;base64,') for x in c['messages'][-1]['content']) for c in ai_calls)
            case_evidence.finish(gateway=[('POST','/api/v1/photo-intake/recognize')],upstream=[('POST','/v1/chat/completions')],inventory_writes=0)
            ai_intake_slices(page,origin,ai_calls,ai_overrides,stocks,writes,definition_writes,API_VERSION)
            case_evidence.begin('STOCK-01')
            def activate():
                page.get_by_role('button',name='设置',exact=True).click()
                page.get_by_text('已连接 · 只读',exact=True).wait_for()
                page.get_by_label('确认当前配置是独立、可丢弃的回环测试实例').check()
                page.get_by_role('button',name='验证写入验收权限').click()
                page.get_by_text('已连接 · 隔离验收',exact=True).wait_for()
                page.get_by_role('button',name='首页',exact=True).click()
                page.get_by_role('button',name='已有元件入库',exact=True).click()
            activate()
            page.get_by_label('查找真实元件').fill('R-01')
            page.get_by_role('button',name='搜索',exact=True).click()
            page.get_by_label('元件',exact=True).select_option('42')
            page.get_by_label('总入库数量').fill('3')
            page.get_by_label('库位',exact=True).select_option('2')
            page.get_by_label('数量',exact=True).fill('3')
            page.get_by_role('button',name='读取基线并生成审核').click()
            page.get_by_role('heading',name='本次变更审核').wait_for()
            assert not writes
            page.reload();activate()
            page.get_by_role('button',name='读取并审核下一项').click()
            page.get_by_role('heading',name='本次变更审核').wait_for()
            assert page.get_by_role('button',name='确认执行本项').is_disabled()
            for label in ['已确认这是独立的可丢弃测试实例','已核对 Token 权限','已核对元件身份','允许对该测试实例执行']:
                page.get_by_label(label,exact=False).check()
            page.get_by_role('button',name='确认执行本项').click()
            page.get_by_text('本项已读回验证。',exact=True).wait_for()
            assert writes==[{'part':42,'location':2,'quantity':3}]
            assert any(x['part']==42 and x['location']==2 and str(x['quantity'])=='3' for x in stocks)
            case_evidence.finish(gateway=[PREPARE,EXECUTE,('POST','/api/v1/native-context/queue')],upstream=[('POST','/api/stock/'),('GET','/api/stock/')],inventory_writes=1)
            case_evidence.begin('DEF-01')
            # Definition operations use their normal Part page entries, not the generic acceptance selector.
            page.get_by_role('button',name='返回库存',exact=True).click()
            page.get_by_role('button',name='元件',exact=True).click()
            page.get_by_role('button',name='创建分类',exact=True).click()
            page.get_by_label('上级分类').select_option('1')
            page.get_by_label('分类名称').fill('Fixture components')
            def approve_definition():
                count=len(definition_writes)
                with page.expect_response(lambda r:r.url==origin+'/api/v1/native/prepare' and r.request.method=='POST') as prep:
                    page.get_by_role('button',name='读取基线并生成审核').click()
                assert prep.value.ok,prep.value.text()
                page.get_by_role('heading',name='本次变更审核').wait_for()
                assert len(definition_writes)==count
                assert page.get_by_role('button',name='确认执行本项').is_disabled()
                for label in ['已确认这是独立的可丢弃测试实例','已核对 Token 权限','已核对元件身份','允许对该测试实例执行']:
                    page.get_by_label(label,exact=False).check()
                page.get_by_role('button',name='确认执行本项').click()
                page.get_by_text('本项已读回验证。',exact=True).wait_for()
                assert len(definition_writes)==count+1
            approve_definition()
            assert categories[-1]=={'pk':12,'name':'Fixture components','parent':1,'description':'','structural':False}
            case_evidence.finish(gateway=[PREPARE,EXECUTE],upstream=[('POST','/api/part/category/'),('GET','/api/part/category/')],inventory_writes=1)
            case_evidence.begin('DEF-02')
            page.get_by_role('button',name='返回库存',exact=True).click()
            page.get_by_role('button',name='创建参数模板',exact=True).click()
            page.get_by_label('模板名称').fill('Fixture rating')
            page.get_by_label('单位').fill('V')
            approve_definition()
            expected_template={'pk':6,'name':'Fixture rating','units':'V','description':'','checkbox':False,'choices':''}
            if not LEGACY_API:expected_template.update({'model_type':'part.part','enabled':True,'selectionlist':None})
            assert templates[-1]==expected_template
            case_evidence.finish(gateway=[PREPARE,EXECUTE],upstream=[('POST',TEMPLATE_PATH),('GET',TEMPLATE_PATH)],inventory_writes=1)
            case_evidence.begin('DEF-03')
            page.get_by_role('button',name='返回库存',exact=True).click()
            page.get_by_role('button',name='新元件 / 批量建档',exact=True).click()
            page.get_by_label('分类',exact=True).select_option('12')
            for i in range(2):
                page.get_by_label('新 IPN').fill('FIX-BATCH-'+str(i))
                page.get_by_label('元件名称').fill('Fixture part '+str(i))
                page.get_by_role('button',name='加入批量建档').click()
            approve_definition()
            page.get_by_role('button',name='读取并审核下一项').click()
            page.get_by_role('heading',name='本次变更审核').wait_for()
            assert len(definition_writes)==3
            for label in ['已确认这是独立的可丢弃测试实例','已核对 Token 权限','已核对元件身份','允许对该测试实例执行']:
                page.get_by_label(label,exact=False).check()
            page.get_by_role('button',name='确认执行本项').click()
            page.get_by_text('本项已读回验证。',exact=True).wait_for()
            assert len(definition_writes)==4 and [x['IPN'] for x in parts[1:]]==['FIX-BATCH-0','FIX-BATCH-1']
            assert len(stocks)==2 and len(writes)==1
            assert page.get_by_text('FIX-BATCH-0 · Fixture part 0',exact=True).count()==0
            assert page.get_by_text('FIX-BATCH-1 · Fixture part 1',exact=True).count()==0
            case_evidence.finish(gateway=[PREPARE,EXECUTE],upstream=[('POST','/api/part/'),('GET','/api/part/42/|/api/part/[0-9]+/')],inventory_writes=2)
            def transfer(stock_id,quantity,split):
                case_evidence.begin('STOCK-03' if split else 'STOCK-02')
                page.get_by_role('button',name='返回库存',exact=True).click()
                page.get_by_role('button',name='仓储',exact=True).click()
                page.get_by_role('button',name='A-01 (2) 查看库存').click()
                dialog=page.get_by_role('dialog',name='库位库存详情')
                row=dialog.get_by_text('库存 #'+str(stock_id)+' · '+('3' if split else '10')+' 件',exact=True).locator('../..')
                row.get_by_role('button',name='移库 / 拆分').click()
                expect(page.get_by_label('来源库位',exact=True)).to_have_value('2')
                page.get_by_role('button',name='读取库存条目').click()
                expect(page.get_by_label('库存条目',exact=True)).to_have_value(str(stock_id))
                page.get_by_label('目标库位',exact=True).select_option('3')
                page.get_by_label('转移数量',exact=True).fill(quantity)
                if split:page.get_by_label('确认部分库存拆分',exact=False).check()
                count=len(transfers)
                with page.expect_response(lambda r:r.url==origin+'/api/v1/native/prepare' and r.request.method=='POST') as prep:
                    page.get_by_role('button',name='读取基线并生成审核').click()
                assert prep.value.ok,prep.value.text()
                page.get_by_role('heading',name='本次变更审核').wait_for()
                assert len(transfers)==count
                assert page.get_by_role('button',name='确认执行本项').is_disabled()
                for label in ['已确认这是独立的可丢弃测试实例','已核对 Token 权限','已核对元件身份','允许对该测试实例执行']:
                    page.get_by_label(label,exact=False).check()
                with page.expect_response(lambda r:r.url.startswith(origin+'/api/v1/native/') and r.url.endswith('/execute') and r.request.method=='POST') as sent:
                    page.get_by_role('button',name='确认执行本项').click()
                assert sent.value.ok,sent.value.text()
                page.get_by_text('本项已读回验证。',exact=True).wait_for()
                assert len(transfers)==count+1
                expected_move={'pk':stock_id,'quantity':quantity}
                if not LEGACY_API:expected_move['merge']=False
                assert transfers[-1]=={'items':[expected_move],'location':3}
                if split:
                    assert any(x['parent']==stock_id and x['location']==3 and str(x['quantity'])==quantity for x in stocks)
                    assert next(x for x in stocks if x['pk']==stock_id)['location']==2
                else:
                    assert next(x for x in stocks if x['pk']==stock_id)['location']==3
                    assert str(next(x for x in stocks if x['pk']==stock_id)['quantity'])==quantity
                case_evidence.finish(gateway=[PREPARE,EXECUTE],upstream=[('POST','/api/stock/transfer/'),('GET','/api/stock/')],inventory_writes=1)
            transfer(9,'10',False)
            transfer(101,'1',True)
            assert sorted((x['pk'],x['location'],str(x['quantity']),x['parent']) for x in stocks)==[(9,3,'10',None),(101,2,'2',None),(102,3,'1',101)]
            page.get_by_role('button',name='返回库存',exact=True).click()
            page.get_by_role('button',name='仓储',exact=True).click()
            page.get_by_role('button',name='A-02 (3) 查看库存').click()
            target=page.get_by_role('dialog',name='库位库存详情')
            target.get_by_text('库存 #9 · 10 件',exact=True).wait_for()
            target.get_by_text('库存 #102 · 1 件',exact=True).wait_for()
            target.get_by_role('button',name='关闭').click()
            case_evidence.begin('CAB-01')
            page.get_by_role('button',name='柜体布局绑定').click()
            page.get_by_label('柜体根库位').select_option('1')
            page.get_by_role('button',name='1 格',exact=True).click()
            page.get_by_role('button',name='读取现有布局 / 创建绑定草稿').click()
            matrix=page.get_by_role('region',name='柜体编辑矩阵')
            matrix.get_by_role('button',name='编辑抽屉 A-L1-R1-C1').click()
            page.get_by_role('button',name='子格 1',exact=True).click()
            page.get_by_role('button',name='上下排列').click()
            page.get_by_label('自定义分隔比例').check()
            page.get_by_label('各格比例').fill('1:2')
            page.get_by_role('heading',name='拆分预览 · 2 格').wait_for()
            page.get_by_role('button',name='应用拆分').click()
            expect(matrix.get_by_text('2 格',exact=True)).to_be_visible()
            page.get_by_role('button',name='撤销布局').click()
            expect(matrix.get_by_text('1 格',exact=True)).to_be_visible()
            page.get_by_role('button',name='重做布局').click()
            expect(matrix.get_by_text('2 格',exact=True)).to_be_visible()
            matrix.get_by_role('button',name='编辑抽屉 A-L1-R1-C1').click()
            page.get_by_role('button',name='子格 1',exact=True).click()
            page.get_by_role('button',name='子格 2',exact=True).click()
            page.get_by_role('heading',name='合并预览 · 1 格').wait_for()
            page.get_by_role('button',name='应用合并').click()
            expect(matrix.get_by_text('1 格',exact=True)).to_be_visible()
            page.get_by_role('button',name='撤销布局').click()
            expect(matrix.get_by_text('2 格',exact=True)).to_be_visible()
            page.get_by_label('A-L1-R1-C1 · 1 库位',exact=True).select_option('2')
            page.get_by_label('A-L1-R1-C1 · 2 库位',exact=True).select_option('3')
            page.get_by_role('button',name='读取库存并分配迁移').click()
            page.get_by_role('heading', name='库存核对').wait_for()
            page.get_by_text('无需库存迁移', exact=True).wait_for()
            assert not metadata_writes
            with page.expect_response(lambda r:r.url==origin+'/api/v1/native/prepare' and r.request.method=='POST') as prep:
                page.get_by_role('button',name='读取基线并生成审核').click()
            assert prep.value.ok,prep.value.text()
            page.get_by_role('heading',name='本次变更审核').wait_for()
            assert not metadata_writes
            for label in ['已确认这是独立的可丢弃测试实例','已核对 Token 权限','已核对元件身份','允许对该测试实例执行']:
                page.get_by_label(label,exact=False).check()
            with page.expect_response(lambda r:r.url.startswith(origin+'/api/v1/native/') and r.url.endswith('/execute') and r.request.method=='POST') as sent:
                page.get_by_role('button',name='确认执行本项').click()
            assert sent.value.ok,sent.value.text()
            page.get_by_text('本项已读回验证。',exact=True).wait_for()
            assert len(metadata_writes)==1
            saved=metadata['smart_inventory']['cabinet']
            compartments=saved['layout']['cells'][0]['drawer']['compartments']
            assert len(compartments)==2 and compartments[0]['width']==compartments[1]['width'] and compartments[1]['height']==2*compartments[0]['height']
            assert [b['locationId'] for b in saved['leafBindings']]==['2','3']
            assert len(transfers)==2
            case_evidence.finish(gateway=[PREPARE,EXECUTE,('POST','/api/v1/native-context/metadata')],upstream=[('PATCH',METADATA_PATH.format(id=1)),('GET',METADATA_PATH.format(id=1))],inventory_writes=1)
            case_evidence.begin('STOCK-04')
            # Distinct ordinary stock with matching batch; earlier split lineage is deliberately not merged.
            stocks.extend([{'pk':201,'part':42,'location':2,'quantity':'4','batch':'M1','serial':None,'status':10,**lifecycle},{'pk':202,'part':42,'location':3,'quantity':'6','batch':'M1','serial':None,'status':10,**lifecycle}])
            page.get_by_role('button',name='返回库存',exact=True).click()
            page.get_by_role('dialog',name='返回库存？').get_by_role('button',name='返回库存',exact=True).click()
            page.get_by_role('button',name='A-02 (3) 查看库存').click()
            dialog=page.get_by_role('dialog',name='库位库存详情')
            dialog.get_by_text('库存 #202 · 6 件',exact=True).locator('../..').get_by_role('button',name='合并库存',exact=True).click()
            expect(page.get_by_label('合并候选库位')).to_have_value('3')
            page.get_by_role('button',name='读取合并候选库存').click()
            expect(page.get_by_label('合并候选库存',exact=True)).to_have_value('202')
            page.get_by_role('button',name='设为保留条目').click()
            page.get_by_label('合并候选库位').select_option('2')
            page.get_by_role('button',name='读取合并候选库存').click()
            page.get_by_label('合并候选库存',exact=True).select_option('201')
            page.get_by_role('button',name='加入待合并条目').click()
            page.get_by_text('合并后库存 #202 · 10 件',exact=True).wait_for()
            assert page.get_by_role('button',name='读取基线并生成审核').is_disabled()
            page.get_by_label('已确认实物归并',exact=False).check()
            with page.expect_response(lambda r:r.url==origin+'/api/v1/native/prepare' and r.request.method=='POST') as prep:
                page.get_by_role('button',name='读取基线并生成审核').click()
            assert prep.value.ok,prep.value.text()
            page.get_by_role('heading',name='本次变更审核').wait_for()
            assert not merges
            for label in ['已确认这是独立的可丢弃测试实例','已核对 Token 权限','已核对元件身份','允许对该测试实例执行']:
                page.get_by_label(label,exact=False).check()
            page.get_by_role('button',name='确认执行本项').click()
            page.get_by_text('本项已读回验证。',exact=True).wait_for()
            assert merges==[{'items':[{'item':202},{'item':201}],'location':3,'allow_mismatched_suppliers':False,'allow_mismatched_status':False}]
            assert not any(x['pk']==201 for x in stocks) and next(x for x in stocks if x['pk']==202)['quantity']=='10'
            page.get_by_role('button',name='返回库存',exact=True).click()
            page.get_by_role('button',name='A-02 (3) 查看库存').click()
            page.get_by_role('dialog',name='库位库存详情').get_by_text('库存 #202 · 10 件',exact=True).wait_for()
            page.get_by_role('dialog',name='库位库存详情').get_by_role('button',name='关闭').click()
            case_evidence.finish(gateway=[PREPARE,EXECUTE,('GET','/api/v1/stock')],upstream=[('POST','/api/stock/merge/'),('GET','/api/stock/')],inventory_writes=1)
            case_evidence.begin('STOCK-05')
            # Batch transfer must queue individually reviewed whole moves, never merge.
            stocks.extend([{'pk':301,'part':42,'location':2,'quantity':'5','batch':'B3','serial':None,'status':10,**lifecycle},{'pk':302,'part':42,'location':2,'quantity':'7','batch':'B4','serial':None,'status':10,**lifecycle}])
            page.get_by_role('button',name='A-01 (2) 查看库存').click()
            dialog=page.get_by_role('dialog',name='库位库存详情')
            dialog.get_by_text('库存 #301 · 5 件',exact=True).locator('../..').get_by_role('button',name='批量移库',exact=True).click()
            expect(page.get_by_label('批量来源库位')).to_have_value('2')
            page.get_by_role('button',name='读取批量候选库存').click()
            expect(page.get_by_label('选择库存 #301',exact=True)).to_be_checked()
            page.get_by_label('选择库存 #302',exact=True).check()
            page.get_by_label('批量目标库位').select_option('3')
            page.get_by_text('总数量：12 件',exact=True).wait_for()
            count=len(transfers)
            for i,stock_id in enumerate((301,302)):
                with page.expect_response(lambda r:r.url==origin+'/api/v1/native/prepare' and r.request.method=='POST') as prep:
                    page.get_by_role('button',name='读取基线并生成审核' if i==0 else '读取并审核下一项').click()
                assert prep.value.ok,prep.value.text()
                page.get_by_role('heading',name='本次变更审核').wait_for()
                assert len(transfers)==count+i
                assert page.get_by_role('button',name='确认执行本项').is_disabled()
                for label in ['已确认这是独立的可丢弃测试实例','已核对 Token 权限','已核对元件身份','允许对该测试实例执行']:
                    page.get_by_label(label,exact=False).check()
                page.get_by_role('button',name='确认执行本项').click()
                page.get_by_text('本项已读回验证。',exact=True).wait_for()
                assert len(transfers)==count+i+1
                expected_move={'pk':stock_id,'quantity':'5' if i==0 else '7'}
                if not LEGACY_API:expected_move['merge']=False
                assert transfers[-1]=={'items':[expected_move],'location':3}
            assert sorted((x['pk'],x['location'],x['quantity']) for x in stocks if x['pk'] in (301,302))==[(301,3,'5'),(302,3,'7')]
            assert len(merges)==1
            page.get_by_role('button',name='返回库存',exact=True).click()
            page.get_by_role('button',name='A-02 (3) 查看库存').click()
            dialog=page.get_by_role('dialog',name='库位库存详情')
            dialog.get_by_text('库存 #301 · 5 件',exact=True).wait_for()
            dialog.get_by_text('库存 #302 · 7 件',exact=True).wait_for()
            dialog.get_by_role('button',name='关闭').click()
            case_evidence.finish(gateway=[PREPARE,EXECUTE,('GET','/api/v1/stock')],upstream=[('POST','/api/stock/transfer/'),('GET','/api/stock/')],inventory_writes=2)
            case_evidence.begin('CAB-02')
            # Independently create a new real cabinet and bind a new leaf through reviewed operations.
            page.get_by_role('button',name='新建柜体',exact=True).click()
            page.get_by_label('新柜体名称').fill('Fixture new cabinet')
            page.get_by_role('button',name='1 格',exact=True).click()
            with page.expect_response(lambda r:r.url==origin+'/api/v1/native/prepare' and r.request.method=='POST') as prep:
                page.get_by_role('button',name='读取基线并生成审核').click()
            assert prep.value.ok,prep.value.text()
            page.get_by_role('heading',name='本次变更审核').wait_for()
            assert not location_writes
            for label in ['已确认这是独立的可丢弃测试实例','已核对 Token 权限','已核对元件身份','允许对该测试实例执行']:
                page.get_by_label(label,exact=False).check()
            page.get_by_role('button',name='确认执行本项').click()
            page.get_by_text('柜体根库位已验证。请审核格子与实际库位绑定，再保存柜体。',exact=True).wait_for()
            assert location_writes==[{'name':'Fixture new cabinet','description':'','parent':None,'structural':True,'external':False}]
            expect(page.get_by_label('柜体根库位',exact=True)).to_have_value('4')
            expect(page.get_by_label('A-L1-R1-C1 · 1 库位',exact=True)).to_have_value('@new')
            page.get_by_role('button',name='读取库存并分配迁移').click()
            page.get_by_role('heading', name='库存核对').wait_for()
            page.get_by_text('无需库存迁移', exact=True).wait_for()
            for i in range(2):
                with page.expect_response(lambda r:r.url==origin+'/api/v1/native/prepare' and r.request.method=='POST') as prep:
                    page.get_by_role('button',name='读取基线并生成审核' if i==0 else '读取并审核下一项').click()
                assert prep.value.ok,prep.value.text()
                page.get_by_role('heading',name='本次变更审核').wait_for()
                assert len(location_writes)==1+i and not extra_metadata
                for label in ['已确认这是独立的可丢弃测试实例','已核对 Token 权限','已核对元件身份','允许对该测试实例执行']:
                    page.get_by_label(label,exact=False).check()
                page.get_by_role('button',name='确认执行本项').click()
                page.get_by_text('本项已读回验证。',exact=True).wait_for()
            assert location_writes[1]['parent']==4 and location_writes[1]['structural'] is False
            assert extra_metadata['4']['smart_inventory']['cabinet']['leafBindings'][0]['locationId']=='5'
            assert not any(x['location'] in (4,5) for x in stocks)
            case_evidence.finish(gateway=[PREPARE,EXECUTE],upstream=[('POST','/api/stock/location/'),('PATCH',METADATA_PATH.format(id=4)),('GET',METADATA_PATH.format(id=4))],inventory_writes=3)
            ai_receipt_slices(page,origin,ai_overrides,identity_fixture,parts,locations,stocks,writes,definition_writes,activate,templates,relations,parameters,attachments,enrichment_writes,categories,association_writes,API_VERSION)
            # AI-07: official LCSC API through the actual Gateway HTTPS session; upstream is a test-only provider seam.
            ai07_before=(len(writes),len(transfers),len(definition_writes),len(enrichment_writes),len(association_writes),len(location_writes),len(attachments))
            case_evidence.begin('AI-07')
            page.get_by_role('button',name='首页',exact=True).click()
            page.get_by_test_id('receipt-file').set_input_files({'name':'synthetic.png','mimeType':'image/png','buffer':label_png()})
            with page.expect_response(lambda r:r.url==origin+'/api/v1/photo-intake/recognize' and r.request.method=='POST') as recognized:
                page.get_by_role('button',name='发送照片并获取草稿').click()
            assert recognized.value.ok,recognized.value.text()
            page.get_by_role('button',name='设置',exact=True).click()
            lcsc_panel=page.get_by_role('heading',name='LCSC 官方 API',exact=True).locator('..').locator('..')
            lcsc_panel.get_by_role('button',name='测试连接').click()
            lcsc_panel.get_by_text('官方 API 连接通过',exact=True).wait_for()
            page.get_by_role('button',name='首页',exact=True).click()
            for label in ['元件名称','制造商','MPN','供应商','SKU','元件分类']:
                page.get_by_role('button',name='确认 '+label,exact=True).click()
            page.get_by_label('LCSC 或制造商型号',exact=True).fill('FIX-10K')
            with page.expect_response(lambda r:r.url==origin+'/api/v1/suppliers/lcsc/search' and r.request.method=='POST') as searched_lcsc:
                page.get_by_role('button',name='搜索 LCSC',exact=True).click()
            assert searched_lcsc.value.ok,searched_lcsc.value.text()
            page.get_by_text('C123456 · FIX-10K',exact=True).wait_for()
            with page.expect_response(lambda r:r.url==origin+'/api/v1/suppliers/lcsc/products/C123456' and r.request.method=='GET') as detailed_lcsc:
                page.get_by_role('button',name='读取详情并核对',exact=True).click()
            assert detailed_lcsc.value.ok,detailed_lcsc.value.text()
            detail_panel=page.get_by_text('已读取：C123456',exact=True).locator('..')
            detail_panel.get_by_text('Synthetic LCSC capacitor',exact=False).wait_for()
            page.get_by_role('button',name='只填入草稿空白字段',exact=True).click()
            assert page.get_by_label('供应商',exact=True).input_value()=='Fixture Supplier'
            assert page.get_by_label('SKU',exact=True).input_value()=='SKU-10K'
            assert page.get_by_label('制造商',exact=True).input_value()=='Fixture Maker'
            assert page.get_by_label('MPN',exact=True).input_value()=='FIX-10K'
            assert page.get_by_label('Datasheet 链接',exact=True).input_value()=='https://datasheet.lcsc.com/synthetic-fixture.pdf'
            assert page.get_by_label('产品图片链接',exact=True).input_value()=='https://assets.lcsc.com/images/lcsc/900x900/synthetic-fixture.jpg'
            page.get_by_text('LCSC 官方商品详情 · Package',exact=False).wait_for()
            assert page.get_by_role('button',name='确认 Datasheet 链接',exact=True).is_visible()
            assert page.get_by_role('button',name='确认 产品图片链接',exact=True).is_visible()
            assert page.get_by_role('button',name='确认 来源链接',exact=True).is_visible()
            assert page.get_by_role('button',name='核对已有库存',exact=True).is_disabled()
            lcsc_rows=[json.loads(line) for line in lcsc_evidence.read_text().splitlines() if line.strip()]
            assert [x['path'] for x in lcsc_rows]==['/rest/wmsc2agent/search/product','/rest/wmsc2agent/search/product','/rest/wmsc2agent/product/info/C123456'],lcsc_rows
            assert [x.get('keyword') for x in lcsc_rows if x.get('keyword')]==['C000000','FIX-10K'],lcsc_rows
            assert all(x['signatureValid'] and not x['secretInQuery'] and x['status']==200 for x in lcsc_rows),lcsc_rows
            for event in lcsc_rows:case_evidence.upstream_response(event['method'],event['path'],event['status'])
            assert ai07_before==(len(writes),len(transfers),len(definition_writes),len(enrichment_writes),len(association_writes),len(location_writes),len(attachments))
            case_evidence.finish(gateway=[('POST','/api/v1/photo-intake/recognize'),('POST','/api/v1/admin/connections/lcsc/test'),('POST','/api/v1/suppliers/lcsc/search'),('GET','/api/v1/suppliers/lcsc/products/C123456')],upstream=[('POST','/v1/chat/completions'),('GET','/rest/wmsc2agent/search/product'),('GET','/rest/wmsc2agent/search/product'),('GET','/rest/wmsc2agent/product/info/C123456')],inventory_writes=0)
            assert page.evaluate("!Object.values(localStorage).some(v=>v.includes('synthetic-native')||v.includes('synthetic-agent'))")
            assert not off_origin,off_origin
            assert not errors,errors
            assert not upstream_errors,upstream_errors
            context.close()
            if browser:browser.close()
        suite_passed=True
        print('PASS: Gateway HTTPS browser setup, private HTTP consent, inventory search, photo draft, durable queue resume, approved receipt, category/template creation, batch part creation, whole transfer, partial split, cabinet ratio/undo/redo/merge, reviewed metadata, standalone stock merge, batch whole transfers, independent cabinet creation and exact readback; synthetic only.')
    finally:
        try:case_evidence.summary(suite_passed)
        finally:
            if public:public.shutdown();public.server_close()
            proc.terminate()
            try:proc.wait(timeout=10)
            except subprocess.TimeoutExpired:proc.kill();proc.wait()
            fixture.shutdown();fixture.server_close()

