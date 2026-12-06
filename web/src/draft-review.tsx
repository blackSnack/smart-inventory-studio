import {hasStrongPhotoIdentity,photoReviewValues,photoReviewComplete,photoReviewAfterEdit,validPhotoField} from '../../src/photo-intake';
import {normalizeLcscParam,normalizeParameterValue} from '../../src/unit-conversion';
import {translateLcscCatalogPath,type ParamConversionRecord} from '../../src/lcsc-param-map';
import {PhotoResearch} from './photo-research';
import {GatewayPhotoResearch} from './gateway-photo-research';import {lcscImageSrc,type GatewayClient,type LcscProduct} from './gateway-client';
import type {EnrichmentProvider} from '../../src/ai-enrichment-provider';import type {GatewayConfig} from './receiving-page';
import {useState} from 'react';import {Button,Panel} from './ui';import {Check,Edit,FileText,Sparkles,ZoomIn} from './icons';import {ImageLightbox} from './photo-picker';import type {PhotoDraft} from '../../src/ai-provider';import {parseDraft} from '../../src/ai-provider';import type {Catalog} from '../../src/catalog';
const fields=[['name','元件名称'],['manufacturer','制造商'],['mpn','MPN'],['supplier','供应商'],['sku','SKU'],['datasheetUrl','Datasheet 链接'],['imageUrl','产品图片链接']] as const;
export function DraftReview({draft,catalog,onChange,onApproved,actionLabel='导出审核草稿',compact=false,identityRequired=false,photoReview=false,gateway,managedResearch,gatewayClient,lcscConfigured=false,conflicts=[],quantity=null,quantityNotice=null,lcscProduct=null,lcscMode='exact',paramConversions={},autoMatched=false,onQuantityChange,onLcscApplied,onOpenEvidence,onRetry}:{draft:PhotoDraft;catalog:Catalog;onChange:(d:PhotoDraft)=>void;onApproved?:(d:PhotoDraft)=>void;actionLabel?:string;compact?:boolean;identityRequired?:boolean;photoReview?:boolean;gateway?:GatewayConfig;managedResearch?:EnrichmentProvider;gatewayClient?:GatewayClient;lcscConfigured?:boolean;conflicts?:string[];quantity?:number|null;quantityNotice?:string|null;lcscProduct?:LcscProduct|null;lcscMode?:'exact'|'reference';paramConversions?:Record<string,ParamConversionRecord>;autoMatched?:boolean;onQuantityChange?:(qty:number)=>void;onLcscApplied?:(product:LcscProduct)=>void;onOpenEvidence?:()=>void;onRetry?:()=>void}){
 const [approved,setApproved]=useState(false),[error,setError]=useState(''),[confirmed,setConfirmed]=useState<Record<string,string>>({}),[researchPending,setResearchPending]=useState(false),[conflictReviewed,setConflictReviewed]=useState(false);
 const [showEditor,setShowEditor]=useState(!lcscProduct);
 const [imgFailed,setImgFailed]=useState(false);
 const [imgLightbox,setImgLightbox]=useState(false);
 const [qtyText,setQtyText]=useState(String(quantity&&quantity>0?quantity:1));
 const parsedQty=Number(qtyText);const validQty=Number.isSafeInteger(parsedQty)&&parsedQty>0?parsedQty:null;
 const conflictsResolved=!conflicts.length||conflictReviewed;
 const values=photoReviewValues(draft),total=Object.keys(values).length,done=Object.entries(values).filter(([k,v])=>confirmed[k]===v).length;const validValues=Object.fromEntries(Object.entries(values).filter(([k,v])=>validPhotoField(k,v,draft,catalog)));const complete=!photoReview||photoReviewComplete(draft,confirmed)&&Object.keys(validValues).length===total&&conflictsResolved;
 function confirmField(k:string){if(validValues[k]!==undefined)setConfirmed(v=>({...v,[k]:values[k]}))}
 function reviewMark(k:string,label:string){if(!photoReview||values[k]===undefined)return null;const isDone=confirmed[k]===values[k]&&validValues[k]!==undefined;return isDone?<span className="studio-confirm-pill" data-confirmed="true" aria-label={label+' 已确认'}><Check/></span>:<button type="button" className="studio-confirm-pill" aria-label={'确认 '+label} title={'确认 '+label} disabled={validValues[k]===undefined} onClick={()=>confirmField(k)}><Check/></button>}
 const identityKeys=['name','manufacturer','mpn','supplier','sku','category'];const identityConfirmed=identityKeys.every(k=>values[k]===undefined||confirmed[k]===values[k]);
 const category=catalog.categories.find(c=>c.key===draft.category);
 const extra=Object.keys(draft.parameters).filter(k=>!category?.parameters.includes(k));
 function edit(d:PhotoDraft,fromResearch=false){const changedIdentity=['manufacturer','mpn','supplier','sku','category'].some(k=>d[k as keyof PhotoDraft]!==draft[k as keyof PhotoDraft]);if(photoReview&&changedIdentity&&!fromResearch){const parameters={...d.parameters};for(const k of Object.keys(draft.fieldEvidence??{}))if(k!=='datasheetUrl'&&k!=='imageUrl')delete parameters[k];d={...d,parameters,sourceUrls:[],datasheetUrl:null,imageUrl:null,fieldEvidence:{}}}setConfirmed(v=>photoReviewAfterEdit(draft,d,v));setConflictReviewed(false);setApproved(false);setError('');if(d.fieldEvidence){const identityChanged=['category','manufacturer','mpn','supplier','sku','name'].some(k=>d[k as keyof PhotoDraft]!==draft[k as keyof PhotoDraft]);d={...d,fieldEvidence:identityChanged&&!fromResearch?{}:Object.fromEntries(Object.entries(d.fieldEvidence).filter(([k,e])=>(fromResearch||(k==='datasheetUrl'||k==='imageUrl'?d[k]===draft[k]:d.parameters[k]===draft.parameters[k]))&&e.every(x=>d.sourceUrls.includes(x.url))))}}onChange(d)}
 const nullable=(s:string)=>s.trim()?s:null;
 function save(){try{const d=parseDraft({...draft,sourceUrls:draft.sourceUrls.map(s=>s.trim()).filter(Boolean)},catalog.categories.map(c=>c.key));if(!approved||!complete||researchPending||!d.name?.trim()||!category||extra.length)throw Error('审核、分类、名称及未映射参数必须处理');if(onApproved){onApproved(d);return}const u=URL.createObjectURL(new Blob([JSON.stringify({catalogVersion:catalog.catalogVersion,review:'draft_reviewed_not_identity_verified',draft:d},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=u;a.download='part-draft.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)}catch(e){setError(e instanceof Error?e.message:'草稿无效')}}
 function confirmCard(){
  try{
   const fallbackName=draft.name?.trim()||draft.mpn?.trim()||draft.sku?.trim()||'';
   const d=parseDraft({...draft,name:fallbackName||null,sourceUrls:draft.sourceUrls.map(s=>s.trim()).filter(Boolean)},catalog.categories.map(c=>c.key));
   if(!conflictsResolved)throw Error('请先勾选确认标签冲突');
   if(!d.name?.trim())throw Error('请先填写元件名称或 MPN');
   setConfirmed(values);setApproved(true);setError('');
   onApproved?.(d);
  }catch(e){setError(e instanceof Error?e.message:'草稿无效')}
 }
 const renderField=([k,label]:typeof fields[number])=><div key={k} className="studio-field-card"><div className="flex items-center justify-between gap-2 min-h-7"><label htmlFor={`draft-${k}`} className="text-xs font-medium text-muted truncate">{label}</label>{reviewMark(k,label)}</div><input id={`draft-${k}`} aria-label={label} className="studio-editor-input" value={draft[k]??''} placeholder="未填写" onChange={e=>edit({...draft,[k]:nullable(e.target.value)})}/></div>;
 const renderParam=(k:string)=>{
  const def=catalog.fieldDefinitions[k],cur=draft.parameters[k]??'',conv=paramConversions[k],live=cur.trim()?normalizeParameterValue(cur,def.unit,k):null;
  const canConvert=!!live&&live.converted&&live.value!==cur.trim();
  const labelText=`${def.labelZh}${def.unit?' · '+def.unit:''}`;
  return <div key={k} className="studio-field-card"><div className="flex items-center justify-between gap-2 min-h-7"><label htmlFor={`param-${k}`} className="text-xs font-medium text-muted truncate">{labelText}</label>{reviewMark('parameter:'+k,def.labelZh)}</div><input id={`param-${k}`} aria-label={labelText} className="studio-editor-input" value={cur} placeholder="未知" onChange={e=>edit({...draft,parameters:{...draft.parameters,[k]:nullable(e.target.value)}})}/>{canConvert&&<button type="button" title={live.note??''} className="studio-convert-pill" onClick={()=>edit({...draft,parameters:{...draft.parameters,[k]:live.value}})}>换算 → {live.value}</button>}{!canConvert&&conv&&<span className="block text-[11px] text-muted truncate" title={conv.note}>{conv.note}</span>}{draft.fieldEvidence?.[k]?.map((e,i)=><a key={i} className="block text-xs underline break-all" href={e.url} target="_blank" rel="noopener noreferrer">{e.locator} · {new URL(e.url).hostname}</a>)}</div>;
 };
 const essential=category?.identityPolicy.fields??[],others=category?.parameters.filter(k=>!essential.includes(k))??[];
 const sources=<><div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">{fields.filter(([k])=>k!=='name').map(renderField)}</div><div className="studio-field-card"><div className="flex items-center justify-between gap-2 min-h-7"><label htmlFor="draft-sourceUrls" className="text-xs font-medium text-muted">来源链接（每行一个）</label>{reviewMark('sourceUrls','来源链接')}</div><textarea id="draft-sourceUrls" aria-label="来源链接（每行一个）" className="studio-editor-input w-full border border-line rounded-lg bg-paper p-2 text-xs" value={draft.sourceUrls.join('\n')} onChange={e=>edit({...draft,sourceUrls:e.target.value.split('\n')})}/></div>{[...draft.sourceUrls,draft.datasheetUrl,draft.imageUrl].filter((v):v is string=>!!v&&v.startsWith('https://')).map((v,i)=><a key={i} href={v} target="_blank" rel="noopener noreferrer" className="block text-xs break-all underline text-primary">{v}</a>)}</>;
 const categoryLabel=(category as (typeof category & {labelZh?:string})|undefined)?.labelZh??lcscProduct?.catalogName??'未归类';
 const cnCategoryPath=lcscProduct?(translateLcscCatalogPath(lcscProduct.parentCatalogs??[],lcscProduct.catalogName)??categoryLabel):categoryLabel;
 const seenSpecLabels=new Set<string>();
 const specAliases:Record<string,string[]>={resistance:['阻值'],tolerance:['精度','容差'],rated_power:['功率','额定功率'],rated_voltage:['最大工作电压','额定电压'],resistor_type:['电阻类型'],tcr:['温度系数','电阻温度系数'],operating_temperature:['工作温度','工作结温','工作结温范围']};
 const cardSpecs:Array<[string,string,string|null]>=[];
 if(draft.parameters.package){seenSpecLabels.add('封装');cardSpecs.push(['封装',draft.parameters.package,null])}
 for(const [k,v] of Object.entries(draft.parameters)){
  if(k==='package'||!v)continue;
  const label=catalog.fieldDefinitions[k]?.labelZh??k;
  seenSpecLabels.add(label);
  for(const alias of specAliases[k]??[])seenSpecLabels.add(alias);
  cardSpecs.push([label,String(v),paramConversions[k]?.note??null]);
 }
 if(lcscMode==='exact'&&lcscProduct?.parameters){
  for(const p of lcscProduct.parameters){
   if(/封装|package/i.test(p.name)||seenSpecLabels.has(p.name))continue;
   seenSpecLabels.add(p.name);
   const n=normalizeLcscParam(p.name,p.value);
   cardSpecs.push([p.name,n.value,n.converted?n.note:null]);
   if(cardSpecs.length>=12)break;
  }
 }
 const cardImage=lcscImageSrc(lcscMode==='exact'?draft.imageUrl:lcscProduct?.imageUrl);
 const chinaProductUrl=lcscProduct?(lcscProduct.cnProductUrl??(lcscProduct.productUrl?.includes('szlcsc.com')?lcscProduct.productUrl:'https://so.szlcsc.com/global.html?k='+encodeURIComponent(lcscProduct.productNumber))):null;

 return <Panel className="space-y-4">
  {photoReview&&lcscProduct&&<section className="studio-surface space-y-3" aria-label="商品参数卡">
   <div className="flex items-start gap-3">
    {cardImage&&!imgFailed&&<button type="button" className="studio-photo-thumb relative w-16 h-16 shrink-0 rounded-lg border border-line bg-paper p-1 overflow-hidden" aria-label="放大查看商品图片" onClick={()=>setImgLightbox(true)}><img src={cardImage} alt={draft.name||draft.mpn||'元件图片'} loading="lazy" decoding="async" className="w-full h-full object-contain" onError={()=>setImgFailed(true)}/><span aria-hidden="true" className="studio-photo-zoom-badge"><ZoomIn/></span></button>}
    <div className="min-w-0 flex-1 space-y-1">
     <div className="flex flex-wrap items-center gap-2">
      <h3 className="font-semibold break-all">{lcscMode==='reference'?(draft.name||'未命名元件'):(draft.mpn||draft.name||'未命名元件')}</h3>
      {lcscMode==='reference'?<span className="text-xs px-2 py-0.5 rounded bg-sage border border-line">立创类目参考（非实物型号）</span>:draft.sku&&<span className="text-xs px-2 py-0.5 rounded bg-canvas border border-line">{draft.supplier||'LCSC'} {draft.sku}</span>}
     </div>
     <p className="text-sm text-muted break-words">{[lcscMode==='exact'&&draft.name&&draft.name!==draft.mpn?draft.name:null,draft.manufacturer,cnCategoryPath].filter(Boolean).join(' · ')}</p>
     {draft.description&&<p className="text-xs text-muted break-words">{draft.description}</p>}
    </div>
   </div>
   {cardSpecs.length>0&&<dl className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-line text-sm">
    {cardSpecs.map(([k,v,note])=><div key={k} className="min-w-0"><dt className="text-xs text-muted truncate">{k}</dt><dd className="font-medium break-words">{v}{note&&<span className="block text-[11px] font-normal text-muted">{note}</span>}</dd></div>)}
   </dl>}
   {lcscMode==='reference'&&lcscProduct.parameters&&lcscProduct.parameters.length>0&&<p className="text-xs text-muted pt-1 border-t border-line">立创同类目参数模板（{cnCategoryPath}）：{lcscProduct.parameters.map(p=>p.name).join(' · ')}</p>}
   <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-line">
    <label className="flex items-center gap-2 text-sm font-medium">
     <span>入库数量</span>
     <input aria-label="入库数量" type="number" inputMode="numeric" min="1" className="studio-editor-input !w-24 text-center tabular-nums" value={qtyText} onChange={e=>{setQtyText(e.target.value);const n=Number(e.target.value);if(Number.isSafeInteger(n)&&n>0)onQuantityChange?.(n)}}/>
     <span className="text-xs text-muted">件</span>
    </label>
    <div className="flex flex-wrap gap-3 text-sm">
     {draft.datasheetUrl&&<a href={draft.datasheetUrl} target="_blank" rel="noopener noreferrer" className="underline text-primary">Datasheet</a>}
     {chinaProductUrl&&<a href={chinaProductUrl} target="_blank" rel="noopener noreferrer" className="underline text-primary">立创商品页</a>}
    </div>
   </div>
   {!showEditor&&<>
    {conflicts.length>0&&<div className="space-y-2 pt-2 border-t border-line">{conflicts.map(c=><p key={c} className="text-xs text-warn">{c}</p>)}<label className="flex gap-2 items-start text-sm min-h-11"><input type="checkbox" checked={conflictReviewed} onChange={e=>setConflictReviewed(e.target.checked)}/>已核对冲突并采用当前参数卡数据</label></div>}
    {error&&<p role="alert" className="text-warn text-sm">{error}</p>}
    <div className="flex flex-wrap items-center gap-2 pt-1">
     {autoMatched
      ?<><Button size="sm" variant="secondary" onClick={()=>setShowEditor(true)}><Edit/>编辑</Button><Button size="sm" variant="ghost" disabled={researchPending||(!onRetry&&(!conflictsResolved||!(draft.name?.trim()||draft.mpn?.trim())||validQty===null))} onClick={()=>{if(onRetry)onRetry();else confirmCard()}}><Sparkles/>重新识别</Button></>
      :<><Button size="sm" disabled={researchPending||!conflictsResolved||!(draft.name?.trim()||draft.mpn?.trim())||validQty===null} onClick={confirmCard}>确认并核对库存</Button><Button size="sm" variant="secondary" onClick={()=>setShowEditor(true)}><Edit/>编辑</Button>{onRetry&&<Button size="sm" variant="ghost" onClick={onRetry}><Sparkles/>重新识别</Button>}</>}
     {onOpenEvidence&&<Button size="sm" variant="ghost" className="ml-auto" onClick={onOpenEvidence}><FileText/>原始数据</Button>}
    </div>
   </>}
   {cardImage&&!imgFailed&&<ImageLightbox open={imgLightbox} src={cardImage} title={draft.mpn||draft.name||'商品图片'} alt={draft.name||draft.mpn||'商品图片'} onClose={()=>setImgLightbox(false)}/>}
  </section>}

  {showEditor&&<>
   <div className="flex flex-wrap items-center justify-between gap-2">{!compact&&<h3 className="font-semibold">元件资料审核</h3>}{quantityNotice&&<span className="text-xs px-2 py-0.5 rounded bg-sage border border-line font-medium">{quantityNotice}</span>}<div className="flex items-center gap-2 ml-auto">{onOpenEvidence&&<Button variant="ghost" size="sm" onClick={onOpenEvidence}><FileText/>原始数据</Button>}{photoReview&&lcscProduct&&<Button variant="ghost" size="sm" onClick={()=>setShowEditor(false)}>返回参数卡</Button>}</div></div>
   <div className="studio-surface space-y-2.5"><h3>基本信息</h3><div className="studio-field-card"><div className="flex items-center justify-between gap-2 min-h-7"><label htmlFor="draft-category" className="text-xs font-medium text-muted">元件分类</label>{reviewMark('category','元件分类')}</div><select id="draft-category" aria-label="元件分类" className="studio-editor-input" value={draft.category??''} onChange={e=>edit({...draft,category:nullable(e.target.value)})}><option value="">选择分类</option>{catalog.categories.map(c=><option key={c.key} value={c.key}>{(c as typeof c & {labelZh?:string}).labelZh??c.key}</option>)}</select></div>
   {renderField(fields[0])}<div className="studio-field-card"><label htmlFor="draft-description" className="block text-xs font-medium text-muted">规格描述</label><input id="draft-description" aria-label="规格描述" className="studio-editor-input" value={draft.description??''} placeholder="包装或规格附加说明" onChange={e=>edit({...draft,description:nullable(e.target.value)})}/></div></div>
   {category&&<section className="studio-surface space-y-3"><div className="flex items-center justify-between gap-2"><h3>{compact?'关键技术参数':'技术参数'}</h3><span className="text-xs text-muted">{(compact?essential:category.parameters).filter(k=>!!draft.parameters[k]).length} / {(compact?essential:category.parameters).length} 已填</span></div><div className="studio-parameter-grid">{(compact?essential:category.parameters).map(renderParam)}</div>{compact&&others.length>0&&(photoReview?<div className="studio-parameter-grid pt-2 border-t border-line">{others.map(renderParam)}</div>:<details className="space-y-2"><summary className="studio-summary cursor-pointer min-h-10 text-sm">其他技术参数（{others.filter(k=>!!draft.parameters[k]).length}/{others.length}）</summary><div className="studio-parameter-grid pt-2">{others.map(renderParam)}</div></details>)}</section>}
   {compact&&!photoReview?<details className="studio-surface space-y-3" open={identityRequired||undefined}><summary className="studio-summary cursor-pointer min-h-10 text-sm font-medium">型号、供应商及资料来源</summary><div className="pt-2 space-y-2.5">{sources}</div></details>:sources}
   {extra.length>0&&<div className="space-y-2"><p className="text-warn text-sm">未映射字段</p>{extra.map(k=><div key={k} className="flex items-center justify-between gap-2"><span className="text-sm">{k}：{draft.parameters[k]??'未知'}</span><Button variant="ghost" size="sm" onClick={()=>{const parameters={...draft.parameters};delete parameters[k];edit({...draft,parameters})}}>移除</Button></div>)}</div>}
   {photoReview&&!draft.category&&<p role="status" className="text-xs text-warn">标签分类尚未映射，请手动选择。</p>}
   {photoReview&&(draft.mpn||draft.sku)&&!hasStrongPhotoIdentity(draft)&&<p role="status" className="text-xs text-warn">只识别到部分型号，缺少制造商或供应商，将按独立元件核对。</p>}
   {__GATEWAY_BUILD__&&photoReview&&<GatewayPhotoResearch key={JSON.stringify([draft.name,draft.manufacturer,draft.mpn,draft.supplier,draft.sku,draft.category,draft.parameters])} draft={draft} catalog={catalog} provider={managedResearch} client={gatewayClient} lcscConfigured={lcscConfigured} onChange={d=>edit(d,true)} onLcscApplied={onLcscApplied} enabled={conflictsResolved&&identityConfirmed&&hasStrongPhotoIdentity(draft)&&!!category}/>}
   {!__GATEWAY_BUILD__&&!__PAGES_DEMO__&&photoReview&&gateway&&<PhotoResearch key={JSON.stringify([draft.manufacturer,draft.mpn,draft.supplier,draft.sku,draft.category])} draft={draft} catalog={catalog} gateway={gateway} enabled={conflictsResolved&&identityConfirmed&&hasStrongPhotoIdentity(draft)&&!!category} onChange={d=>edit(d,true)} onPending={setResearchPending}/>}
   {photoReview&&conflicts.length>0&&<div className="space-y-1">{conflicts.map(c=><p key={c} className="text-xs text-warn">{c}</p>)}</div>}
   {photoReview&&Object.keys(validValues).length<total&&<p role="alert" className="text-xs text-warn">存在格式无效字段，请修正后确认。</p>}
   {photoReview&&<div className="flex flex-wrap items-center justify-between gap-2"><span role="status" className="text-sm">已确认 {done} / {total} 项</span><Button size="sm" variant="secondary" disabled={researchPending||!total||(complete&&approved)} onClick={()=>{setConfirmed(validValues);setConflictReviewed(true);setApproved(Object.keys(validValues).length===total)}}>全部确认</Button></div>}
   <label className="flex gap-2 items-center min-h-11 text-sm"><input type="checkbox" checked={approved} onChange={e=>{const checked=e.target.checked;setApproved(checked);setConflictReviewed(checked)}}/>{conflicts.length>0?'已核对冲突、草稿和来源，不代表确认库存身份':'已核对草稿和来源，不代表确认库存身份'}</label>
   {error&&<p role="alert" className="text-warn">{error}</p>}<div className={compact?'studio-sticky-actions':undefined}><Button className={compact?'w-full':undefined} variant={compact?'primary':'secondary'} disabled={!approved||!complete||researchPending||!draft.name?.trim()||!category||extra.length>0} onClick={save}>{actionLabel}</Button></div>
  </>}
 </Panel>;
}
