import {useState} from 'react';
import {Button} from './ui';

export function ManualEnrichmentEvidence({label,busy,onApply}:{label:string;busy:boolean;onApply:(url:string,locator:string,confirmed:boolean)=>void}){
 const [url,setUrl]=useState(''),[locator,setLocator]=useState(''),[confirmed,setConfirmed]=useState(false),[error,setError]=useState(false);
 const changed=()=>{setConfirmed(false);setError(false)};
 return <fieldset disabled={busy} className="space-y-2 ml-8 min-w-0">
 <legend className="text-sm font-medium">人工核验来源</legend>
 <label className="block text-sm">来源 HTTPS<input type="url" aria-label={label+' 人工来源 HTTPS'} maxLength={4000} value={url} onChange={e=>{setUrl(e.target.value);changed()}}/></label>
 <label className="block text-sm">章节 / 表格<input aria-label={label+' 来源章节 / 表格'} maxLength={1000} value={locator} onChange={e=>{setLocator(e.target.value);changed()}}/></label>
 <label className="flex items-start gap-2 min-h-11 text-sm"><input type="checkbox" aria-label={label+' 已独立核对来源与字段值'} checked={confirmed} onChange={e=>{setConfirmed(e.target.checked);setError(false)}}/>已独立核对来源与字段值（非 AI 检索证据）</label>
 <Button variant="secondary" disabled={busy||!confirmed||!url.trim()||!locator.trim()} onClick={()=>{try{onApply(url,locator,confirmed);setError(false)}catch{setError(true)}}}>确认 {label} 人工来源</Button>
 {error&&<p role="alert" className="text-sm text-warn">来源无效或字段不再可审核，请核对后重试。</p>}
 </fieldset>
}
