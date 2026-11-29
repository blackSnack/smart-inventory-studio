"""#201: real browser -> actual HTTPS Gateway -> controllable synthetic providers.
No route interception, auth headers, secrets, or image bytes in evidence.
Run after the existing gateway-mode web build.
"""
import json
import subprocess
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect
from photo_intake_fixture import label_png

ROOT=Path(__file__).resolve().parents[1]
def run_reliability():
    for api in (232,570):
        proc=subprocess.Popen(['node',str(ROOT/'gateway/tests/reliability-browser-driver.mjs'),str(api)],cwd=ROOT,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding='utf-8')
        def read():
            line=proc.stdout.readline()
            assert line,'fixture exited'
            return json.loads(line)
        def command(**body):
            proc.stdin.write(json.dumps(body)+'\n');proc.stdin.flush()
            return read()
        try:
            info=read();origin=info['origin']
            with sync_playwright() as p:
                browser=p.chromium.launch(args=['--ignore-certificate-errors-spki-list='+info['pin']])
                page=browser.new_page(viewport={'width':390,'height':844})
                page.set_default_timeout(25000)
                observed=[];off_origin=[]
                def response(res):
                    if res.url.startswith(origin+'/api/v1/'):
                        path=urlparse(res.url).path;body=None
                        if res.request.method=='POST' and '/native' in path:
                            body=res.request.post_data_json
                        observed.append({'method':res.request.method,'path':path,'query':urlparse(res.url).query,'status':res.status,'body':body})
                page.on('response',response)
                page.on('request',lambda req:off_origin.append(req.url) if req.url.startswith(('http://','https://')) and not req.url.startswith(origin+'/') else None)
                page.goto(origin)
                page.get_by_label('管理员密码',exact=True).fill('synthetic-admin-password')
                page.get_by_role('button',name='登录 Gateway').click()
                page.get_by_text('已连接 · 只读',exact=True).wait_for()
                def case(name,fn):
                    before=command(action='state');start=len(observed);status='FAIL'
                    try:
                        fn();status='PASS'
                    finally:
                        after=command(action='state')
                        print('CASE '+status+' '+json.dumps({'case':name,'apiVersion':api,'layer':'browser-https','status':status,'initial':before['state'],'final':after['state'],'gateway':observed[start:],'upstream':after['upstream'][len(before['upstream']):],'ai':after['ai'][len(before['ai']):],'inventoryWrites':len(after['writes'])-len(before['writes']),'ui':status},ensure_ascii=False),flush=True)
                        assert not after['errors'],after['errors']
                def search_fault():
                    page.get_by_role('button',name='首页',exact=True).click()
                    page.get_by_label('全局库存搜索').fill('P42')
                    command(action='arm',method='GET',path='/api/part/',fault={'type':'status','status':503})
                    with page.expect_response(lambda r:r.url.startswith(origin+'/api/v1/parts?') and r.status==502):
                        page.get_by_role('button',name='搜索',exact=True).click()
                    page.get_by_text('请求失败。',exact=False).wait_for()
                    assert not page.get_by_text('找到 0 种元件',exact=True).is_visible()
                    page.get_by_role('button',name='搜索',exact=True).click()
                    page.get_by_text('找到 1 种元件',exact=True).wait_for()
                    page.get_by_text('10 件',exact=True).wait_for()
                    assert not command(action='state')['writes']
                case('READ-02-search-failure-ui',search_fault)
                def ai_fault():
                    page.get_by_role('button',name='首页',exact=True).click()
                    page.get_by_test_id('receipt-file').set_input_files({'name':'synthetic.png','mimeType':'image/png','buffer':label_png()})
                    command(action='arm',provider='ai',method='POST',path='/v1/chat/completions',fault={'type':'status','status':429})
                    with page.expect_response(lambda r:r.url==origin+'/api/v1/photo-intake/recognize') as result:
                        page.get_by_role('button',name='发送照片并获取草稿').click()
                    assert result.value.status==503,result.value.status
                    page.get_by_text('识别失败：',exact=False).wait_for()
                    with page.expect_response(lambda r:r.url==origin+'/api/v1/photo-intake/recognize') as result:
                        page.get_by_role('button',name='发送照片并获取草稿').click()
                    assert result.value.ok,result.value.status
                    expect(page.get_by_text('识别失败：',exact=False)).to_have_count(0)
                    assert not command(action='state')['writes']
                case('AI-08-photo-rate-limit-ui',ai_fault)
                def activate():
                    page.get_by_role('button',name='设置',exact=True).click()
                    page.get_by_text('已连接 · 只读',exact=True).wait_for()
                    page.get_by_label('确认当前配置是独立、可丢弃的回环测试实例').check()
                    page.get_by_role('button',name='验证写入验收权限').click()
                    page.get_by_text('已连接 · 隔离验收',exact=True).wait_for()
                    page.get_by_role('button',name='首页',exact=True).click()
                    page.get_by_role('button',name='已有元件入库',exact=True).click()
                def ack_loss():
                    activate()
                    page.get_by_label('查找真实元件').fill('P42')
                    page.get_by_role('button',name='搜索',exact=True).click()
                    page.get_by_label('元件',exact=True).select_option('42')
                    page.get_by_label('总入库数量').fill('3')
                    page.get_by_label('库位',exact=True).select_option('2')
                    page.get_by_label('数量',exact=True).fill('3')
                    page.get_by_role('button',name='读取基线并生成审核').click()
                    page.get_by_role('heading',name='本次变更审核').wait_for()
                    expect(page.get_by_role('button',name='确认执行本项')).to_be_disabled()
                    for label in ['已确认这是独立的可丢弃测试实例','已核对 Token 权限','已核对元件身份','允许对该测试实例执行']:
                        page.get_by_label(label,exact=False).check()
                    command(action='arm',method='POST',path='/api/stock/',fault={'type':'lost-ack'})
                    with page.expect_response(lambda r:r.url.startswith(origin+'/api/v1/native/') and r.url.endswith('/execute')) as result:
                        page.get_by_role('button',name='确认执行本项').dblclick()
                    payload=result.value.json();assert payload['state']=='unknown',payload
                    oid=urlparse(result.value.url).path.split('/')[-2]
                    page.get_by_text('写入结果未知，请先恢复读取。',exact=True).wait_for()
                    expect(page.get_by_role('button',name='读取并审核下一项')).to_be_disabled()
                    after=command(action='state');assert len(after['writes'])==1
                    assert after['writes'][0]['body']=={'part':42,'location':2,'quantity':3}
                    assert sum(int(x['quantity']) for x in after['state']['stock'])==13
                    command(action='restart')
                    page.reload();activate()
                    page.get_by_role('heading',name='待恢复操作').wait_for()
                    page.get_by_role('button',name='仅重新读回').click()
                    page.get_by_text('仍未获得可靠的执行证据，请核对服务端审计。',exact=True).wait_for()
                    expect(page.get_by_role('button',name='读取并审核下一项')).to_be_disabled()
                    assert command(action='journal',id=oid)['state']=='unknown'
                    final=command(action='state')
                    assert final['state']==after['state'] and len(final['writes'])==1
                case('ERR-02-lost-ack-restart-ui',ack_loss)
                assert not off_origin,off_origin
                browser.close()
        finally:
            proc.stdin.close()
            try:proc.wait(timeout=15)
            except subprocess.TimeoutExpired:proc.kill();proc.wait()
            assert proc.returncode==0,proc.returncode

if __name__=='__main__':
    run_reliability()
