"""Partial AI-04/05/08 browser scenarios: real HTTPS Gateway, synthetic AI only."""
import json
import os
from pathlib import Path
from threading import Event
from photo_intake_fixture import completion, response_label

def capture_responsive_ai_screenshots(page):
    target=os.environ.get('STUDIO_AI_VISUAL_EVIDENCE_DIR')
    if not target:
        return
    directory=Path(target)
    directory.mkdir(parents=True,exist_ok=True)
    original=page.viewport_size or {'width':1280,'height':720}
    try:
        for width,height in ((320,844),(375,844),(390,844),(430,844),(768,1024),(1024,900),(1280,900),(1440,900),(1920,1080)):
            page.set_viewport_size({'width':width,'height':height})
            page.wait_for_timeout(50)
            assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'),f'horizontal overflow at {width}px'
            assert page.get_by_role('button',name='发送照片并获取草稿').is_visible()
            page.screenshot(path=str(directory/f'ai-intake-{width}.png'),full_page=True,
                            mask=[page.locator('input, textarea, img, canvas, video, [contenteditable=true]')])
    finally:
        page.set_viewport_size(original)


def multi_label():
    def package(mpn, qty):
        return {'readability':'clear','rawText':f'Fixture Maker\n{mpn}\nSMD resistor\nQTY: {qty}',
                'name':'SMD resistor','manufacturer':'Fixture Maker','mpn':mpn,'supplier':None,'sku':None,
                'category':'resistor.smd','parameters':{}}
    return {'kind':'multiple','readability':'clear','rawText':'Two synthetic packages','parameters':{},
            'packages':[package('FIX-A',7),package('FIX-B',13)]}

