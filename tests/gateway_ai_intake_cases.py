"""Partial AI-04/05/08 browser scenarios: real HTTPS Gateway, synthetic AI only."""
import json
from threading import Event
from photo_intake_fixture import completion, response_label

def multi_label():
    def package(mpn, qty):
        return {'readability':'clear','rawText':f'Fixture Maker\n{mpn}\nSMD resistor\nQTY: {qty}',
                'name':'SMD resistor','manufacturer':'Fixture Maker','mpn':mpn,'supplier':None,'sku':None,
                'category':'resistor.smd','parameters':{}}
    return {'kind':'multiple','readability':'clear','rawText':'Two synthetic packages','parameters':{},
            'packages':[package('FIX-A',7),package('FIX-B',13)]}

def ai_intake_slices(page,origin,ai_calls,ai_overrides,stocks,writes,definition_writes):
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
    entered,release=Event(),Event()
    ai_overrides.append(('delay',completion(response_label()),200,entered,release))
    try:
        page.get_by_role('button',name='发送照片并获取草稿').click()
        assert entered.wait(10),'synthetic AI did not receive request'
        page.get_by_role('button',name='取消当前 AI 请求').click()
        page.get_by_text('已取消当前请求；未生成新的审核结果。',exact=True).wait_for()
        assert page.get_by_role('heading',name='元件资料审核').count()==0
    finally:
        release.set()
    no_write()
    print('CASE SLICE '+json.dumps({'case':'AI-08','apiVersion':570,'coverage':'malformed JSON, empty choices, 401, 429, cancel; timeout not run','results':failures,'inventoryWrites':0}),flush=True)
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
    no_write()
    print('CASE SLICE '+json.dumps({'case':'AI-04','apiVersion':570,'coverage':'independent selection, discarded edits, independent quantity labels; no receipt approval exercised','inventoryWrites':0}),flush=True)
    page.get_by_role('button',name='全部确认',exact=True).click()
    page.get_by_text('已阻塞：当前 Gateway 未提供可验证的外部商品检索接口，不能自动获取原厂资料、图片或 Datasheet。',exact=True).wait_for()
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
    print('CASE SLICE '+json.dumps({'case':'AI-05','apiVersion':570,'coverage':'real AI text suggestion and stripped fabricated evidence; verified retrieval BLOCKED','inventoryWrites':0}),flush=True)
