import {useEffect,useRef,useState} from 'react';
import {lcscSearchUrl} from '../../src/photo-intake';
import type {PhotoDraft} from '../../src/ai-provider';
import type {Catalog} from '../../src/catalog';
import type {EnrichmentProvider} from '../../src/ai-enrichment-provider';
import type {Suggestion} from '../../src/enrichment-review';
import {Button} from './ui';
import {GatewayError} from './gateway-client';

// Chat completion is not retrieval. Suggestions are never adopted as evidence.
export function GatewayPhotoResearch({draft,catalog,provider,enabled}:{draft:PhotoDraft;catalog:Catalog;provider?:EnrichmentProvider;enabled:boolean}){
 const [rows,setRows]=useState<Suggestion[]>([]),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const active=useRef<AbortController|null>(null);
 const lookupUrl=lcscSearchUrl(draft);
 useEffect(()=>()=>{active.current?.abort();active.current=null},[]);
 async function suggest(){
  const category=catalog.categories.find(c=>c.key===draft.category);
  if(!provider||!enabled||!category||active.current)return;
  const allowed=category.parameters.filter(k=>!draft.parameters[k]?.trim());
  if(!allowed.length){setRows([]);setNotice('没有待补全的空白参数。');return}
  const ac=new AbortController();active.current=ac;setBusy(true);setRows([]);setNotice('');
  try{
   const result=await provider.enrich({partId:'photo-draft',name:draft.name??draft.mpn??draft.sku??'component',category:category.key,manufacturer:draft.manufacturer??undefined,mpn:draft.mpn??undefined,supplier:draft.supplier??undefined,sku:draft.sku??undefined,known:Object.fromEntries(category.parameters.map(k=>[k,draft.parameters[k]??null])),allowedKeys:allowed,sourceUrls:[]},ac.signal);
   if(active.current!==ac||ac.signal.aborted)return;
   if(result.requiresReview!==true||result.retrievalVerified!==false||!Array.isArray(result.suggestions)||result.suggestions.some(s=>!allowed.includes(s.key)||!Array.isArray(s.evidence)||s.evidence.length))throw Error('unexpected Gateway suggestion contract');
   const found=result.suggestions.filter(s=>typeof s.value==='string'&&s.value.trim()&&!/https?:\/\//i.test(s.value));
   setRows(found);setNotice(found.length?'以下仅为未验证参数建议；请查阅原厂资料后手动填写、确认。':'没有获得参数建议。外部检索仍未配置。');
  }catch(e){if(active.current===ac&&!ac.signal.aborted)setNotice((e instanceof GatewayError&&e.code==='AI_TIMEOUT'||e instanceof Error&&e.name==='TimeoutError')?'参数建议超时，未获得结果。可重试或手动填写。':'参数建议请求失败，不能视为检索无结果。可重试或手动填写。')}
  finally{if(active.current===ac){active.current=null;setBusy(false)}}
 }
 return <section className="studio-surface space-y-3" aria-label="商品资料补全">
  <h3>商品资料补全</h3>
  <p role="status" className="text-sm text-warn">已阻塞：当前 Gateway 未提供可验证的外部商品检索接口，不能自动获取原厂资料、图片或 Datasheet。</p>
  {lookupUrl&&<a href={lookupUrl} target="_blank" rel="noopener noreferrer" className="block text-sm underline">立创商城官方搜索（人工核验）</a>}
  <p className="text-sm text-muted">可人工打开原厂或供应商资料，将核实的 HTTPS 链接和参数填写在本表单；建档时再逐项审核模板与来源位置。</p>
  <Button variant="secondary" disabled={!provider||!enabled||busy} onClick={()=>void suggest()}>{busy?'请求参数建议…':'请求 AI 参数建议'}</Button>
  {!provider&&<p className="text-sm text-muted">AI Agent 未配置。</p>}
  {provider&&!enabled&&<p className="text-sm text-muted">先确认分类及完整制造商/型号或供应商/料号。</p>}
  {busy&&<Button variant="ghost" onClick={()=>{active.current?.abort();active.current=null;setBusy(false);setNotice('已取消参数建议')}}>取消参数建议</Button>}
  {notice&&<p role="status" className="text-sm">{notice}</p>}
  {rows.map(r=><div key={r.key} className="studio-inset space-y-1"><strong>{catalog.fieldDefinitions[r.key]?.labelZh??r.key}</strong><p className="text-sm break-all">{r.value}</p><p className="text-xs text-warn">未验证 · 无来源证据 · 不自动采用</p></div>)}
 </section>
}