def ai_intake_slices(page,origin,ai_calls,ai_overrides,stocks,writes,definition_writes,api_version=570):
    stock_before=[dict(s) for s in stocks]
    write_before=len(writes),len(definition_writes)
    def no_write():
        assert stocks==stock_before and (len(writes),len(definition_writes))==write_before
    def request_response(payload,status,expected_status,expected_code):
        ai_overrides.append(('reply',payload,status,None,None))
        count=len(ai_calls)
        with page.expect_response(lambda r:r.url==origin+'/api/v1/photo-intake/recognize') as event:
            page.get_by_role('button',name='发送照片并获取草稿').click()
        r=event.value
        assert r.status==expected_status,(r.status,r.text())
        assert r.json()['code']==expected_code
        page.get_by_text('识别失败：请检查图片格式、网关连接、模型及 JSON 返回能力。',exact=True).wait_for()
        assert len(ai_calls)==count+1
        assert page.get_by_role('heading',name='元件资料审核').count()==0
        no_write()
        return {'http':r.status,'code':expected_code}
    failures=[]
    failures.append(request_response({'choices':[{'message':{'content':'not JSON'}}]},200,502,'AI_INVALID_RESPONSE'))
    failures.append(request_response({'choices':[]},200,502,'AI_INVALID_RESPONSE'))
    failures.append(request_response({'private':'synthetic'},401,403,'AI_PERMISSION_DENIED'))
    failures.append(request_response({'private':'synthetic'},429,503,'AI_RATE_LIMITED'))
    ai_calls_before_unauthorized=len(ai_calls)
    unauthorized=page.evaluate("""async()=>{const r=await fetch('/api/v1/photo-intake/recognize',{method:'POST',credentials:'omit',body:new FormData()});return {status:r.status,code:(await r.json()).code}}""")
    assert unauthorized=={'status':401,'code':'AUTH_REQUIRED'},unauthorized
    csrf_rejected=page.evaluate("""async()=>{const r=await fetch('/api/v1/photo-intake/recognize',{method:'POST',credentials:'same-origin',body:new FormData()});return {status:r.status,code:(await r.json()).code}}""")
    assert csrf_rejected=={'status':403,'code':'CSRF_REJECTED'},csrf_rejected
    assert len(ai_calls)==ai_calls_before_unauthorized
    no_write()
    entered,release=Event(),Event()
    late_response_sent=Event()
    ai_overrides.append(('delay',completion(response_label()),200,entered,release,late_response_sent))
    try:
        page.get_by_role('button',name='发送照片并获取草稿').click()
        assert entered.wait(10),'synthetic AI did not receive request'
        cancel=page.get_by_role('button',name='取消当前 AI 请求')
        try:
            cancel.wait_for(state='visible',timeout=3000)
        except Exception:
            state={'url':page.url,'body':page.locator('body').inner_text()[:1800],
                   'buttons':page.locator('button').all_text_contents(),
                   'sendDisabled':page.get_by_role('button',name='发送照片并获取草稿').is_disabled()}
            print('AI-08 CANCEL BUTTON MISSING '+json.dumps(state,ensure_ascii=False),flush=True)
            target=os.environ.get('STUDIO_AI_VISUAL_EVIDENCE_DIR')
            if target:
                directory=Path(target);directory.mkdir(parents=True,exist_ok=True)
                page.screenshot(path=str(directory/'ai-intake-cancel-state.png'),full_page=True)
            raise
        cancel.click()
        page.get_by_text('已取消当前请求；未生成新的审核结果。',exact=True).wait_for()
        assert page.get_by_role('heading',name='元件资料审核').count()==0
    finally:
        release.set()
    assert late_response_sent.wait(10),'synthetic late response was not sent after cancellation'
    page.wait_for_timeout(100)
    assert page.get_by_role('heading',name='元件资料审核').count()==0
    assert page.get_by_role('heading',name='库存匹配结果').count()==0
    no_write()
    # Exercise the unchanged real 60 s server timeout, not a shortened test-only gate.
    entered,release=Event(),Event()
    ai_overrides.append(('timeout',completion(response_label()),200,entered,release))
    try:
        with page.expect_response(lambda r:r.url==origin+'/api/v1/photo-intake/recognize',timeout=75000) as event:
            page.get_by_role('button',name='发送照片并获取草稿').click()
            assert entered.wait(10),'synthetic AI did not receive timeout request'
        r=event.value
        assert r.status==504 and r.json()['code']=='AI_TIMEOUT',(r.status,r.text())
        page.get_by_text('识别超时：未生成审核草稿，请重试。',exact=True).wait_for()
        assert page.get_by_role('heading',name='元件资料审核').count()==0
        failures.append({'http':r.status,'code':'AI_TIMEOUT'})
    finally:release.set()
    no_write()
    print('CASE SLICE '+json.dumps({'case':'AI-08','apiVersion':api_version,'coverage':'malformed JSON, empty choices, 401, 429, cancel, actual server timeout','results':failures,'inventoryWrites':0}),flush=True)
    ai_overrides.append(('reply',completion(multi_label()),200,None,None))
    with page.expect_response(lambda r:r.url==origin+'/api/v1/photo-intake/recognize') as event:
        page.get_by_role('button',name='发送照片并获取草稿').click()
    r=event.value
    assert r.ok,r.text()
    response=r.json()
    assert response['writeEnabled'] is False
    assert response['evidence']['kind']=='multiple'
    assert [p['quantity'] for p in response['evidence']['packages']]==[7,13]
    assert response['evidence']['codes']==[]
    page.get_by_role('button',name='选择包装 1',exact=True).click()
    page.get_by_text('当前选择：包装 1',exact=True).wait_for()
    page.get_by_text('包装标记数量：7 件 · 待确认',exact=True).wait_for()
    assert page.get_by_label('MPN',exact=True).input_value()=='FIX-A'
    page.get_by_label('MPN',exact=True).fill('FIX-EDITED')
    page.get_by_role('button',name='选择其他包装',exact=True).click()
    page.get_by_role('button',name='放弃当前草稿并返回包装列表',exact=True).click()
    page.get_by_role('button',name='选择包装 2',exact=True).click()
    page.get_by_text('当前选择：包装 2',exact=True).wait_for()
    page.get_by_text('包装标记数量：13 件 · 待确认',exact=True).wait_for()
    assert page.get_by_label('MPN',exact=True).input_value()=='FIX-B'
    assert page.get_by_text('包装标记数量：7 件 · 待确认',exact=True).count()==0
    capture_responsive_ai_screenshots(page)
    no_write()
    print('CASE SLICE '+json.dumps({'case':'AI-04','apiVersion':api_version,'coverage':'independent selection, discarded edits, independent quantity labels; no receipt approval exercised','inventoryWrites':0}),flush=True)
    page.get_by_role('button',name='全部确认',exact=True).click()
    page.get_by_text('LCSC 官方只读 API 已配置。搜索和详情读取不会写入 InvenTree。',exact=True).wait_for()
    ai_overrides.append(('reply',completion({'suggestions':[{'key':'resistance','value':'10 kΩ','evidence':[{'url':'https://fabricated.example/a','locator':'page 1'}]}]}),200,None,None))
    with page.expect_response(lambda r:r.url==origin+'/api/v1/enrichment/suggest') as event:
        page.get_by_role('button',name='请求 AI 参数建议',exact=True).click()
    r=event.value
    assert r.ok,r.text()
    data=r.json()
    assert data['retrievalSupported'] is False and data['retrievalVerified'] is False and data['writeEnabled'] is False
    assert data['suggestions']==[{'key':'resistance','value':'10 kΩ','evidence':[],'sourceStatus':'unverified'}]
    assert 'fabricated.example' not in json.dumps(data)
    context=json.loads(ai_calls[-1]['messages'][-1]['content'])
    assert context['mpn']=='FIX-B' and context['category']=='resistor.smd'
    assert not {'partId','stock','quantity','location','token'}&context.keys()
    page.get_by_text('未验证 · 无来源证据 · 不自动采用',exact=True).wait_for()
    assert page.get_by_text('https://fabricated.example/a',exact=True).count()==0
    no_write()
    approval=page.get_by_label('已核对草稿和来源，不代表确认库存身份',exact=True)
    approval.check()
    assert page.get_by_role('button',name='核对已有库存',exact=True).is_enabled()
    page.get_by_label('MPN',exact=True).fill('FIX-EDITED')
    assert not approval.is_checked()
    assert page.get_by_role('button',name='核对已有库存',exact=True).is_disabled()
    page.get_by_label('MPN',exact=True).fill('FIX-B')
    assert page.get_by_role('button',name='核对已有库存',exact=True).is_disabled()
    page.get_by_role('button',name='全部确认',exact=True).click()
    assert approval.is_checked()
    assert page.get_by_role('button',name='核对已有库存',exact=True).is_enabled()
    no_write()
    print('CASE SLICE '+json.dumps({'case':'AI-05','apiVersion':api_version,'coverage':'real AI text suggestion and stripped fabricated evidence; verified retrieval BLOCKED','inventoryWrites':0}),flush=True)


