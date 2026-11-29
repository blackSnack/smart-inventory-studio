import {useEffect,useRef,useState} from 'react';
import {Button} from './ui';
import {defaultNativeImportMapping,nativeImportColumns,nativeImportPreview,selectNativeImportRows,type NativeImportMapping,type NativeImportPart,type NativeImportRow} from '../../src/native-batch-import';
const statusLabel:Record<NativeImportRow['status'],string>={unchecked:'待查询',available:'可审核',existing:'已有 IPN',unknown:'查询失败，身份未知',invalid:'无效或重复'};
export function NativeBatchImport({disabled,lookup,onAccept}:{disabled:boolean;lookup:(ipn:string)=>Promise<boolean>;onAccept:(rows:NativeImportPart[])=>void}){
 const [open,setOpen]=useState(false),[csv,setCsv]=useState(''),[headers,setHeaders]=useState<string[]>([]),[mapping,setMapping]=useState<NativeImportMapping[]>([]),[rows,setRows]=useState<NativeImportRow[]>([]),[selected,setSelected]=useState<number[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const epoch=useRef(0);useEffect(()=>()=>{epoch.current++},[]);
 function reset(text:string){epoch.current++;setCsv(text);setHeaders([]);setMapping([]);setRows([]);setSelected([]);setBusy(false);setError('')}
 function close(){reset('');setOpen(false)}
 function mapColumns(){try{const result=nativeImportColumns(csv);setHeaders(result.headers);setMapping(defaultNativeImportMapping(result.headers));setRows([]);setSelected([]);setError('')}catch(e){setError(e instanceof Error?e.message:'CSV 无效')}}
 async function preview(){
  let next:NativeImportRow[];try{next=nativeImportPreview(csv,mapping)}catch(e){setError(e instanceof Error?e.message:'映射无效');return}
  const run=++epoch.current;setRows([]);setSelected([]);setError('');setBusy(true);
  for(const row of next){
   if(epoch.current!==run)return;
   if(row.status!=='unchecked')continue;
   try{row.status=await lookup(row.ipn)?'existing':'available'}catch{row.status='unknown'}
  }
  if(epoch.current===run){setRows(next);setBusy(false)}
 }
 if(!open)return <Button variant="secondary" disabled={disabled} onClick={()=>setOpen(true)}>导入 CSV 批量建档</Button>;
 return <section aria-label="真实批量导入" className="space-y-3">
  <h3>CSV 批量建档</h3>
  <p className="text-sm text-muted">使用当前分类与单位，仅建独立 Partial 元件，不创建库存。未导入的身份、资料或参数需另行审核。</p>
  <label className="block">CSV 文件<input aria-label="真实批量 CSV 文件" type="file" accept=".csv,text/csv" disabled={busy||disabled} onChange={async e=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;const run=++epoch.current;setBusy(true);setError('');try{if(file.size>1000000)throw Error('文件超过 1 MB');const text=await file.text();if(epoch.current===run)reset(text)}catch(e){if(epoch.current===run){setError(e instanceof Error?e.message:'文件读取失败');setBusy(false)}}}}/></label>
  <label className="block">CSV 内容<textarea aria-label="真实批量 CSV 内容" className="w-full rounded-xl border border-line bg-paper p-3 font-mono" disabled={busy||disabled} value={csv} onChange={e=>reset(e.target.value)}/></label>
  <Button variant="secondary" disabled={busy||disabled||!csv.trim()} onClick={mapColumns}>映射 CSV 字段</Button>
  {!!headers.length&&<div className="space-y-2">{headers.map((header,i)=><label className="block" key={header}>{header}<select aria-label={'CSV 字段 '+header} disabled={busy||disabled} value={mapping[i]} onChange={e=>{setMapping(m=>m.map((v,j)=>j===i?e.target.value as NativeImportMapping:v));setRows([]);setSelected([])}}><option value="">待映射</option><option value="ipn">IPN</option><option value="name">名称</option><option value="description">描述</option><option value="ignore">明确忽略</option></select></label>)}<Button variant="secondary" disabled={busy||disabled} onClick={()=>void preview()}>查询真实 IPN 并预览</Button></div>}
  {busy&&<p role="status">正在读取，请勿将未返回结果视为新元件。</p>}
  {error&&<p role="alert" className="text-danger">{error}</p>}
  {!!rows.length&&<div className="space-y-2" aria-label="导入预览">{rows.map(r=><div key={r.row} className="studio-inset space-y-1"><p className="break-all">{r.row} · {r.ipn||'无 IPN'} · {r.name||'未命名'}</p><p className="text-sm break-all">{r.description}</p><p className="text-sm">{statusLabel[r.status]}{r.issues.length?' · '+r.issues.join('；'):''}</p><label className="flex items-center gap-2 min-h-11"><input type="checkbox" aria-label={'审核导入第 '+r.row+' 行'} disabled={disabled||r.status!=='available'} checked={selected.includes(r.row)} onChange={e=>setSelected(s=>e.target.checked?[...s,r.row]:s.filter(n=>n!==r.row))}/>选择本行</label></div>)}<Button disabled={disabled||busy||!selected.length} onClick={()=>{onAccept(selectNativeImportRows(rows,selected));close()}}>加入逐项审核（{selected.length}）</Button></div>}
  <Button variant="ghost" onClick={close}>取消 CSV 导入</Button>
 </section>;
}
