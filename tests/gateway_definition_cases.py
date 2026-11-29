"""Issue #191 DEF-06 slice; shares actual Gateway HTTPS fixture and evidence."""
from gateway_case_evidence import PREPARE, EXECUTE

def csv_import(page, origin, evidence, definition_writes, parts, stocks, approve_definition):
    evidence.begin('DEF-06')
    before=len(definition_writes)
    stock_before=[dict(x) for x in stocks]
    page.get_by_role('button',name='返回库存',exact=True).click()
    page.get_by_role('button',name='新元件 / 批量建档',exact=True).click()
    page.get_by_label('分类',exact=True).select_option('12')
    def preview():
        page.get_by_role('button',name='导入 CSV 批量建档').click()
        page.get_by_label('真实批量 CSV 内容').fill('PN,Name,description\nR-01,Existing,\nDUP,Duplicate,\nDUP,Duplicate again,\nNO-NAME,,\nFIX-CSV-1,CSV accepted,"a,b"\nFIX-CSV-2,CSV not selected,\nFAIL-LOOKUP,Unknown,')
        page.get_by_role('button',name='映射 CSV 字段').click()
        page.get_by_label('CSV 字段 PN',exact=True).select_option('ipn')
        page.get_by_role('button',name='查询真实 IPN 并预览').click()
        page.get_by_text('查询失败，身份未知',exact=True).wait_for()
        assert page.get_by_text('已有 IPN',exact=True).count()==1
        for row in (2,3,4,5,8):
            assert page.get_by_label('审核导入第 '+str(row)+' 行',exact=True).is_disabled()
        assert len(definition_writes)==before and stocks==stock_before
    preview()
    page.get_by_label('审核导入第 6 行',exact=True).check()
    page.get_by_role('button',name='取消 CSV 导入').click()
    assert len(definition_writes)==before
    preview()
    page.get_by_label('审核导入第 6 行',exact=True).check()
    page.get_by_role('button',name='加入逐项审核（1）').click()
    assert page.get_by_text('FIX-CSV-1 · CSV accepted',exact=True).count()==1
    assert len(definition_writes)==before
    approve_definition()
    assert len(definition_writes)==before+1
    path,body=definition_writes[-1]
    assert path=='/api/part/' and body['IPN']=='FIX-CSV-1' and body['description']=='a,b' and body['category']==12
    assert len([p for p in parts if p['IPN']=='FIX-CSV-1'])==1
    assert not any(p['IPN'] in ('FIX-CSV-2','DUP','FAIL-LOOKUP','NO-NAME') for p in parts)
    assert stocks==stock_before
    page.get_by_role('button',name='返回库存',exact=True).click()
    page.get_by_role('button',name='新元件 / 批量建档',exact=True).click()
    page.get_by_label('分类',exact=True).select_option('12')
    page.get_by_role('button',name='导入 CSV 批量建档').click()
    page.get_by_label('真实批量 CSV 内容').fill('ipn,name\nFIX-CSV-1,CSV accepted')
    page.get_by_role('button',name='映射 CSV 字段').click()
    page.get_by_role('button',name='查询真实 IPN 并预览').click()
    page.get_by_text('已有 IPN',exact=True).wait_for()
    assert page.get_by_label('审核导入第 2 行',exact=True).is_disabled()
    page.get_by_role('button',name='取消 CSV 导入').click()
    assert len(definition_writes)==before+1 and stocks==stock_before
    evidence.finish(gateway=[('POST','/api/v1/native-context/part-ipn'),PREPARE,EXECUTE],upstream=[('GET','/api/part/'),('POST','/api/part/'),('GET','/api/part/[0-9]+/')],inventory_writes=1)