def ai_receipt_slices(page,origin,ai_overrides,identity,parts,locations,stocks,writes,definition_writes,activate,templates,relations,parameters,attachments,enrichment_writes,categories,association_writes,api_version=570):
    """Continue through the real native prepare/execute path, with synthetic fixtures."""
    from photo_intake_fixture import label_png
    from playwright.sync_api import expect
    other=next(p for p in parts if p['IPN']=='FIX-BATCH-0')
    identity['extra']=[{'pk':22,'part':other['pk'],'manufacturer':3,'manufacturer_detail':{'pk':3,'name':'Fixture Maker'},'MPN':'FIX-OTHER'}]
    # Explicit fixture initialization: one unused storage leaf for the new Part.
    locations.append({'pk':6,'name':'AI receipt empty leaf','parent':4,'structural':False,'external':False})
    page.reload()
    activate()
    page.get_by_role('button',name='返回库存',exact=True).click()
    page.get_by_test_id('receipt-file').set_input_files({'name':'synthetic.png','mimeType':'image/png','buffer':label_png()})
    def recognize(payload):
        ai_overrides.append(('reply',completion(payload),200,None,None))
        with page.expect_response(lambda r:r.url==origin+'/api/v1/photo-intake/recognize') as event:
            page.get_by_role('button',name='发送照片并获取草稿').click()
        assert event.value.ok,event.value.text()
    match_requests=[];native_prepare_requests=[]
    page.on('request',lambda req:match_requests.append(req) if req.method=='POST' and req.url.split('?',1)[0].endswith('/api/v1/photo-intake/match') else None)
    page.on('request',lambda req:native_prepare_requests.append(req) if req.method=='POST' and req.url==origin+'/api/v1/native/prepare' else None)
    def match(expected,mpn,duplicate=False):
        page.get_by_role('button',name='全部确认',exact=True).click()
        if duplicate:
            identity['entered']=Event();identity['release']=Event();identity['mode']='delay';before=len(match_requests)
            with page.expect_response(lambda r:r.url==origin+'/api/v1/photo-intake/match') as event:
                page.evaluate("""()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('核对已有库存'));if(!b)throw Error('match button missing');b.click();b.click()}""")
                assert identity['entered'].wait(5),'first match did not reach synthetic upstream'
                page.wait_for_timeout(100);identity['release'].set()
            r=event.value;page.wait_for_timeout(200)
            assert len(match_requests)-before==1,{'duplicateMatchRequests':len(match_requests)-before}
            identity['mode']='normal'
        else:
            with page.expect_response(lambda r:r.url==origin+'/api/v1/photo-intake/match') as event:
                page.get_by_role('button',name='核对已有库存',exact=True).click()
            r=event.value
        assert r.ok,r.text()
        assert r.request.post_data_json['mpn']==mpn
        data=r.json()
        assert data['result']['decision']==expected and data['writeEnabled'] is False
        return data
    def package(mpn,qty,name):
        return {'kind':'package','readability':'clear','rawText':f'Fixture Maker\n{mpn}\n{name}\nQTY: {qty}',
                'name':name,'manufacturer':'Fixture Maker','mpn':mpn,'supplier':None,'sku':None,
                'category':'resistor.smd','parameters':{}}
    def approve(label='读取基线并生成审核',kind=None,expected_payload=None):
        partial=page.get_by_label('我已确认缺少完整身份匹配，接受独立 Partial Part 可能造成重复料号',exact=True)
        if partial.count():
            before=len(native_prepare_requests)
            page.get_by_role('button',name=label,exact=True).click()
            page.get_by_text('操作未完成。请检查连接、接口权限、当前记录与审核基线。若已发送，请先读回恢复，不要重复提交。',exact=True).wait_for()
            assert len(native_prepare_requests)==before,'partial identity acknowledgement must gate Gateway preparation'
            partial.check()
        with page.expect_response(lambda r:r.url==origin+'/api/v1/native/prepare' and r.request.method=='POST') as event:
            page.get_by_role('button',name=label,exact=True).click()
        r=event.value
        assert r.ok,r.text()
        assert r.json()['executionAllowed'] is False
        prepared=r.json()['preparation']
        if kind:
            wrapped=prepared['input']
            actual_kind=wrapped.get('kind')
            if actual_kind!=kind and isinstance(wrapped.get('payload'),dict):actual_kind=wrapped['payload'].get('kind')
            assert actual_kind==kind
        if expected_payload is not None:assert prepared['input']['payload']==expected_payload
        page.get_by_role('heading',name='本次变更审核').wait_for()
        assert page.get_by_role('button',name='确认执行本项').is_disabled()
        for label in ['已确认这是独立的可丢弃测试实例','已核对 Token 权限','已核对元件身份','允许对该测试实例执行']:
            page.get_by_label(label,exact=False).check()
        with page.expect_response(lambda r:r.url.startswith(origin+'/api/v1/native/') and r.url.endswith('/execute') and r.request.method=='POST') as event:
            page.get_by_role('button',name='确认执行本项').click()
        r=event.value
        assert r.ok,r.text()
        assert r.json()['result']['status']=='verified'
        page.get_by_text('本项已读回验证。',exact=True).wait_for()
        return prepared
    before=[dict(s) for s in stocks]
    count=len(writes)
    definitions=len(definition_writes)
    recognize({'kind':'multiple','readability':'clear','rawText':'two separate synthetic labels','parameters':{},
               'packages':[package('FIX-10K',7,'SMD resistor'),package('FIX-OTHER',13,'SMD resistor')]})
    for i,mpn,qty,part_id,location in [(1,'FIX-10K',7,42,2),(2,'FIX-OTHER',13,other['pk'],5)]:
        page.get_by_role('button',name='选择包装 '+str(i),exact=True).click()
        page.get_by_text('包装标记数量：'+str(qty)+' 件 · 待确认',exact=True).wait_for()
        data=match('reuse',mpn,duplicate=(i==1))
        assert data['result']['ids']==[str(part_id)]
        page.get_by_role('heading',name='已找到相同身份').wait_for()
        assert len(writes)==count+i-1
        page.get_by_role('button',name='使用该元件入库',exact=True).click()
        expect(page.get_by_label('总入库数量')).to_have_value(str(qty))
        page.get_by_label('库位',exact=True).select_option(str(location))
        # Unconfirmed label quantity may not queue a write or preparation.
        page.get_by_role('button',name='读取基线并生成审核').click()
        page.get_by_role('alert').filter(has_text='操作未完成').wait_for()
        assert len(writes)==count+i-1
        page.get_by_role('button',name='确认实际数量',exact=True).click()
        approve(kind='receive-existing-part',expected_payload={'partId':str(part_id),'locationId':str(location),'quantity':qty})
        assert writes[-1]=={'part':part_id,'location':location,'quantity':qty}
        assert len(writes)==count+i
        page.get_by_role('button',name='返回库存',exact=True).click()
        page.get_by_role('button',name='选择其他包装',exact=True).click()
        page.get_by_role('button',name='放弃当前草稿并返回包装列表',exact=True).click()
    assert stocks[:len(before)]==before and len(stocks)==len(before)+2
    assert len(definition_writes)==definitions
    print('CASE SLICE '+json.dumps({'case':'AI-02','apiVersion':api_version,'coverage':'two matched package identities, actual quantity confirmation, approved exact receipts, readback; existing records unchanged','inventoryWrites':2,'stockBodies':writes[-2:]}),flush=True)
    print('CASE SLICE '+json.dumps({'case':'AI-04','apiVersion':api_version,'coverage':'two independently selected and approved package receipts; separate locations and quantities','inventoryWrites':2}),flush=True)
    # Conflict between two visible manufacturer associations is not a new identity.
    identity['extra'].append({'pk':23,'part':other['pk'],'manufacturer':3,'manufacturer_detail':{'pk':3,'name':'Fixture Maker'},'MPN':'FIX-10K'})
    recognize(package('FIX-10K',3,'SMD resistor'))
    data=match('conflict','FIX-10K')
    assert set(data['result']['ids'])=={'42',str(other['pk'])}
    page.get_by_role('heading',name='存在身份冲突').wait_for()
    assert page.get_by_role('button',name='使用该元件入库').count()==0
    assert page.get_by_role('button',name='新建元件并入库').count()==0
    identity['mode']='fail'
    with page.expect_response(lambda r:r.url==origin+'/api/v1/photo-intake/match') as event:
        page.get_by_role('button',name='核对已有库存',exact=True).click()
    assert not event.value.ok
    page.get_by_text('库存身份查询失败或接口不完整，不能判定为新元件。请重试。',exact=True).wait_for()
    assert page.get_by_role('button',name='新建元件并入库').count()==0
    identity['mode']='normal'
    identity['extra'].pop()
    assert len(writes)==count+2 and len(definition_writes)==definitions
    # Bare part cannot obtain a strong identity from model guesses.
    recognize({'kind':'bare','readability':'unreadable','rawText':'','name':'fake','manufacturer':'fake','mpn':'fake',
               'supplier':None,'sku':None,'category':'resistor.smd','parameters':{'resistance':'1Ω'}})
    page.get_by_label('元件分类',exact=True).select_option('resistor.smd')
    page.get_by_label('元件名称',exact=True).fill('Manual bare fixture')
    data=match('insufficient',None)
    assert data['parts']==[]
    page.get_by_role('heading',name='身份信息不足').wait_for()
    assert page.get_by_role('button',name='新建元件并入库').count()==0
    assert len(writes)==count+2 and len(definition_writes)==definitions
    # Known identity with no association/name/IPN match. Create a separate Partial Part,
    # then resolve its durable acknowledged ID for the subsequent receipt.
    new_label=package('FIX-NEW-AI',11,'New SMD resistor fixture')
    new_label['rawText']='FIX-NEW-AI\nNew SMD resistor fixture\nQTY: 11\n10kΩ\n0603'
    new_label['manufacturer']=None;new_label['supplier']=None
    new_label['parameters']={'resistance':'10kΩ','package':'0603'}
    recognize(new_label)
    page.get_by_label('Datasheet 链接',exact=True).fill('http://example.test/invalid')
    page.get_by_role('button',name='全部确认',exact=True).click()
    assert page.get_by_role('button',name='核对已有库存',exact=True).is_disabled()
    sheet='https://example.test/fixture-datasheet';image='https://example.test/fixture-image'
    page.get_by_label('Datasheet 链接',exact=True).fill(sheet)
    page.get_by_label('产品图片链接',exact=True).fill(image)
    page.get_by_label('来源链接（每行一个）',exact=True).fill(sheet)
    data=match('insufficient','FIX-NEW-AI')
    assert data['result']['ids']==[]
    page.get_by_role('heading',name='身份信息不足').wait_for()
    assert data.get('categoryStatus')!='unavailable',data
    page.get_by_role('button',name='创建缺失分类',exact=True).click()
    page.get_by_label('分类名称',exact=True).fill('贴片电阻')
    page.get_by_label('描述',exact=True).fill('Synthetic unmapped category fixture')
    approve(kind='create-category')
    created_category=categories[-1]
    assert created_category['name']=='贴片电阻' and created_category['structural'] is False
    page.get_by_role('button',name='返回库存',exact=True).click()
    page.get_by_role('button',name='创建缺失参数模板',exact=True).click()
    page.get_by_label('模板名称',exact=True).fill('Package')
    page.get_by_label('单位',exact=True).fill('')
    page.get_by_label('描述',exact=True).fill('Synthetic package parameter')
    approve(kind='create-parameter-template')
    created_template=templates[-1]
    assert created_template['name']=='Package' and created_template.get('units','')==''
    page.get_by_role('button',name='返回库存',exact=True).click()
    page.get_by_role('button',name='关联分类与参数模板',exact=True).click()
    page.get_by_label('真实分类',exact=True).select_option(str(created_category['pk']))
    page.get_by_label('真实参数模板',exact=True).select_option(str(created_template['pk']))
    page.get_by_label('标准分类',exact=True).select_option('resistor.smd')
    page.get_by_label('标准字段',exact=True).select_option('package')
    approve(kind='associate-category-template')
    expected_association={'category':created_category['pk'],'parameter_template':created_template['pk'],'default_value':''} if api_version==232 else {'category':created_category['pk'],'template':created_template['pk'],'default_value':''}
    assert association_writes[-1]==('/api/part/category/parameters/',expected_association)
    assert relations[-1]['category']==created_category['pk']
    page.get_by_role('button',name='返回库存',exact=True).click()
    page.get_by_role('button',name='按 Partial 元件独立建档',exact=True).click()
    page.get_by_text('当前标签缺少完整制造商/供应商身份',exact=False).wait_for()
    page.get_by_label('我已确认缺少完整身份匹配，接受独立 Partial Part 可能造成重复料号',exact=True).wait_for()
    page.get_by_label('分类',exact=True).select_option(str(created_category['pk']))
    page.get_by_label('新 IPN',exact=True).fill('FIX-NEW-AI')
    page.get_by_label('库位',exact=True).select_option('6')
    page.get_by_role('button',name='确认实际数量',exact=True).click()
    with page.expect_response(lambda r:r.url==origin+'/api/v1/native-context/photo-fields' and r.request.method=='POST') as photo_fields_response:
        page.get_by_role('button',name='读取分类参数映射',exact=True).click()
    photo_fields=photo_fields_response.value.json()['items']
    package_field=next((x for x in photo_fields if x.get('key')=='package'),None)
    resistance=next((x for x in photo_fields if x.get('key')=='resistance'),None)
    assert package_field is not None and any(x.get('templateId')==str(created_template['pk']) for x in package_field.get('choices',[])), 'created category/template association not returned by Gateway photo-fields'
    assert resistance is not None and not resistance.get('choices'), 'unmapped resistance field must remain explicit and unbound'
    page.get_by_label('package 继承决定',exact=True).select_option('include')
    assert page.get_by_label('package 继承决定',exact=True).input_value()=='include'
    template_selector=page.get_by_label('直接参数模板')
    template_selector.select_option(str(created_template['pk']))
    assert template_selector.input_value()==str(created_template['pk'])
    page.get_by_label('已核验来源 HTTPS',exact=True).fill(sheet)
    page.get_by_label('来源章节 / 表格',exact=True).fill('Synthetic package label line')
    page.get_by_label('resistance 继承决定',exact=True).select_option('omit')
    page.get_by_label('datasheetUrl 继承决定',exact=True).select_option('include')
    page.get_by_label('imageUrl 继承决定',exact=True).select_option('include')
    assert not enrichment_writes
    approve(kind='create-part')
    assert len(definition_writes)==definitions+3 and len(writes)==count+2
    created=next(p for p in parts if p['IPN']=='FIX-NEW-AI')
    assert created['category']==created_category['pk']
    assert created.get('manufacturer') is None and created.get('supplier') is None
    assert len(identity['extra'])==1,'unbranded Partial Part must not create manufacturer/supplier identity links'
    assert not any(s['part']==created['pk'] for s in stocks)
    pid=created['pk']
    expected_parameter={'kind':'parameter','partId':str(pid),'ipn':'FIX-NEW-AI','templateId':str(created_template['pk']),'templateName':'Package','units':'','value':'0603','evidence':[{'url':sheet,'locator':'Synthetic package label line'}]}
    approve('读取并审核下一项',kind='enrichment',expected_payload=expected_parameter)
    expected_parameter_write=('/api/part/parameter/',{'part':pid,'template':created_template['pk'],'data':'0603'}) if api_version==232 else ('/api/parameter/',{'model_type':'part.part','model_id':pid,'template':created_template['pk'],'data':'0603'})
    assert enrichment_writes==[expected_parameter_write]
    for link,comment in [(sheet,'Reviewed datasheet link'),(image,'Reviewed image link')]:
        approve('读取并审核下一项',kind='enrichment',expected_payload={'kind':'source','partId':str(pid),'ipn':'FIX-NEW-AI','url':link,'comment':comment})
        assert enrichment_writes[-1]==('/api/attachment/',{'model_type':'part','model_id':pid,'link':link,'comment':comment})
    assert len(enrichment_writes)==3 and len(writes)==count+2
    expected_parameter_row={'pk':1,'part':pid,'template':created_template['pk'],'data':'0603'} if api_version==232 else {'pk':1,'model_type':'part.part','model_id':pid,'template':created_template['pk'],'data':'0603','note':''}
    assert parameters==[expected_parameter_row]
    template=next(t for t in templates if t['pk']==5)
    relation_pk=max([x['pk'] for x in relations]+[0])+1
    if api_version==232:relations.append({'pk':relation_pk,'category':12,'parameter_template':5,'parameter_template_detail':template})
    else:relations.append({'pk':relation_pk,'category':12,'template':5,'template_detail':template})
    assert [(a['model_id'],a['link'],a['attachment']) for a in attachments]==[(pid,sheet,None),(pid,image,None)]
    prepared=approve('读取并审核下一项',kind='receive-existing-part')
    assert prepared['input']['payload']['partId']==str(created['pk'])
    assert writes[-1]=={'part':created['pk'],'location':6,'quantity':11}
    assert len(writes)==count+3
    assert any(s['part']==created['pk'] and s['location']==6 and int(s['quantity'])==11 for s in stocks)
    print('CASE SLICE '+json.dumps({'case':'AI-03','apiVersion':api_version,'coverage':'conflicting associations, failed index, explicit insufficient-identity Partial Part creation, approved category/template relation, package inheritance and ID-bound receipt','partAndStockWrites':2,'partId':created['pk']}),flush=True)
    page.get_by_role('button',name='返回库存',exact=True).click()
    page.get_by_label('全局库存搜索').fill('FIX-NEW-AI')
    page.get_by_role('button',name='搜索',exact=True).click()
    page.get_by_role('button',name='查看 FIX-NEW-AI 详情',exact=True).click()
    detail=page.get_by_role('dialog',name='元件详情')
    detail.get_by_text('Package',exact=True).wait_for()
    detail.get_by_text('0603',exact=True).wait_for()
    assert detail.get_by_text('10kΩ',exact=True).count()==0, 'unbound resistance must remain absent after reviewed package-only inheritance'
    assert detail.locator('a[href="'+sheet+'"]').count()==1
    assert detail.locator('a[href="'+image+'"]').count()==1
    detail.get_by_role('button',name='读取库存条目').click()
    detail.get_by_text('库存 #'+str(stocks[-1]['pk'])+' · 11 件',exact=True).wait_for()
    detail.get_by_role('button',name='关闭').click()
    print('CASE SLICE '+json.dumps({'case':'AI-06','apiVersion':api_version,'coverage':'explicit human-reviewed synthetic links and parameter locator, invalid HTTP blocked, direct template mapping, real writes and reopened Part detail; binary retrieval not supported','enrichmentWrites':enrichment_writes}),flush=True)
