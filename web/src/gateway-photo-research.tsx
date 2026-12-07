import {useEffect,useRef,useState} from 'react';
import type {PhotoDraft} from '../../src/ai-provider';
import type {Catalog} from '../../src/catalog';
import type {EnrichmentProvider} from '../../src/ai-enrichment-provider';
import type {Suggestion} from '../../src/enrichment-review';
import type {GatewayClient,LcscProduct} from './gateway-client';
import {Button} from './ui';
import {GatewayError} from './gateway-client';

const norm=(value:string)=>value.normalize('NFKC').trim().toLowerCase();
export function GatewayPhotoResearch({draft,catalog,provider,client,lcscConfigured=false,onChange,onLcscApplied,enabled}:{draft:PhotoDraft;catalog:Catalog;provider?:EnrichmentProvider;client?:GatewayClient;lcscConfigured?:boolean;onChange:(d:PhotoDraft)=>void;onLcscApplied?:(product:LcscProduct)=>void;enabled:boolean}){
 const [rows,setRows]=useState<Suggestion[]>([]),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const [keyword,setKeyword]=useState(draft.sku??draft.mpn??'');
 const [products,setProducts]=useState<LcscProduct[]>([]),[selected,setSelected]=useState<LcscProduct|null>(null),[detail,setDetail]=useState<LcscProduct|null>(null);
 const [lcscBusy,setLcscBusy]=useState(false),[lcscNotice,setLcscNotice]=useState('');
 const active=useRef<AbortController|null>(null),lcscActive=useRef<AbortController|null>(null);
 useEffect(()=>()=>{active.current?.abort();lcscActive.current?.abort();active.current=null;lcscActive.current=null},[]);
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
   setRows(found);setNotice(found.length?'以下仅为未验证参数建议；请查阅原厂资料后手动填写、确认。':'没有获得参数建议。可使用 LCSC 检索商品资料。');
  }catch(e){if(active.current===ac&&!ac.signal.aborted)setNotice((e instanceof GatewayError&&e.code==='AI_TIMEOUT'||e instanceof Error&&e.name==='TimeoutError')?'参数建议超时，未获得结果。可重试或手动填写。':'参数建议请求失败，不能视为检索无结果。可重试或手动填写。')}
  finally{if(active.current===ac){active.current=null;setBusy(false)}}
 }
 async function searchLcsc(){
  if(!client||!keyword.trim()||lcscActive.current)return;
  const ac=new AbortController();lcscActive.current=ac;setLcscBusy(true);setLcscNotice('');setProducts([]);setSelected(null);setDetail(null);
  try{
   const result=await client.searchLcsc(keyword.trim(),ac.signal);
   if(lcscActive.current!==ac||ac.signal.aborted)return;
   setProducts(result.products);setLcscNotice(result.products.length?'已取得 LCSC 候选；请逐项核对型号、制造商与封装。':'LCSC 未返回匹配商品，请尝试输入完整型号或 C 编号。');
  }catch(e){if(lcscActive.current===ac&&!ac.signal.aborted)setLcscNotice(e instanceof GatewayError&&e.status===503?'LCSC 接口尚未配置。请在 Gateway 设置中配置或联系管理员。':e instanceof GatewayError&&e.status===429?'已达到本地安全请求限额，请稍后重试。':'LCSC 检索失败；这不代表商品不存在。请检查网络或稍后重试。')}
  finally{if(lcscActive.current===ac){lcscActive.current=null;setLcscBusy(false)}}
 }
 async function readDetails(product:LcscProduct){
  if(!client||lcscActive.current)return;
  const ac=new AbortController();lcscActive.current=ac;setLcscBusy(true);setSelected(product);setDetail(null);setLcscNotice('');
  try{
   const result=await client.lcscProduct(product.productNumber,ac.signal);
   if(lcscActive.current!==ac||ac.signal.aborted)return;
   setDetail(result.product);setLcscNotice('商品详情已读取。资料仍需人工核对，不会自动写入库存。');
  }catch{if(lcscActive.current===ac&&!ac.signal.aborted)setLcscNotice('商品详情读取失败；候选搜索结果仍保留，未修改草稿。')}
  finally{if(lcscActive.current===ac){lcscActive.current=null;setLcscBusy(false)}}
 }
 function cancelLcsc(){lcscActive.current?.abort();lcscActive.current=null;setLcscBusy(false);setLcscNotice('已取消 LCSC 请求；当前草稿未更改。')}
 function applyCandidate(){
  if(!detail)return;
  const next:PhotoDraft={...draft,parameters:{...draft.parameters},sourceUrls:[...draft.sourceUrls],fieldEvidence:{}};
  const conflicts:string[]=[];
  const fill=(key:'name'|'manufacturer'|'mpn'|'supplier'|'sku'|'datasheetUrl'|'imageUrl',value:string|null)=>{
   if(!value)return;
   const before=next[key];
   if(!before?.trim())next[key]=value;
   else if(norm(before)!==norm(value))conflicts.push(key);
  };
  fill('name',detail.name);fill('manufacturer',detail.manufacturer);fill('mpn',detail.mpn);
  fill('supplier','LCSC');fill('sku',detail.productNumber);
  fill('datasheetUrl',detail.datasheetUrl);fill('imageUrl',detail.imageUrl);
  const sources=[detail.productUrl,detail.datasheetUrl,detail.imageUrl].filter((v):v is string=>!!v);
  next.sourceUrls=[...new Set([...next.sourceUrls,...sources])].slice(0,100);
  const evidenceUrl=detail.productUrl;
  if(detail.datasheetUrl)next.fieldEvidence!.datasheetUrl=[{url:evidenceUrl,locator:'LCSC 官方商品详情 · Datasheet'}];
  if(detail.imageUrl)next.fieldEvidence!.imageUrl=[{url:evidenceUrl,locator:'LCSC 官方商品详情 · Product image'}];
  const category=catalog.categories.find(c=>c.key===draft.category);
  const packageKey=category?.parameters.find(k=>k.toLowerCase()==='package'||/封装|package/i.test(catalog.fieldDefinitions[k]?.labelZh??''));
  if(packageKey&&detail.package){
   const before=next.parameters[packageKey];
   if(!before?.trim())next.parameters[packageKey]=detail.package;
   if(!before?.trim()||norm(before)===norm(detail.package))next.fieldEvidence![packageKey]=[{url:evidenceUrl,locator:'LCSC 官方商品详情 · Package'}];
   else conflicts.push('package');
  }
  onChange(next);
  onLcscApplied?.(detail);
  setLcscNotice(conflicts.length?'已填入空白字段；与当前草稿冲突的字段保持原值，请人工比较。':'已填入空白字段。请逐项核对并重新确认草稿；未覆盖任何已有值。');
 }
  return <section className="studio-surface space-y-3" aria-label="商品资料补全">
  <div className="flex items-center justify-between gap-2">
   <h3 className="text-sm font-semibold">商品资料补全</h3>
   <span className="text-xs text-muted">{lcscConfigured?'立创官方 API':'立创公开检索'}</span>
  </div>
  <p className="text-xs text-muted">{lcscConfigured?'LCSC 官方只读 API 已配置。搜索和详情读取不会写入 InvenTree。':'已启用 LCSC 免密钥公开商品检索（只读），搜索和详情读取不会写入 InvenTree。'}</p>
  <div className="space-y-2">
   <div className="flex items-end gap-2"><label className="block text-xs font-medium text-muted flex-1">LCSC / MPN 料号<input aria-label="LCSC 或制造商型号" className="studio-editor-input" value={keyword} disabled={lcscBusy} onChange={e=>setKeyword(e.target.value)} placeholder="C 编号或制造商型号"/></label><Button size="sm" disabled={!client||lcscBusy||!keyword.trim()} onClick={()=>void searchLcsc()}>{lcscBusy?'查询中…':'搜索 LCSC'}</Button></div>
   {lcscBusy&&<Button size="sm" variant="ghost" onClick={cancelLcsc}>取消检索</Button>}
   {products.map(product=><div key={product.productNumber} className="studio-inset space-y-1.5">
    <div className="flex flex-wrap items-center justify-between gap-2">
     <strong className="text-sm">{product.productNumber} · {product.mpn??'MPN 未提供'}</strong>
     <Button size="sm" variant="secondary" disabled={lcscBusy} onClick={()=>void readDetails(product)}>读取详情并核对</Button>
    </div>
    <p className="text-xs text-muted">{[product.name,product.manufacturer,product.package].filter(Boolean).join(' · ')}</p>
   </div>)}
   {selected&&detail&&<div className="studio-inset space-y-2">
    <strong>已读取：{detail.productNumber}</strong>
    <p className="text-sm">{detail.name??'名称未知'}{detail.manufacturer?' · '+detail.manufacturer:''}{detail.mpn?' · '+detail.mpn:''}</p>
    {detail.package&&<p className="text-xs text-muted">封装：{detail.package}{detail.catalogName?` · ${detail.catalogName}`:''}</p>}
    {detail.parameters&&detail.parameters.length>0&&<div className="grid grid-cols-2 gap-1 text-xs text-muted">{detail.parameters.slice(0,8).map(p=><span key={p.name}>{p.name}：{p.value}</span>)}</div>}
    <div className="flex flex-wrap items-center gap-3 text-xs">{detail.datasheetUrl&&<a className="underline text-primary" href={detail.datasheetUrl} target="_blank" rel="noopener noreferrer">Datasheet</a>}<a className="underline text-primary" href={detail.cnProductUrl??detail.productUrl} target="_blank" rel="noopener noreferrer">立创商品页</a></div>
    <Button size="sm" onClick={applyCandidate}>只填入草稿空白字段</Button>
   </div>}
   {lcscNotice&&<p role="status" className="text-xs text-muted">{lcscNotice}</p>}
  </div>
  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-line">
   <Button size="sm" variant="secondary" disabled={!provider||!enabled||busy} title={provider&&!enabled?'请先完成分类与关键字段确认':'生成仅作草稿的参数建议'} onClick={()=>void suggest()}>{busy?'生成建议中…':'请求 AI 参数建议'}</Button>
   {busy&&<Button size="sm" variant="ghost" onClick={()=>{active.current?.abort();active.current=null;setBusy(false);setNotice('已取消参数建议')}}>取消建议</Button>}
   {notice&&<span role="status" className="text-xs text-muted">{notice}</span>}
  </div>
  {rows.map(r=><div key={r.key} className="studio-inset space-y-1"><div className="flex flex-wrap items-center justify-between gap-2"><strong>{catalog.fieldDefinitions[r.key]?.labelZh??r.key}</strong><span className="text-xs text-warn">未验证 · 无来源证据 · 不自动采用</span></div><p className="text-sm break-all">{r.value}</p></div>)}
 </section>
}
