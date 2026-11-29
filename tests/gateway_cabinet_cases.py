"""Additional cabinet checkpoints, using the existing real HTTPS browser fixture."""
import base64, copy, json
from playwright.sync_api import expect
from gateway_case_evidence import PREPARE, EXECUTE

WIDTHS=(320,375,390,430,768,1024,1280,1440,1920)

def capture(page,state,anchor=None):
    original=page.viewport_size
    try:
        for width in WIDTHS:
            page.set_viewport_size({'width':width,'height':844 if width<768 else 900})
            page.evaluate('document.fonts.ready')
            if anchor is None:page.evaluate('window.scrollTo(0,0)')
            else:anchor.evaluate("e=>e.scrollIntoView({block:'start'})")
            assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth+1'),(state,width)
            image=page.screenshot(type='jpeg',quality=45,animations='disabled')
            print('CABINET_IMAGE:'+state+'-'+str(width)+':'+base64.b64encode(image).decode('ascii'),flush=True)
    finally:
        page.set_viewport_size(original)

def run_cabinet_cases(page,origin,evidence,stocks,locations,extra_metadata,location_writes,transfers,rename_writes,fail_stock_locations,lifecycle):
    def button(name):return page.get_by_role('button',name=name,exact=True)
    def back():
        button('返回库存').click()
        dialog=page.get_by_role('dialog',name='返回库存？')
        if dialog.is_visible():dialog.get_by_role('button',name='返回库存',exact=True).click()
        button('仓储').wait_for()
    def approve(first=True):
        with page.expect_response(lambda r:r.url==origin+'/api/v1/native/prepare' and r.request.method=='POST') as prep:
            button('读取基线并生成审核' if first else '读取并审核下一项').click()
        assert prep.value.ok,prep.value.text()
        p=prep.value.json()['preparation']
        expect(button('确认执行本项')).to_be_disabled()
        for label in ['已确认这是独立的可丢弃测试实例','已核对 Token 权限','已核对元件身份','允许对该测试实例执行']:
            page.get_by_label(label,exact=False).check()
        with page.expect_response(lambda r:r.url.startswith(origin+'/api/v1/native/') and r.url.endswith('/execute') and r.request.method=='POST') as sent:
            button('确认执行本项').click()
        assert sent.value.ok,sent.value.text()
        assert sent.value.json()['result']['status']=='verified'
        page.get_by_text('本项已读回验证。',exact=True).wait_for()
        return p
    def open_layout(entry):
        button(entry).click()
        page.get_by_label('柜体根库位',exact=True).select_option('4')
        button('读取现有布局 / 创建绑定草稿').click()
        if entry in ('扩容柜体','编辑布局'):page.get_by_role('region',name='柜体编辑矩阵').wait_for()
        else:button('读取库存并分配迁移').wait_for()
    def expand(rows,cols,screenshot=False):
        open_layout('扩容柜体')
        page.get_by_label('层数',exact=True).fill(str(rows));page.get_by_label('列数',exact=True).fill(str(cols))
        button('1 格').click();button('扩容草稿').click()
        if screenshot:capture(page,'expand',page.get_by_role('region',name='柜体编辑矩阵'))
        button('读取库存并分配迁移').click();page.get_by_text('无需库存迁移',exact=True).wait_for()
    back()
    evidence.begin('CAB-03')
    before=copy.deepcopy(stocks);count=len(location_writes)
    button('创建库位').click();page.get_by_label('上级结构库位').select_option('4');page.get_by_label('库位名称',exact=True).fill('Fixture spare')
    approve();assert len(location_writes)==count+1
    spare=next(x['pk'] for x in locations if x['name']=='Fixture spare')
    back();button('库位重命名').click();page.get_by_label('原库位').select_option(str(spare));page.get_by_label('新名称').fill('Fixture renamed spare');approve()
    assert rename_writes[-1]==(spare,{'name':'Fixture renamed spare'}) and stocks==before
    back()
    # Numbering uses the same reviewed real rename and metadata queue, not local names.
    old_numbering=copy.deepcopy(extra_metadata['4']['smart_inventory']['cabinet']);bound=old_numbering['leafBindings'][0]['locationId']
    open_layout('修改库位编号');page.get_by_label('格子编号前缀').fill('N')
    page.get_by_role('heading',name='命名迁移预览').wait_for();page.get_by_text('1 项重命名 · 库存与库位 ID 保持不变',exact=True).wait_for()
    button('读取库存并分配迁移').click();page.get_by_text('无需库存迁移',exact=True).wait_for()
    approve();approve(False)
    numbered=extra_metadata['4']['smart_inventory']['cabinet'];assert numbered['leafBindings']==old_numbering['leafBindings']
    assert numbered['layout']['cells'][0]['id']==old_numbering['layout']['cells'][0]['id']
    assert numbered['layout']['cells'][0]['name']=='N-L1-R1-C1' and next(x for x in locations if str(x['pk'])==bound)['name']=='N-L1-R1-C1' and stocks==before
    back();evidence.finish(gateway=[PREPARE,EXECUTE],upstream=[('POST','/api/stock/location/'),('PATCH','/api/stock/location/'+str(spare)+'/'),('PATCH','/api/stock/location/'+bound+'/'),('PATCH','/api/metadata/stocklocation/4/')],inventory_writes=4)
    # Prepare a 2x2 cabinet through the normal approved workflow, then verify 2x2 -> 3x3 separately.
    expand(2,2)
    for i in range(4):approve(i==0)
    back()
    evidence.begin('CAB-04')
    old=copy.deepcopy(extra_metadata['4']['smart_inventory']['cabinet']);before=copy.deepcopy(stocks);count=len(location_writes)
    expand(3,3,True)
    for i in range(6):approve(i==0)
    current=extra_metadata['4']['smart_inventory']['cabinet']
    assert len(current['layout']['cells'])==9 and len(location_writes)==count+5 and stocks==before
    assert current['layout']['cells'][:4]==old['layout']['cells'] and current['leafBindings'][:4]==old['leafBindings']
    back();evidence.finish(gateway=[PREPARE,EXECUTE],upstream=[('POST','/api/stock/location/'),('PATCH','/api/metadata/stocklocation/4/')],inventory_writes=6)
    evidence.begin('CAB-05')
    old=copy.deepcopy(current);before=copy.deepcopy(stocks)
    open_layout('编辑布局');matrix=page.get_by_role('region',name='柜体编辑矩阵');cell=old['layout']['cells'][0]
    matrix.get_by_role('button',name='编辑抽屉 '+cell['name']).click();button('子格 1').click();button('5 格').click();button('应用拆分').click()
    matrix.get_by_role('button',name='编辑抽屉 '+cell['name']).click();button('子格 1').click();button('自定义').click();page.get_by_label('自定义格数').fill('7');button('上下排列').click();button('应用拆分').click()
    expect(matrix.get_by_text('11 格',exact=True)).to_be_visible()
    matrix.get_by_role('button',name='编辑抽屉 '+cell['name']).click();button('子格 1').click();button('子格 3').click();expect(button('应用合并')).to_be_disabled()
    capture(page,'recursive',page.get_by_role('group',name='抽屉分隔'))
    back();assert stocks==before and extra_metadata['4']['smart_inventory']['cabinet']==old
    evidence.finish(gateway=[('POST','/api/v1/native-context/metadata')],upstream=[('GET','/api/metadata/stocklocation/4/')],inventory_writes=0)
    evidence.begin('CAB-06')
    leaf=int(old['leafBindings'][0]['locationId']);stock_id=max(x['pk'] for x in stocks)+1
    stocks.append({'pk':stock_id,'part':42,'location':leaf,'quantity':'10','batch':'CAB','serial':None,'status':10,**lifecycle})
    before=copy.deepcopy(stocks);count=len(transfers);created=len(location_writes)
    open_layout('编辑布局');matrix=page.get_by_role('region',name='柜体编辑矩阵')
    matrix.get_by_role('button',name='编辑抽屉 '+cell['name']).click();button('子格 1').click();button('2 格').click();button('应用拆分').click()
    button('读取库存并分配迁移').click();page.get_by_role('heading',name='库存重新分配').wait_for()
    button('选择迁移目标').click();dialog=page.get_by_role('dialog',name='选择迁移目标')
    dialog.get_by_role('button',name='选择目标抽屉 '+cell['name']).click();capture(page,'migration-picker')
    dialog.get_by_role('button',name='选择 '+cell['name']+' · 1号格（待创建）',exact=True).click()
    page.get_by_label('库存 #'+str(stock_id)+' 至 '+cell['name']+' · 1号格 数量').fill('3')
    button('选择迁移目标').click();dialog.get_by_role('button',name='选择目标抽屉 '+cell['name']).click()
    dialog.get_by_role('button',name='选择 '+cell['name']+' · 2号格（待创建）',exact=True).click()
    capture(page,'migration-allocated')
    for i in range(6):approve(i==0)
    current=extra_metadata['4']['smart_inventory']['cabinet'];new_leaves=[int(b['locationId']) for b in current['leafBindings'][:2]]
    assert len(location_writes)==created+2 and len(transfers)==count+2
    assert transfers[-2]=={'items':[{'pk':stock_id,'quantity':'3','merge':False}],'location':new_leaves[0]}
    assert transfers[-1]=={'items':[{'pk':stock_id,'quantity':'7','merge':False}],'location':new_leaves[1]}
    assert next(x for x in stocks if x['pk']==stock_id)['location']==new_leaves[1]
    assert sum(int(x['quantity']) for x in stocks if x['pk']==stock_id or x['parent']==stock_id)==10
    assert next(x for x in locations if x['pk']==leaf)['name']=='__studio_retired_'+str(leaf)
    assert current['leafBindings'][2:]==old['leafBindings'][1:] and current['layout']['cells'][1:]==old['layout']['cells'][1:]
    assert [x for x in stocks if x['pk']!=stock_id and x['parent']!=stock_id]==[x for x in before if x['pk']!=stock_id]
    back();evidence.finish(gateway=[PREPARE,EXECUTE],upstream=[('POST','/api/stock/location/'),('POST','/api/stock/transfer/'),('PATCH','/api/stock/location/'+str(leaf)+'/'),('PATCH','/api/metadata/stocklocation/4/')],inventory_writes=6)
    evidence.begin('CAB-07')
    before=copy.deepcopy(stocks);saved=copy.deepcopy(current)
    open_layout('编辑布局');matrix=page.get_by_role('region',name='柜体编辑矩阵');matrix.get_by_role('button',name='编辑抽屉 '+cell['name']).click();button('子格 1').click();button('子格 2').click();button('应用合并').click()
    button('读取库存并分配迁移').click();page.get_by_role('heading',name='库存重新分配').wait_for()
    button('读取基线并生成审核').click();page.get_by_role('alert').wait_for()
    assert stocks==before and extra_metadata['4']['smart_inventory']['cabinet']==saved
    back();evidence.finish(gateway=[('POST','/api/v1/native-context/choices')],upstream=[('GET','/api/stock/')],inventory_writes=0)
    evidence.begin('READ-03')
    page.get_by_text('读取柜体布局',exact=True).click();page.get_by_label('柜体根库位').select_option('4');button('读取布局').click()
    region=page.get_by_role('region',name='仓储矩阵');region.wait_for()
    fail_stock_locations.add(str(new_leaves[0]))
    try:
        button('读取库存记录').click();page.get_by_text('部分库位读取失败，库存状态保持未知。',exact=True).wait_for()
        region.get_by_role('button',name=cell['name'],exact=False).click()
        page.get_by_role('button',name='查看库位 '+str(new_leaves[0]),exact=True).get_by_text('库存未知',exact=True).wait_for()
    finally:fail_stock_locations.clear()
    button('查看库位 '+str(new_leaves[0])).click();page.get_by_role('dialog',name='库位库存详情').get_by_text('3 件',exact=False).wait_for()
    evidence.finish(gateway=[('GET','/api/v1/metadata'),('GET','/api/v1/stock')],upstream=[('GET','/api/metadata/stocklocation/4/'),('GET','/api/stock/')],inventory_writes=0)
