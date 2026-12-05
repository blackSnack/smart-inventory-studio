import {cabinetAffectedLeaves,cabinetDraftBindings,cabinetNumbering,preservedCabinetBindings,type CabinetIntent} from '../../src/native-cabinet-edit';
import {NativeCabinetRelocation} from './native-cabinet-relocation';
import {nativeLayoutMigration,nativeLocationTree,cabinetEligibleLeaves,type LayoutMove} from '../../src/native-layout-migration';
import {isRetiredLocationName} from '../../src/native-retired-location';
import type {Drawer} from '../../src/storage-layout';
import {receiptDecimal} from '../../src/receipt-stock-baseline';
import {NativeDrawerEditor} from './native-drawer-editor';
import {CountChoice,AxisChoice,RatioPreview,type Axis} from './drawer-controls';
import {planPhotoInheritance,type PhotoInheritanceField,type InheritanceReview} from '../../src/photo-create-inheritance';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {NativeBatchImport} from './native-batch-import';
import {Button,Panel,Modal,SearchField,useMediaQuery} from './ui';
import {CabinetMatrix} from './cabinet-matrix';
import {WarehouseSlotPicker,type PartNameInfo,type SlotPickTarget,type SlotSnapshot,type SlotStockEntry} from './warehouse-slot-picker';
import {inferLiveCabinets} from './infer-live-cabinets';
import {Refresh} from './icons';
import {BrowserNativeWorkflow,browserPreparationHash,type NativeQueueItem,type NativeWorkInput,type BrowserPreparation,type BrowserWorkRecord,type BrowserApproval} from '../../src/browser-native-workflow';
import {IndexedDbNativeWorkStore} from '../../src/indexeddb-native-workflow';
import {GatewayNativeRunner,type NativeQueueStore} from './gateway-native';
import type {Catalog} from '../../src/catalog';
import type {ApprovedPlan} from '../../src/operation-journal';
import {newCabinet,expandCabinet,replaceDrawer,validateCabinet,type CabinetLayout} from '../../src/cabinet-layout';
import {readCabinetMetadata} from '../../src/cabinet-metadata';
import type {PhotoDraft} from '../../src/ai-provider';
import type {LocationSummary,PartSummary} from '../../src/inventory-provider';
import {generateUniqueIpn,type GeneratedIpnResult} from '../../src/ipn-generator';
type Row=Record<string,unknown>;
type Kind='receipt'|'part'|'company'|'manufacturer-part'|'supplier-part'|'category'|'move-category'|'template'|'associate'|'location'|'new-cabinet'|'rename'|'transfer'|'batch-transfer'|'merge'|'layout'|'source'|'parameter';
type Entry={kind:Kind;cabinetIntent?:CabinetIntent;rootId?:string;part?:PartSummary;draft?:PhotoDraft;categoryId?:string;quantity?:number;receiveAfter?:boolean;sourceLocationId?:string;stockItemId?:string;targetSlot?:SlotPickTarget;beforeCreate?:()=>Promise<void>;partialIdentity?:boolean};
export type NativeEntry=Entry;
export type {SlotPickTarget};
const labels:Record<Kind,string>={receipt:'已有元件入库',part:'新元件建档',company:'创建制造商 / 供应商身份','manufacturer-part':'关联制造商料号','supplier-part':'关联供应商 SKU',category:'创建分类','move-category':'迁移分类层级',template:'创建参数模板',associate:'关联分类与模板',location:'创建库位','new-cabinet':'新建柜体',rename:'库位重命名',transfer:'库存转移 / 拆分','batch-transfer':'批量移库',merge:'合并库存条目',layout:'柜体布局绑定',source:'新增资料链接',parameter:'补全参数'};
const stateLabel:Record<BrowserWorkRecord['state'],string>={reviewed:'未发送',sent:'结果待核对',verified:'读回已验证',unknown:'结果未知',blocked:'已阻止'};
const records=(rows:unknown[]):Row[]=>rows.map(x=>{if(!x||typeof x!=='object'||Array.isArray(x))throw Error('invalid record');return x as Row});
const id=(r:Row)=>String(r.pk);
const name=(r:Row)=>String(r.name??r.IPN??r.pk);
const leaf=(r:Row,rows:Row[])=>r.structural===false&&!rows.some(x=>String(x.parent)===id(r));
const uid=()=>crypto.randomUUID();
const fMergeStock=(fields:Record<string,string>)=>fields.stockId??'';
function mergeTotal(items:Row[]){try{const q=items.map(x=>receiptDecimal(x.quantity)),scale=Math.max(0,...q.map(x=>x.split('.')[1]?.length??0));const total=q.reduce((n,x)=>{const [a,b='']=x.split('.');return n+BigInt(a+b.padEnd(scale,'0'))},0n).toString().padStart(scale+1,'0');return receiptDecimal(scale?total.slice(0,-scale)+'.'+total.slice(-scale):total)}catch{return '未知'}}

function nativeOperation(kind:string,payload:Row):NativeWorkInput{const id=uid();return {id,kind:'operation',payload:{id,kind,payload}}}
export function enrichmentWork(plan:ApprovedPlan,parts:PartSummary[]):NativeWorkInput[]{
 return plan.operations.map(o=>{
  const p=o.payload,part=parts.find(x=>x.id===p.partId);
  if(!part?.ipn)throw Error('reviewed identity missing');
  if(o.kind==='set-part-source')return {id:o.id,kind:'enrichment',payload:{kind:'source',partId:part.id,ipn:part.ipn,url:p.url,comment:p.comment}};
  if(o.kind==='set-part-parameter')return {id:o.id,kind:'enrichment',payload:{kind:'parameter',partId:part.id,ipn:part.ipn,templateId:p.templateId,templateName:p.templateName,units:p.units,value:p.value,evidence:p.evidence},expectedBefore:p.before};
  throw Error('unsupported reviewed enrichment operation');
 });
}
type SlotStockSnapshot={locationId:string;hasPositiveQuantity:boolean;items:ReadonlyArray<{partId:string;quantity:string}>};
export function NativeAcceptanceWorkspace({runner,catalog,entry,initialQueue,initialLocations,readSlotStock,readCabinetStock,knownOccupancy,knownSlotItems,onSlotItemsUpdate,partNames,onClose,onVerified}:{runner:BrowserNativeWorkflow|GatewayNativeRunner;catalog:Catalog;entry?:Entry;initialQueue?:NativeWorkInput[];initialLocations?:LocationSummary[];readSlotStock?:(locationId:string,signal?:AbortSignal)=>Promise<SlotSnapshot>;readCabinetStock?:(rootId:string,signal?:AbortSignal)=>Promise<ReadonlyArray<{locationId:string;partId:string;quantity:string}>|null>;knownOccupancy?:Record<string,boolean>;knownSlotItems?:Record<string,SlotStockEntry[]>;onSlotItemsUpdate?:(patch:Record<string,SlotStockEntry[]>)=>void;partNames?:Record<string,PartNameInfo>;onClose:()=>void;onVerified:()=>void}){
 const wide=useMediaQuery('(min-width:768px)'),[cabinetIntent,setCabinetIntent]=useState<CabinetIntent>(entry?.cabinetIntent??'bind');
 const production=runner.mode==='production',checkLabels=[production?'已确认目标为正式库存，且本地验收授权仍有效':'已确认这是独立的可丢弃测试实例，不是生产库存','已核对 Token 权限、记录可见范围及独占操作窗口','已核对元件身份、来源证据、库位及实际物理操作',production?'明确授权对正式库存执行本次审核后的写入':'允许对该测试实例执行本次审核后的写入'];
 const [kind,setKind]=useState<Kind>(entry?.kind??'receipt'),[fields,setFields]=useState<Record<string,string>>(()=>({rootId:entry?.rootId??'',parentId:entry?.kind==='location'&&entry?.rootId?entry.rootId:'',locationId:entry?.sourceLocationId??'',partId:entry?.part?.id??'',ipn:entry?.part?.ipn??'',name:entry?.draft?.name??'',description:entry?.draft?.description??'',manufacturerId:'',mpn:entry?.partialIdentity?'':entry?.draft?.mpn??'',manufacturerLink:!entry?.partialIdentity&&(entry?.draft?.manufacturer||entry?.draft?.mpn)?entry?.draft?.datasheetUrl??entry?.draft?.sourceUrls?.[0]??'':'',supplierId:'',sku:entry?.partialIdentity?'':entry?.draft?.sku??'',supplierLink:!entry?.partialIdentity&&(entry?.draft?.supplier||entry?.draft?.sku)?entry?.draft?.datasheetUrl??entry?.draft?.sourceUrls?.[0]??'':'',sourceReviewed:'false',identityConfirmed:'false',companyRole:'manufacturer',currency:'',website:'',categoryId:entry?.categoryId??'',receiveAfter:entry?.receiveAfter?'true':'false',units:'pcs',quantity:String(entry?.quantity??1),rows:'1',cols:'1',layers:'1',prefix:'A',structural:'false'})),[parts,setParts]=useState<Row[]>(entry?.part?[{pk:entry.part.id,name:entry.part.name,IPN:entry.part.ipn}]:[]),[query,setQuery]=useState(''),[categories,setCategories]=useState<Row[]>([]),[templates,setTemplates]=useState<Row[]>([]),[locations,setLocations]=useState<Row[]>(()=>(initialLocations??[]).map(l=>({pk:l.id,name:l.name,parent:l.parentId,structural:l.structural}))),[manufacturers,setManufacturers]=useState<Row[]>([]),[suppliers,setSuppliers]=useState<Row[]>([]),[stocks,setStocks]=useState<Row[]>([]),[allocations,setAllocations]=useState<{locationId:string;quantity:string}[]>([{locationId:(entry?.kind==='receipt'||entry?.receiveAfter)?(entry?.targetSlot?.kind==='existing'?entry.targetSlot.locationId:(entry?.sourceLocationId??'')):'',quantity:String(entry?.quantity??1)}]),[batch,setBatch]=useState<{ipn:string;name:string;description:string}[]>([]),[layout,setLayout]=useState<CabinetLayout|null>(null),[bindings,setBindings]=useState<Record<string,string>>({}),[oldMeta,setOldMeta]=useState<Row|null>(null);
 const [layoutStock,setLayoutStock]=useState<Record<string,unknown[]>|null>(null),[layoutMoves,setLayoutMoves]=useState<LayoutMove[]>([]),[cellId,setCellId]=useState(''),[plane,setPlane]=useState(0);
 const [past,setPast]=useState<{layout:CabinetLayout;bindings:Record<string,string>}[]>([]),[future,setFuture]=useState<{layout:CabinetLayout;bindings:Record<string,string>}[]>([]),[templateCount,setTemplateCount]=useState('3'),[templateAxis,setTemplateAxis]=useState<Axis>('vertical');
 const selectedDrawer=layout?.cells.find(c=>c.id===cellId),visiblePlane=Math.min(plane,(layout?.dimensions.layers??1)-1),templateN=Number(templateCount),templateValid=Number.isSafeInteger(templateN)&&templateN>=1&&templateN<=1000;
 const [batchMoves,setBatchMoves]=useState<Row[]>([]);
 const batchScopePart=entry?.kind==='batch-transfer'?entry.part?.id:undefined;
 const [mergeItems,setMergeItems]=useState<Row[]>([]),[mergeHistory,setMergeHistory]=useState(false);
 const mergeBase=mergeItems[0],mergeCandidate=stocks.find(r=>id(r)===fMergeStock(fields));
 const [quantityReviewed,setQuantityReviewed]=useState(entry?.quantity===undefined),[companyError,setCompanyError]=useState(false),[partialIdentityConfirmed,setPartialIdentityConfirmed]=useState(false);
 const [photoFields,setPhotoFields]=useState<PhotoInheritanceField[]|null>(null),[photoReviews,setPhotoReviews]=useState<InheritanceReview[]>([]);
 const [store,setStore]=useState<NativeQueueStore|null>(null),[history,setHistory]=useState<BrowserWorkRecord[]>([]),[queue,setQueue]=useState<NativeQueueItem[]>(initialQueue??[]),[prepared,setPrepared]=useState<BrowserPreparation|null>(null),[checks,setChecks]=useState<boolean[]>([false,false,false,false]),[prodConfirmed,setProdConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[completed,setCompleted]=useState(0),[confirmClose,setConfirmClose]=useState(false),[ipnStatus,setIpnStatus]=useState(''),[ipnBusy,setIpnBusy]=useState(false);
 const [transferSourceCabId,setTransferSourceCabId]=useState(''),[showTransferSourcePicker,setShowTransferSourcePicker]=useState(!entry?.sourceLocationId),[transferStockLoading,setTransferStockLoading]=useState(false),[transferTarget,setTransferTarget]=useState<SlotPickTarget|null>(null),[transferMixConfirmed,setTransferMixConfirmed]=useState(false),[transferRequiresMix,setTransferRequiresMix]=useState(false);
 const [receiptSlot,setReceiptSlot]=useState<SlotPickTarget|null>(entry?.targetSlot??null),[receiptMixConfirmed,setReceiptMixConfirmed]=useState(false),[receiptRequiresMix,setReceiptRequiresMix]=useState(false),[slotResetKey,setSlotResetKey]=useState(0);
 const mounted=useRef(true),running=useRef(false),autoIpnDone=useRef(false),ipnTouched=useRef(false),autoLayoutLoaded=useRef(false),transferStockGen=useRef(0),transferQtyTouched=useRef(false),transferStockIdRef=useRef(fields.stockId??'');
 transferStockIdRef.current=fields.stockId??'';
 const fallbackLoadSlotStock=useCallback(async(lid:string)=>records(await runner.listChoices('stock',lid)).map(r=>({partId:String(r.part),quantity:String(r.quantity)})),[runner]);
 const partDisplay=useCallback((partId:string)=>{
  const info=partNames?.[partId];
  if(info)return info.ipn?`${info.name} (${info.ipn})`:info.name;
  if(entry?.part?.id===partId)return entry.part.ipn?`${entry.part.name} (${entry.part.ipn})`:entry.part.name;
  const listed=parts.find(r=>id(r)===partId);
  if(listed)return name(listed);
  return `Part ${partId}`;
 },[entry?.part,partNames,parts]);
 const pending=history.filter(x=>x.state==='reviewed'||x.state==='sent'||x.state==='unknown'||x.state==='blocked'&&x.ackBinding!==undefined);
 const f=(k:string)=>fields[k]??'';
 const set=(k:string,v:string)=>{if(k==='ipn'){ipnTouched.current=true;setIpnStatus('')}if(k==='quantity'){if(entry?.quantity!==undefined)setQuantityReviewed(false);transferQtyTouched.current=true}if(k==='locationId'){transferQtyTouched.current=false;setStocks([]);setTransferTarget(t=>t?.kind==='existing'&&t.locationId===v?null:t)}setFields(p=>({...p,[k]:v,...(k==='locationId'?{stockId:'',...(p.targetId===v?{targetId:''}:{})}:{})}));if(k==='categoryId'){setPhotoFields(null);setPhotoReviews([])}if(k==='rootId'){setOldMeta(null);setLayout(null);setBindings({});setLayoutStock(null);setLayoutMoves([]);setCellId('');setPast([]);setFuture([])}setPrepared(null);setChecks([false,false,false,false]);setProdConfirmed(false);setPartialIdentityConfirmed(false);setMessage('')};
 async function refresh(s=store){if(!s)return;const rows=await s.list(runner.scope);if(mounted.current)setHistory(rows)}
 const needsCompanies=(k:Kind)=>(k==='part'&&!entry?.partialIdentity)||k==='company'||k==='manufacturer-part'||k==='supplier-part';
 const needsTaxonomy=(k:Kind)=>['part','category','move-category','template','associate','parameter'].includes(k);
 async function loadCompanies(){
  const [mRes,sRes]=await Promise.allSettled([runner.listChoices('manufacturers'),runner.listChoices('suppliers')]);
  if(!mounted.current)return;
  setManufacturers(mRes.status==='fulfilled'?records(mRes.value):[]);
  setSuppliers(sRes.status==='fulfilled'?records(sRes.value):[]);
  setCompanyError(mRes.status==='rejected'||sRes.status==='rejected');
 }
 async function choices(includeCompanies=needsCompanies(kind),includeTaxonomy=needsTaxonomy(kind)){
  const a=await Promise.all([
   includeTaxonomy?runner.listChoices('categories'):Promise.resolve([]),
   includeTaxonomy?runner.listChoices('templates'):Promise.resolve([]),
   runner.listChoices('locations')
  ]);
  if(!mounted.current)return;
  if(includeTaxonomy){setCategories(records(a[0]));setTemplates(records(a[1]))}
  setLocations(records(a[2]));
  if(includeCompanies)await loadCompanies();
 }
 useEffect(()=>{mounted.current=true;let opened:NativeQueueStore|undefined;void (__GATEWAY_BUILD__?Promise.resolve((runner as GatewayNativeRunner).store()):IndexedDbNativeWorkStore.open()).then(async s=>{opened=s;if(!mounted.current){s.close();return}setStore(s);await refresh(s);const saved=await s.resumeQueue(runner.scope);if(mounted.current&&saved.length)setQueue(saved);await choices(false,needsTaxonomy(kind))}).catch(()=>{if(mounted.current)setError('读取真实分类、模板、库位或操作日志失败。请检查连接和权限。')});return()=>{mounted.current=false;opened?.close()}},[runner]);
 useEffect(()=>{
  if(needsCompanies(kind))void loadCompanies();
  if(needsTaxonomy(kind)&&(!categories.length||!templates.length)){
   void Promise.all([runner.listChoices('categories'),runner.listChoices('templates')]).then(([c,t])=>{
    if(!mounted.current)return;
    setCategories(records(c));setTemplates(records(t));
   }).catch(()=>{});
  }
 },[runner,kind]);
 const ipnSourceNote=(r:GeneratedIpnResult)=>r.source==='mpn'?(r.deduplicated?'已按 MPN 生成并避开重号':'已按 MPN 自动填入（库内唯一）'):r.source==='sku'?(r.deduplicated?'已按 SKU 生成并避开重号':'已按 SKU 自动填入（库内唯一）'):r.source==='spec'?'已按分类与规格自动生成唯一 IPN':'已自动生成唯一内部 IPN';
 async function suggestUniqueIpn(silent=false){
  if(ipnBusy)return;
  const catName=categories.find(r=>id(r)===f('categoryId'))?.name,supName=f('supplierId')?suppliers.find(r=>id(r)===f('supplierId'))?.name:undefined;
  const draftCategory=entry?.draft?.category??(typeof catName==='string'?catName:null);
  setIpnBusy(true);if(!silent)setIpnStatus('');
  try{
   const res=await generateUniqueIpn({category:draftCategory,name:f('name')||entry?.draft?.name,mpn:f('mpn')||entry?.draft?.mpn,supplier:(typeof supName==='string'&&supName)||entry?.draft?.supplier,sku:f('sku')||entry?.draft?.sku,parameters:entry?.draft?.parameters},candidate=>runner.partIpnExists(candidate));
   if(!mounted.current||(silent&&ipnTouched.current))return;
   setFields(p=>silent&&p.ipn?.trim()?p:({...p,ipn:res.ipn}));
   setPrepared(null);setChecks([false,false,false,false]);setProdConfirmed(false);setPartialIdentityConfirmed(false);setMessage('');setIpnStatus(ipnSourceNote(res));
  }catch{if(mounted.current&&!silent)setIpnStatus('自动查重失败，请手动填写 IPN')}
  finally{if(mounted.current)setIpnBusy(false)}
 }
 useEffect(()=>{if(kind==='part'&&entry?.draft&&!autoIpnDone.current&&!ipnTouched.current&&!f('ipn').trim()){autoIpnDone.current=true;void suggestUniqueIpn(true)}},[kind,entry]);
 async function perform(fn:()=>Promise<void>){if(running.current)return;running.current=true;setBusy(true);setError('');setMessage('');try{await fn()}catch{if(mounted.current)setError('操作未完成。请检查连接、接口权限、当前记录与审核基线。若已发送，请先读回恢复，不要重复提交。')}finally{running.current=false;if(mounted.current)setBusy(false)}}
 function changeKind(v:Kind){ipnTouched.current=false;autoIpnDone.current=false;setIpnStatus('');setKind(v);setCabinetIntent('bind');setFields({quantity:'1',units:'pcs',structural:'false',rows:'1',cols:'1',layers:'1',prefix:'A',companyRole:'manufacturer',currency:'',sourceReviewed:'false',identityConfirmed:'false'});setAllocations([{locationId:'',quantity:'1'}]);setBatch([]);setStocks([]);setBatchMoves([]);setMergeItems([]);setMergeHistory(false);setLayout(null);setOldMeta(null);setBindings({});setPast([]);setFuture([]);setLayoutStock(null);setLayoutMoves([]);setCellId('');setPrepared(null);setChecks([false,false,false,false]);setProdConfirmed(false);setTransferTarget(null);setTransferMixConfirmed(false);setTransferRequiresMix(false);setShowTransferSourcePicker(true);setReceiptSlot(null);setReceiptMixConfirmed(false);setReceiptRequiresMix(false)}
 const select=(key:string,label:string,rows:Row[],empty='请选择')=><label className="block min-w-0">{label}<select aria-label={label} disabled={busy||key==='rootId'&&layout!==null} value={f(key)} onChange={e=>set(key,e.target.value)}><option value="">{empty}</option>{rows.map(r=><option key={id(r)} value={id(r)}>{name(r)} ({id(r)})</option>)}</select></label>;
 const input=(key:string,label:string,type='text')=><label className="block min-w-0">{label}<input aria-label={label} type={type} disabled={busy} value={f(key)} onChange={e=>set(key,e.target.value)}/></label>;
 const selectedPart=parts.find(r=>id(r)===f('partId')),selectedTemplate=templates.find(r=>id(r)===f('templateId')),selectedLocation=locations.find(r=>id(r)===f('locationId'));
 const locationById=new Map(locations.map(x=>[id(x),x]));
 const locationLabel=(r:Row)=>{const parts:string[]=[];const seen=new Set<string>();let cur:Row|undefined=r;while(cur&&!seen.has(id(cur))){seen.add(id(cur));parts.unshift(name(cur));cur=cur.parent!=null?locationById.get(String(cur.parent)):undefined}return `${parts.join(' / ')} (${id(r)})`};
 const locationPathById=(locId:string)=>{const r=locationById.get(locId);if(!r)return `库位 ${locId}`;const ps:string[]=[];const seen=new Set<string>();let cur:Row|undefined=r;while(cur&&!seen.has(id(cur))){seen.add(id(cur));ps.unshift(name(cur));cur=cur.parent!=null?locationById.get(String(cur.parent)):undefined}return ps.join(' / ')};
 const storageLeaves=locations.filter(r=>leaf(r,locations)&&!isRetiredLocationName(name(r))),structural=locations.filter(r=>r.structural===true);
 const inferredCabinets=useMemo(()=>inferLiveCabinets(locations.map(r=>({id:id(r),name:name(r),parentId:r.parent==null?null:String(r.parent),structural:Boolean(r.structural)}))),[locations]);
 const loadTransferStocks=useCallback(async(locId:string)=>{
  if(!locId)return;
  const g=++transferStockGen.current;
  setTransferStockLoading(true);
  try{
   const rows=records(await runner.listChoices('stock',locId));
   if(!mounted.current||g!==transferStockGen.current)return;
   setStocks(rows);
   const prevId=transferStockIdRef.current;
   const preferred=entry?.sourceLocationId===locId&&rows.some(r=>id(r)===entry.stockItemId)?entry.stockItemId??'':prevId&&rows.some(r=>id(r)===prevId)?prevId:rows.length===1?id(rows[0]):'';
   const chosenRow=rows.find(r=>id(r)===preferred);
   setFields(p=>({
    ...p,
    stockId:preferred,
    ...(!transferQtyTouched.current&&chosenRow&&preferred!==prevId?{quantity:String(chosenRow.quantity),split:'false'}:{})
   }));
  }finally{if(mounted.current&&g===transferStockGen.current)setTransferStockLoading(false)}
 },[runner,entry?.sourceLocationId,entry?.stockItemId]);
 useEffect(()=>{
  if(kind==='transfer'&&fields.locationId)void loadTransferStocks(fields.locationId).catch(()=>{});
 },[kind,fields.locationId,loadTransferStocks]);
 const transferSrcCab=inferredCabinets.cabinets.find(c=>c.rootId===transferSourceCabId)??inferredCabinets.cabinets[0]??null;
 const transferSrcStandalone=inferredCabinets.cabinets.length>0&&transferSourceCabId==='__standalone__';
 const transferSelectedStock=stocks.find(r=>id(r)===fields.stockId);
 const transferSelectedPartId=transferSelectedStock?String(transferSelectedStock.part):'';
 const focusedTransfer=kind==='transfer'&&inferredCabinets.cabinets.length>0;
 const useVisualReceiptPicker=(kind==='receipt'||kind==='part'&&f('receiveAfter')==='true'&&!batch.length)&&inferredCabinets.cabinets.length>0&&allocations.length===1;
 const newPart=(row:{ipn:string;name:string;description:string}):NativeWorkInput=>({id:uid(),kind:'create-part',payload:{...row,categoryId:f('categoryId'),categoryName:name(categories.find(r=>id(r)===f('categoryId'))!),units:f('units')}});
 const oldCabinet=oldMeta&&f('rootId')?readCabinetMetadata(oldMeta,nativeLocationTree(locations),f('rootId')):null;
 const preserved=layout?preservedCabinetBindings(oldCabinet,layout):{};
 let numberingPreview:ReturnType<typeof cabinetNumbering>|null=null,numberingError=false;
 if(cabinetIntent==='number'&&oldCabinet){let i=0;try{numberingPreview=cabinetNumbering(oldCabinet,nativeLocationTree(locations),f('prefix'),()=>`preview-${++i}`)}catch{numberingError=true}}
 function invalidateLayoutReview(){setLayoutStock(null);setLayoutMoves([])}
 function updateLayout(next:CabinetLayout,nextBindings:Record<string,string>){if(!layout)throw Error('load cabinet');setPast(p=>[...p,{layout,bindings}]);setFuture([]);setLayout(next);setBindings(nextBindings);invalidateLayoutReview()}
 function undoLayout(){if(!layout||!past.length)return;const previous=past[past.length-1];setFuture(v=>[{layout,bindings},...v]);setPast(v=>v.slice(0,-1));setLayout(previous.layout);setBindings(previous.bindings);setCellId('');invalidateLayoutReview()}
 function redoLayout(){if(!layout||!future.length)return;const next=future[0];setPast(v=>[...v,{layout,bindings}]);setFuture(v=>v.slice(1));setLayout(next.layout);setBindings(next.bindings);setCellId('');invalidateLayoutReview()}
 const dimensions=()=>({layers:Number(f('layers')),rows:Number(f('rows')),cols:Number(f('cols'))});
 const template=()=>{if(!templateValid)throw Error('invalid drawer template');return {count:templateN,axis:templateAxis}};
 async function loadLayout(){if(!f('rootId'))throw Error('root required');const raw=await runner.readMetadata(f('rootId')),tree=nativeLocationTree(locations),old=readCabinetMetadata(raw,tree,f('rootId'));
  const rootNode=tree.find(x=>x.id===f('rootId'));
  if(!old&&cabinetIntent!=='bind'){
   if(!rootNode?.structural)throw Error('existing cabinet required');
   setCabinetIntent('bind');
  }
  const next=old?.layout??newCabinet(uid(),f('name')||rootNode?.name||'柜体',{...dimensions(),layers:1},f('prefix')||'A',template());
  setOldMeta(raw);invalidateLayoutReview();setCellId('');setPlane(0);setPast([]);setFuture([]);setLayout(next);setBindings(Object.fromEntries(old?.leafBindings.map(x=>[x.compartmentId,x.locationId])??[]));
  if(old){setFields(v=>({...v,name:old.layout.name,layers:String(old.layout.dimensions.layers),rows:String(old.layout.dimensions.rows),cols:String(old.layout.dimensions.cols),prefix:old.layout.cells[0]?.name.match(/^(.*)-L\d+-R\d+-C\d+(?:-\d+)?$/)?.[1]??v.prefix}))}
  else if(cabinetIntent!=='bind'&&rootNode?.structural){setMessage('该柜体尚未保存布局配置，已生成绑定草稿。')}
 }
 useEffect(()=>{
  if(kind==='layout'&&entry?.rootId&&f('rootId')===entry.rootId&&locations.length>0&&!layout&&!autoLayoutLoaded.current&&!busy){
   autoLayoutLoaded.current=true;
   void perform(loadLayout);
  }
 },[kind,entry?.rootId,fields.rootId,locations.length,layout,busy]);
 function editDrawer(drawer:Drawer){if(!layout||!selectedDrawer)throw Error('choose drawer');const next=replaceDrawer(layout,selectedDrawer.id,drawer),valid=new Set(next.cells.flatMap(c=>c.drawer.compartments.map(x=>x.id)));updateLayout(next,cabinetDraftBindings(oldCabinet,next,Object.fromEntries(Object.entries(bindings).filter(([id])=>valid.has(id)))));if(!wide)setCellId('')}
 async function loadLayoutStock(){
  if(!layout||!oldMeta)throw Error('load layout');invalidateLayoutReview();const tree=nativeLocationTree(locations),old=readCabinetMetadata(oldMeta,tree,f('rootId')),ids=[...new Set([...(old?.leafBindings.map(b=>b.locationId)??[]),...Object.values(bindings).filter(x=>x&&x!=='@new')])],out:Record<string,unknown[]>={};
  if(ids.length>1000)throw Error('stock snapshot limit');for(const id of ids)out[id]=await runner.listChoices('stock',id);setLayoutStock(out);setLayoutMoves([]);
 }
 const createLocationOp=(slot:Extract<SlotPickTarget,{kind:'new'}>):NativeWorkInput=>nativeOperation('create-location',{expectedAbsent:true,physicalConfirmed:true,parentId:slot.parentId,parentName:slot.parentName,name:slot.name,description:'Studio warehouse compartment',structural:false,...(!slot.parentStructural?{allowNonStructuralParent:true}:{})});
 function validateAllocations(){if(entry?.quantity!==undefined&&!quantityReviewed)throw Error('confirm actual quantity');const total=Number(f('quantity')),sum=allocations.reduce((n,a)=>n+Number(a.quantity),0);if(!Number.isSafeInteger(total)||total<=0||sum!==total||new Set(allocations.map(a=>a.locationId)).size!==allocations.length||allocations.some(a=>!storageLeaves.some(r=>id(r)===a.locationId)||!Number.isSafeInteger(Number(a.quantity))||Number(a.quantity)<=0))throw Error('invalid allocation')}
 function build():NativeQueueItem[]{
  switch(kind){
  case 'receipt':{
   if(!selectedPart)throw Error('select part');
   if(useVisualReceiptPicker){
    if(!receiptSlot)throw Error('select target slot');
    if(receiptRequiresMix&&!receiptMixConfirmed)throw Error('confirm mixed part placement');
    if(entry?.quantity!==undefined&&!quantityReviewed)throw Error('confirm actual quantity');
    const total=Number(f('quantity'));if(!Number.isSafeInteger(total)||total<=0)throw Error('invalid allocation');
    if(receiptSlot.kind==='new'){
     const locOp=createLocationOp(receiptSlot);
     return [locOp,{id:uid(),kind:'after-location-receipt',createId:locOp.id,parentId:receiptSlot.parentId,locationName:receiptSlot.name,partId:f('partId'),quantity:total}];
    }
    return [{id:uid(),kind:'receive-existing-part',payload:{partId:f('partId'),locationId:receiptSlot.locationId,quantity:total}}];
   }
   validateAllocations();
   return allocations.map(a=>({id:uid(),kind:'receive-existing-part',payload:{partId:f('partId'),locationId:a.locationId,quantity:Number(a.quantity)}}));
  }
  case 'part':{
   if(entry?.partialIdentity&&!partialIdentityConfirmed)throw Error('confirm partial identity before creating a Partial Part');
   if(!categories.some(r=>id(r)===f('categoryId')&&r.structural===false))throw Error('select category');
   const rows=batch.length?batch:[{ipn:f('ipn'),name:f('name'),description:f('description')}];
   if(rows.some(r=>!r.ipn.trim()||!r.name.trim())||new Set(rows.map(r=>r.ipn.trim())).size!==rows.length)throw Error('invalid batch identity');
   if(batch.length&&(f('manufacturerId')||f('mpn')||f('supplierId')||f('sku')))throw Error('批量建档的关系需逐项审核');
   const created=rows.map(newPart);
   const relations:NativeQueueItem[]=[];
   if(!entry?.partialIdentity&&manufacturers.length>0&&f('manufacturerId')){if(!f('mpn').trim()||!f('manufacturerLink').trim()||f('sourceReviewed')!=='true')throw Error('制造商、MPN 与已核验来源必须完整');relations.push({id:uid(),kind:'after-part-operation',createId:created[0].id,ipn:rows[0].ipn,operation:{kind:'create-manufacturer-part',payload:{expectedAbsent:true,sourceReviewed:true,manufacturerId:f('manufacturerId'),mpn:f('mpn').trim(),link:f('manufacturerLink').trim(),description:f('description')}}})}
   if(!entry?.partialIdentity&&suppliers.length>0&&f('supplierId')){if(!f('sku').trim()||!f('supplierLink').trim()||f('sourceReviewed')!=='true')throw Error('供应商、SKU 与已核验来源必须完整');relations.push({id:uid(),kind:'after-part-operation',createId:created[0].id,ipn:rows[0].ipn,operation:{kind:'create-supplier-part',payload:{expectedAbsent:true,sourceReviewed:true,supplierId:f('supplierId'),sku:f('sku').trim(),link:f('supplierLink').trim(),description:f('description')}}})}
   const inherited=entry?.draft?(()=>{if(batch.length||!photoFields)throw Error('review photo inheritance first');return planPhotoInheritance(created[0].id,rows[0].ipn,f('categoryId'),entry.draft.category??'',photoFields,photoReviews,uid)})():[];
   if(f('receiveAfter')!=='true')return [...created,...relations,...inherited];
   if(batch.length)throw Error('allocate each new Part separately');
   if(useVisualReceiptPicker){
    if(!receiptSlot)throw Error('select target slot');
    if(receiptRequiresMix&&!receiptMixConfirmed)throw Error('confirm mixed part placement');
    if(entry?.quantity!==undefined&&!quantityReviewed)throw Error('confirm actual quantity');
    const total=Number(f('quantity'));if(!Number.isSafeInteger(total)||total<=0)throw Error('invalid allocation');
    if(receiptSlot.kind==='new'){
     const locOp=createLocationOp(receiptSlot);
     return [...created,...relations,...inherited,locOp,{id:uid(),kind:'after-part-and-location-receipt',createPartId:created[0].id,ipn:rows[0].ipn,createLocationId:locOp.id,parentId:receiptSlot.parentId,locationName:receiptSlot.name,quantity:total}];
    }
    return [...created,...relations,...inherited,{id:uid(),kind:'after-part-create' as const,createId:created[0].id,ipn:rows[0].ipn,locationId:receiptSlot.locationId,quantity:total}];
   }
   validateAllocations();
   return [...created,...relations,...inherited,...allocations.map(a=>({id:uid(),kind:'after-part-create' as const,createId:created[0].id,ipn:rows[0].ipn,locationId:a.locationId,quantity:Number(a.quantity)}))];
  }
  case 'company':return [nativeOperation('create-company',{expectedAbsent:true,sourceReviewed:f('sourceReviewed')==='true',identityConfirmed:f('identityConfirmed')==='true',role:f('companyRole'),name:f('name').trim(),currency:f('currency').trim().toUpperCase(),website:f('website').trim(),description:f('description')})];
  case 'manufacturer-part':if(!selectedPart||!f('manufacturerId')||!f('mpn').trim()||!f('manufacturerLink').trim()||f('sourceReviewed')!=='true')throw Error('选择元件、制造商、MPN 并核验来源');return [nativeOperation('create-manufacturer-part',{expectedAbsent:true,sourceReviewed:true,partId:f('partId'),manufacturerId:f('manufacturerId'),mpn:f('mpn').trim(),link:f('manufacturerLink').trim(),description:f('description')})];
  case 'supplier-part':if(!selectedPart||!f('supplierId')||!f('sku').trim()||!f('supplierLink').trim()||f('sourceReviewed')!=='true')throw Error('选择元件、供应商、SKU 并核验来源');return [nativeOperation('create-supplier-part',{expectedAbsent:true,sourceReviewed:true,partId:f('partId'),supplierId:f('supplierId'),sku:f('sku').trim(),link:f('supplierLink').trim(),description:f('description')})];
  case 'move-category':{const source=categories.find(r=>id(r)===f('categoryId')),target=categories.find(r=>id(r)===f('parentId'));if(!source||!target||source.structural===true||target.structural!==true)throw Error('select a non-structural category and a structural destination');return [nativeOperation('move-category',{expectedAbsent:true,sourceReviewed:f('sourceReviewed')==='true',identityConfirmed:f('sourceReviewed')==='true',categoryId:f('categoryId'),expectedName:name(source),expectedParentId:source.parent??null,newParentId:f('parentId'),newParentName:name(target)})]}
   case 'category':return [nativeOperation('create-category',{expectedAbsent:true,name:f('name'),description:f('description'),parentId:f('parentId')||null,structural:f('structural')==='true'})];
  case 'template':return [nativeOperation('create-parameter-template',{expectedAbsent:true,name:f('name'),description:f('description'),units:f('units'),modelType:'part.part',fieldType:'string'})];
  case 'associate':{const field=catalog.fieldDefinitions[f('fieldKey')];if(!field||!selectedTemplate||!['string','number'].includes(field.type))throw Error('review scalar field');return [nativeOperation('associate-category-template',{categoryId:f('categoryId'),templateId:f('templateId'),categoryKey:f('categoryKey'),fieldKey:f('fieldKey'),reviews:[{templateId:f('templateId'),name:name(selectedTemplate),unit:String(selectedTemplate.units??'').trim()||null,type:field.type,confirmed:true}]})]}
  case 'new-cabinet':{const cabinetName=f('name').trim(),prefix=f('prefix').trim();if(!cabinetName||cabinetName.length>128||!prefix||prefix.length>80)throw Error('invalid cabinet naming');if(Number(f('rows'))*Number(f('cols'))*templateN>999)throw Error('cabinet creation exceeds reviewed queue capacity');const draft=newCabinet(uid(),cabinetName,{...dimensions(),layers:1},prefix,template());if(draft.cells.reduce((n,c)=>n+c.drawer.compartments.length,0)>999)throw Error('cabinet creation exceeds reviewed queue capacity');return [nativeOperation('create-location',{expectedAbsent:true,physicalConfirmed:true,parentId:f('parentId')||null,parentName:f('parentId')?name(locations.find(r=>id(r)===f('parentId'))!):null,name:cabinetName,description:f('description'),structural:true,cabinetDraft:draft,cabinetPrefix:prefix})]}
  case 'location':{const parentLoc=f('parentId')?locations.find(r=>id(r)===f('parentId')):undefined;return [nativeOperation('create-location',{expectedAbsent:true,physicalConfirmed:true,parentId:f('parentId')||null,parentName:parentLoc?name(parentLoc):null,name:f('name'),description:f('description'),structural:f('structural')==='true',...(parentLoc&&parentLoc.structural!==true?{allowNonStructuralParent:true}:{})})]}
  case 'rename':if(!selectedLocation||!leaf(selectedLocation,locations)||selectedLocation.parent===null)throw Error('choose storage leaf');return [nativeOperation('rename-location',{locationId:id(selectedLocation),expectedParentId:String(selectedLocation.parent),expectedName:name(selectedLocation),name:f('name')})];
  case 'merge':{if(!runner.stockMergeAllowed||mergeItems.length<2||!mergeHistory||!mergeBase)throw Error('explicit stock merge authorization and history confirmation required');return [nativeOperation('merge-stock',{physicalConfirmed:true,historyLossConfirmed:true,partId:String(mergeBase.part),targetId:String(mergeBase.location),items:mergeItems.map(r=>({stockItemId:id(r),locationId:String(r.location),quantity:receiptDecimal(r.quantity)}))})]}
  case 'batch-transfer':{if(!f('targetId')||batchMoves.length<2||batchMoves.length>100||new Set(batchMoves.map(id)).size!==batchMoves.length||batchMoves.some(r=>(batchScopePart!==undefined&&String(r.part)!==batchScopePart)||String(r.location)===f('targetId')||receiptDecimal(r.quantity)==='0'))throw Error('invalid batch transfer');return batchMoves.map(r=>nativeOperation('transfer-stock',{physicalConfirmed:true,sourceId:String(r.location),targetId:f('targetId'),stockItemId:id(r),partId:String(r.part),quantity:receiptDecimal(r.quantity),splitConfirmed:false,reviewedStock:structuredClone(r)}))}
  case 'transfer':{
   const stock=stocks.find(r=>id(r)===f('stockId'));if(!stock)throw Error('choose stock record');
   const qtyNum=Number(f('quantity')),stockQtyNum=Number(stock.quantity);
   const autoPartial=Number.isFinite(stockQtyNum)&&stockQtyNum>0&&Number.isFinite(qtyNum)&&qtyNum>0&&qtyNum<stockQtyNum;
   if(focusedTransfer){
    if(!transferTarget)throw Error('choose target slot');
    if(transferRequiresMix&&!transferMixConfirmed)throw Error('confirm mixed part placement');
    if(transferTarget.kind==='new'){
     const locOp=createLocationOp(transferTarget);
     return [locOp,{id:uid(),kind:'after-location-transfer',createId:locOp.id,parentId:transferTarget.parentId,locationName:transferTarget.name,sourceId:f('locationId'),stockItemId:id(stock),partId:String(stock.part),quantity:f('quantity'),splitConfirmed:autoPartial}];
    }
    return [nativeOperation('transfer-stock',{physicalConfirmed:true,sourceId:f('locationId'),targetId:transferTarget.locationId,stockItemId:id(stock),partId:String(stock.part),quantity:f('quantity'),splitConfirmed:autoPartial})];
   }
   return [nativeOperation('transfer-stock',{physicalConfirmed:true,sourceId:f('locationId'),targetId:f('targetId'),stockItemId:id(stock),partId:String(stock.part),quantity:f('quantity'),splitConfirmed:f('split')==='true'})];
  }
  case 'source':if(!selectedPart?.IPN)throw Error('select part');return [{id:uid(),kind:'enrichment',payload:{kind:'source',partId:id(selectedPart),ipn:String(selectedPart.IPN),url:f('url'),comment:f('description')}}];
  case 'parameter':if(!selectedPart?.IPN||!selectedTemplate)throw Error('select part/template');return [{id:uid(),kind:'enrichment',payload:{kind:'parameter',partId:id(selectedPart),ipn:String(selectedPart.IPN),templateId:id(selectedTemplate),templateName:name(selectedTemplate),units:String(selectedTemplate.units??''),value:f('value'),evidence:[{url:f('url'),locator:f('locator')}]}}];
  case 'layout':{
   if(!layout||!oldMeta||!layoutStock)throw Error('read current layout and stock first');
   const tree=nativeLocationTree(locations),numbering=cabinetIntent==='number'&&oldCabinet?cabinetNumbering(oldCabinet,tree,f('prefix'),uid):null;
   const plan=nativeLayoutMigration({rootId:f('rootId'),expectedMetadata:oldMeta,layout:{...(numbering?.layout??layout),name:cabinetIntent==='settings'?f('name').trim():layout.name},tree,bindings,stocks:layoutStock,moves:layoutMoves},uid);
   const result=[...(numbering?.operations??[]),...plan.map(item=>item.kind==='cabinet-finalize'&&numbering?{...item,numbering:numbering.proofs}:item)];if(result.length>1000)throw Error('cabinet queue capacity');return result;

  }}
 }
 async function prepareNext(items:NativeQueueItem[]){if(!items.length||!store)throw Error('no work');await refresh();const outstanding=(await store.list(runner.scope)).some(x=>x.state==='reviewed'||x.state==='sent'||x.state==='unknown'||x.state==='blocked'&&x.ackBinding!==undefined);if(outstanding)throw Error('unresolved write');const saved=await store.resumeQueue(runner.scope);if(saved.length&&saved[0].id!==items[0].id){setQueue(saved);throw Error('queue changed')}if(!saved.length){if(items[0].kind==='create-part'&&entry?.beforeCreate)await entry.beforeCreate();await store.saveQueue(runner.scope,items)}const current=saved.length?saved:items;setQueue(current);if(await store.get(runner.scope,current[0].id))throw Error('operation already recorded; stop or recover');const p=__GATEWAY_BUILD__?await (runner as GatewayNativeRunner).prepareQueueItem(current[0]):await (runner as BrowserNativeWorkflow).prepare(await (runner as BrowserNativeWorkflow).resolveQueueItem(current[0],store));setPrepared(p);setChecks([false,false,false,false]);setProdConfirmed(false)}
 function isCabinetRoot(r:BrowserWorkRecord){const input=r.preparation.input;return r.state==='verified'&&input.kind==='operation'&&input.payload.kind==='create-location'&&input.payload.payload.structural===true&&!!input.payload.payload.cabinetDraft}
 async function continueCabinet(r:BrowserWorkRecord){if(!isCabinetRoot(r)||r.preparation.scope!==runner.scope||!r.ackBinding||r.preparation.input.kind!=='operation')throw Error('verified cabinet root required');
  const p=r.preparation.input.payload.payload,root=String((r.ack as Row)?.id??''),draft=structuredClone(p.cabinetDraft) as CabinetLayout;validateCabinet(draft);
  if(!/^[1-9][0-9]{0,15}$/.test(root)||draft.name!==p.name||draft.cells.some(c=>c.locationId!==null)||draft.cells.reduce((n,c)=>n+c.drawer.compartments.length,0)>999)throw Error('invalid verified cabinet draft');
  const rows=records(await runner.listChoices('locations')),tree=nativeLocationTree(rows),actual=tree.find(x=>x.id===root);
  if(!actual?.structural||actual.name!==p.name||actual.parentId!==p.parentId)throw Error('cabinet root changed');
  const raw=await runner.readMetadata(root),old=readCabinetMetadata(raw,tree,root);
  setLocations(rows);setKind('layout');setCabinetIntent('bind');setFields(v=>({...v,rootId:root,name:old?.layout.name??draft.name,rows:String((old?.layout??draft).dimensions.rows),cols:String((old?.layout??draft).dimensions.cols),layers:String((old?.layout??draft).dimensions.layers),prefix:String(p.cabinetPrefix??'A')}));setCellId('');setPlane(0);setPast([]);setFuture([]);setOldMeta(raw);invalidateLayoutReview();
  if(old){setLayout(old.layout);setBindings(Object.fromEntries(old.leafBindings.map(b=>[b.compartmentId,b.locationId])));setMessage('已读取柜体现有布局。');return}
  setLayout(draft);const hasChildren=tree.some(x=>x.parentId===root);setBindings(hasChildren?{}:Object.fromEntries(draft.cells.flatMap(c=>c.drawer.compartments.map(x=>[x.id,'@new']))));setMessage('柜体根库位已验证。请审核格子与实际库位绑定，再保存柜体。');
 }
 async function reloadSavedCabinet(rootId:string){const rows=records(await runner.listChoices('locations')),raw=await runner.readMetadata(rootId),saved=readCabinetMetadata(raw,nativeLocationTree(rows),rootId);if(!saved)throw Error('saved cabinet missing');setLocations(rows);setOldMeta(raw);setLayout(saved.layout);setBindings(Object.fromEntries(saved.leafBindings.map(b=>[b.compartmentId,b.locationId])));setPast([]);setFuture([]);setCellId('');invalidateLayoutReview()}
 const reviewReady=production?prodConfirmed:checks.every(Boolean);
 async function execute(){
  if(!store||!prepared||!reviewReady)return;
  const mkApproval=async(prep:BrowserPreparation):Promise<BrowserApproval>=>({preparationSha256:await browserPreparationHash(prep),...(production?{productionConfirmed:true,productionEvidenceSha256:runner.productionEvidenceSha256}:{disposableConfirmed:true}),visibilityConfirmed:true,exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,sourceAndMappingConfirmed:true,writeAuthorized:true});
  const runOne=async(prep:BrowserPreparation)=>{
   if(prep.input.kind==='create-part'&&entry?.beforeCreate)await entry.beforeCreate();
   const a=await mkApproval(prep);
   return __GATEWAY_BUILD__?await (runner as GatewayNativeRunner).execute(prep,a):await (runner as BrowserNativeWorkflow).execute(prep,a,store as IndexedDbNativeWorkStore);
  };
  let p=prepared;
  while(true){
   const r=await runOne(p);
   await refresh();
   if(r.status!=='verified'){
    setPrepared(null);setChecks([false,false,false,false]);setProdConfirmed(false);
    setError(r.status==='unknown'?'写入结果未知，请先恢复读取。':'操作被阻止，未通过读回校验。');
    return;
   }
   setCompleted(n=>n+1);
   const remaining=await store.resumeQueue(runner.scope);
   setQueue(remaining);
   const nextItem=remaining[0];
   const canAutoChain=production&&nextItem&&(
    nextItem.kind==='after-location-transfer'||
    nextItem.kind==='after-location-receipt'||
    nextItem.kind==='after-part-and-location-receipt'||
    nextItem.kind==='after-part-create'||
    nextItem.kind==='after-part-operation'||
    nextItem.kind==='after-part-enrichment'||
    (nextItem.kind==='operation'&&nextItem.payload.kind==='create-location'&&remaining.some(x=>x.kind==='after-part-and-location-receipt'))
   );
   if(canAutoChain){
    setMessage('上一步已读回验证，正在自动执行下一步…');
    p=__GATEWAY_BUILD__?await (runner as GatewayNativeRunner).prepareQueueItem(nextItem):await (runner as BrowserNativeWorkflow).prepare(await (runner as BrowserNativeWorkflow).resolveQueueItem(nextItem,store));
    continue;
   }
   setPrepared(null);setChecks([false,false,false,false]);setProdConfirmed(false);
   if(!remaining.length&&p.input.kind==='create-part')setBatch([]);
   if(!remaining.length&&p.input.kind==='operation'&&p.input.payload.kind==='transfer-stock'&&kind==='batch-transfer'){setBatchMoves([]);setStocks([])}
   if(!remaining.length&&p.input.kind==='operation'&&p.input.payload.kind==='merge-stock'){setMergeItems([]);setMergeHistory(false);setStocks([])}
   if(p.input.kind==='operation'&&p.input.payload.kind==='transfer-stock'){
    setTransferTarget(null);setTransferMixConfirmed(false);setTransferRequiresMix(false);setSlotResetKey(k=>k+1);
    if(fields.locationId)void loadTransferStocks(fields.locationId).catch(()=>{});
   }else if(p.input.kind==='receive-existing-part'){
    setReceiptSlot(null);setReceiptMixConfirmed(false);setReceiptRequiresMix(false);setSlotResetKey(k=>k+1);
   }
   setMessage(production&&remaining.length===0?'操作已完成并读回验证。':'本项已读回验证。');
   await choices();onVerified();
   if(!remaining.length&&p.input.kind==='operation'&&p.input.payload.kind==='update-location-metadata'&&kind==='layout')await reloadSavedCabinet(String(p.input.payload.payload.locationId));
   if(!remaining.length&&p.input.kind==='operation'&&p.input.payload.kind==='create-location'&&p.input.payload.payload.cabinetDraft){const record=await store.get(runner.scope,p.id);if(!record)throw Error('cabinet root evidence missing');await continueCabinet(record)}
   return;
  }
 }
 const partPicker=<><SearchField label="查找真实元件" placeholder="名称 / IPN / 型号" value={query} onChange={setQuery} submitDisabled={busy||!query.trim()} onSubmit={()=>void perform(async()=>setParts(records(await runner.searchParts(query))))}/>{select('partId','元件',parts)}</>;
 const describeQueueStep=(item:NativeQueueItem):{title:string;detail?:string;tone?:'warn'|'ok'}=>{
  if(item.kind==='operation'){
   const p=item.payload.payload as Record<string,unknown>;
   if(item.payload.kind==='create-location')return {title:`新建库位：${p.parentId?locationPathById(String(p.parentId))+' / ':''}${String(p.name??'')}`,detail:'将先在 InvenTree 创建该储物格并读回核验',tone:'ok'};
   if(item.payload.kind==='transfer-stock')return {title:`${p.splitConfirmed?'部分拆分并移库':'移入目标库位'}：${partDisplay(String(p.partId))} × ${String(p.quantity)} 件`,detail:`${locationPathById(String(p.sourceId))} → ${locationPathById(String(p.targetId))}`,tone:p.splitConfirmed?'warn':'ok'};
   if(item.payload.kind==='merge-stock')return {title:`合并库存：${partDisplay(String(p.partId))}`,detail:`保留第一条，共 ${Array.isArray(p.items)?p.items.length:0} 条 → ${locationPathById(String(p.targetId))}`,tone:'warn'};
   return {title:labels[kind]??item.payload.kind};
  }
  if(item.kind==='after-location-transfer')return {title:`${item.splitConfirmed?'部分拆分并移入新建库位':'移入新建库位'}：${partDisplay(item.partId)} × ${item.quantity} 件`,detail:`${locationPathById(item.sourceId)} → ${item.parentId?locationPathById(item.parentId)+' / ':''}${item.locationName}`,tone:item.splitConfirmed?'warn':'ok'};
  if(item.kind==='receive-existing-part')return {title:`入库：${partDisplay(item.payload.partId)} × ${item.payload.quantity} 件`,detail:`目标库位：${locationPathById(item.payload.locationId)}`,tone:'ok'};
  if(item.kind==='after-location-receipt')return {title:`入库至新建库位：${partDisplay(item.partId)} × ${item.quantity} 件`,detail:`目标库位：${item.parentId?locationPathById(item.parentId)+' / ':''}${item.locationName}`,tone:'ok'};
  if(item.kind==='create-part'){
   const p=item.payload as Record<string,unknown>;
   return {title:`新建元件档案：${String(p.name??'')} (${String(p.ipn??'')})`,tone:'ok'};
  }
  if(item.kind==='after-part-create')return {title:`入库新元件：${item.ipn} × ${item.quantity} 件`,detail:`目标库位：${locationPathById(item.locationId)}`,tone:'ok'};
  if(item.kind==='after-part-and-location-receipt')return {title:`入库新元件至新建库位：${item.ipn} × ${item.quantity} 件`,detail:`目标库位：${item.parentId?locationPathById(item.parentId)+' / ':''}${item.locationName}`,tone:'ok'};
  if(item.kind==='after-part-operation')return {title:`关联${item.operation.kind==='create-manufacturer-part'?'制造商 MPN':'供应商 SKU'}：${item.ipn}`};
  return {title:item.kind};
 };
 const close=()=>{if(busy)return;if(prepared||queue.length||batch.length||kind==='layout'&&(layout||f('rootId'))||kind==='new-cabinet'&&!!f('name')||kind==='company'&&!!f('name')||kind==='move-category'&&!!f('categoryId')||kind==='manufacturer-part'&&!!f('mpn')||kind==='supplier-part'&&!!f('sku')||kind==='merge'&&mergeItems.length||kind==='batch-transfer'&&batchMoves.length){setConfirmClose(true);return}onClose()};
 const pageHeading=kind==='new-cabinet'?'新建柜体':kind==='layout'&&cabinetIntent!=='bind'?({expand:'扩容柜体',edit:'编辑布局',number:'修改库位编号',settings:'柜体设置'}[cabinetIntent]):production?labels[kind]:'隔离实例业务验收';
 return <main className="mx-auto max-w-[1100px] px-4 md:px-8 py-6 space-y-5 pb-28"><div className="flex items-center justify-between gap-3"><h2 className="text-lg font-semibold">{pageHeading}</h2><Button variant="secondary" disabled={busy} onClick={close}>返回库存</Button></div>
 {!production&&<p className="text-xs text-muted">隔离测试实例：按条审核、写入并读回校验；正式库存保持只读。</p>}
 {error&&<p role="alert" className="text-danger break-words">{error}</p>}{message&&<p role="status" className="text-success">{message}</p>}
 {pending.length>0&&<Panel variant="surface" className="space-y-3"><h3>待恢复操作</h3>{pending.map(r=><div key={r.preparation.id} className="space-y-2"><p className="text-sm break-words">{r.preparation.input.kind} · {stateLabel[r.state]}</p><Button variant="secondary" disabled={busy} onClick={()=>void perform(async()=>{if(!store)return;if(r.state==='reviewed'&&!r.ackBinding){await store.abandonUnsent(r.preparation.scope,r.preparation.id);await refresh();return}const result=__GATEWAY_BUILD__?await (runner as GatewayNativeRunner).recover(r.preparation.id):await (runner as BrowserNativeWorkflow).recover(r.preparation.id,store as IndexedDbNativeWorkStore);await refresh();if(result.status==='verified'){const remaining=await store.resumeQueue(runner.scope);setQueue(remaining);setMessage('读回已验证');await choices();onVerified();const record=await store.get(runner.scope,r.preparation.id);if(!remaining.length&&record&&isCabinetRoot(record))await continueCabinet(record)}else setError('仍未获得可靠的执行证据，请核对服务端审计。')})}>{r.state==='reviewed'&&!r.ackBinding?'停止未发送操作':'仅重新读回'}</Button></div>)}</Panel>}
 {completed>0&&<p role="status">本次会话已验证 {completed} 项</p>}
 {queue.length>0&&!prepared&&<Panel variant="surface" className="space-y-3"><h3>待审核操作 · {queue.length} 项</h3><div className="studio-action-bar"><Button disabled={busy||pending.length>0||!store} onClick={()=>void perform(()=>prepareNext(queue))}>读取并审核下一项</Button><Button variant="secondary" disabled={busy} onClick={()=>void perform(async()=>{if(!store)return;const saved=await store.getQueue(runner.scope);if(saved.length)await store.stopQueue(runner.scope,queue[0].id);setQueue([]);setPrepared(null);setChecks([false,false,false,false]);setProdConfirmed(false)})}>取消未发送的剩余项</Button></div></Panel>}
 {!queue.length&&!prepared&&<Panel variant="surface" className="space-y-4">{(kind!=='layout'||cabinetIntent==='bind'&&!layoutStock&&!layout)&&kind!=='new-cabinet'&&!(focusedTransfer&&entry?.kind==='transfer')&&<label className="block">操作<select aria-label="操作" disabled={busy} value={kind} onChange={e=>changeKind(e.target.value as Kind)}>{Object.entries(labels).filter(([v])=>runner.stockMergeAllowed||v!=='merge').map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label>}
 {['receipt','source','parameter','manufacturer-part','supplier-part'].includes(kind)&&partPicker}
 {(kind==='receipt'||kind==='part'&&f('receiveAfter')==='true'&&!batch.length)&&<>
  <div className="flex items-end gap-2 min-w-0">
   <div className="flex-1 min-w-0">{input('quantity','总入库数量','number')}</div>
   {entry?.quantity!==undefined&&<Button variant="secondary" disabled={busy||quantityReviewed||!Number.isSafeInteger(Number(f('quantity')))||Number(f('quantity'))<=0} onClick={()=>{setQuantityReviewed(true);setPrepared(null);setChecks([false,false,false,false]);setProdConfirmed(false)}}>{quantityReviewed?'数量已确认':'确认实际数量'}</Button>}
  </div>
  {useVisualReceiptPicker
   ?<div className="space-y-3">
     <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">目标入库库位</h3>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={()=>{setReceiptSlot(null);setReceiptMixConfirmed(false);setReceiptRequiresMix(false);setAllocations([{locationId:receiptSlot?.kind==='existing'?receiptSlot.locationId:'',quantity:f('quantity')},{locationId:'',quantity:''}])}}>多库位分装</Button>
     </div>
     <WarehouseSlotPicker
      inferredCabinets={inferredCabinets}
      locations={locations.map(r=>({id:id(r),name:name(r),parentId:r.parent==null?null:String(r.parent),structural:Boolean(r.structural)}))}
      value={receiptSlot}
      onChange={slot=>{
       setReceiptSlot(slot);
       setAllocations([{locationId:slot?.kind==='existing'?slot.locationId:'',quantity:f('quantity')}]);
       setPrepared(null);setChecks([false,false,false,false]);setProdConfirmed(false);setMessage('');
      }}
      currentPartId={kind==='receipt'?f('partId'):undefined}
      allowCreateNew
      readSlotStock={readSlotStock}
      fallbackLoadStock={fallbackLoadSlotStock}
      readCabinetStock={readCabinetStock}
      knownOccupancy={knownOccupancy}
      knownSlotItems={knownSlotItems}
      onSlotItemsUpdate={onSlotItemsUpdate}
      partNames={partNames}
      mixConfirmed={receiptMixConfirmed}
      onMixConfirmedChange={setReceiptMixConfirmed}
      onRequiresMixChange={setReceiptRequiresMix}
      resetKey={slotResetKey}
     />
    </div>
   :<>
     <h3>分配库位</h3>
     {allocations.map((a,i)=><div className="grid grid-cols-2 gap-3" key={i}><label>库位<select aria-label="库位" disabled={busy} value={a.locationId} onChange={e=>setAllocations(x=>x.map((v,j)=>j===i?{...v,locationId:e.target.value}:v))}><option value="">选择库位</option>{storageLeaves.map(r=><option value={id(r)} key={id(r)}>{locationLabel(r)}</option>)}</select></label><label>数量<input aria-label="数量" type="number" min="1" disabled={busy} value={a.quantity} onChange={e=>setAllocations(x=>x.map((v,j)=>j===i?{...v,quantity:e.target.value}:v))}/></label>{allocations.length>1&&<Button variant="ghost" disabled={busy} onClick={()=>setAllocations(x=>x.filter((_,j)=>j!==i))}>移除分配</Button>}</div>)}
     <Button variant="secondary" disabled={busy||allocations.length>=100} onClick={()=>{setReceiptSlot(null);setAllocations(x=>[...x,{locationId:'',quantity:''}])}}>增加库位</Button>
    </>}
 </>}
 {companyError&&['manufacturer-part','supplier-part'].includes(kind)&&<p role="alert" className="text-danger">读取真实制造商或供应商列表失败。请检查连接和权限。</p>}
 {entry?.kind==='part'&&entry.partialIdentity&&<div role="alert" className="space-y-2 rounded border border-amber-500/40 p-3"><p className="text-sm text-warn">当前标签缺少完整制造商/供应商身份，未执行库存身份匹配。本次只创建独立 Partial Part，不复用已有库存，也不创建制造商或供应商关联；可能产生重复料号。</p><label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={partialIdentityConfirmed} onChange={e=>setPartialIdentityConfirmed(e.target.checked)}/>我已确认缺少完整身份匹配，接受独立 Partial Part 可能造成重复料号</label></div>}
 {kind==='company'&&<>{input('name','公司名称')}<label>身份类型<select aria-label="身份类型" disabled={busy} value={f('companyRole')} onChange={e=>set('companyRole',e.target.value)}><option value="manufacturer">制造商</option><option value="supplier">供应商</option><option value="both">制造商与供应商</option></select></label>{input('currency','币种（ISO 4217，例如 USD）')}{input('website','官方 HTTPS 来源','url')}{input('description','描述')}<label className="flex gap-2 min-h-11 items-center"><input type="checkbox" disabled={busy} checked={f('identityConfirmed')==='true'} onChange={e=>set('identityConfirmed',String(e.target.checked))}/>已核对公司法定身份与名称</label><label className="flex gap-2 min-h-11 items-center"><input type="checkbox" disabled={busy} checked={f('sourceReviewed')==='true'} onChange={e=>set('sourceReviewed',String(e.target.checked))}/>已核对官方 HTTPS 来源</label></>}
  {kind==='manufacturer-part'&&<>{select('manufacturerId','制造商',manufacturers)}{input('mpn','制造商料号（MPN）')}{input('manufacturerLink','制造商料号来源 HTTPS','url')}{input('description','描述')}<label className="flex gap-2 min-h-11 items-center"><input type="checkbox" disabled={busy} checked={f('sourceReviewed')==='true'} onChange={e=>set('sourceReviewed',String(e.target.checked))}/>已核对制造商身份、MPN 与来源</label></>}
  {kind==='supplier-part'&&<>{select('supplierId','供应商',suppliers)}{input('sku','供应商 SKU')}{input('supplierLink','供应商料号来源 HTTPS','url')}{input('description','描述')}<label className="flex gap-2 min-h-11 items-center"><input type="checkbox" disabled={busy} checked={f('sourceReviewed')==='true'} onChange={e=>set('sourceReviewed',String(e.target.checked))}/>已核对供应商身份、SKU 与来源</label></>}
  {kind==='part'&&<>{select('categoryId','分类',categories.filter(r=>r.structural===false))}{input('units','单位')}<div className="space-y-1"><div className="flex items-end gap-2"><div className="flex-1 min-w-0">{input('ipn','新 IPN')}</div><Button size="sm" variant="secondary" disabled={busy||ipnBusy} onClick={()=>void suggestUniqueIpn(false)}>{ipnBusy?'生成中…':'自动生成 IPN'}</Button></div>{ipnStatus&&<p className="text-xs text-muted">{ipnStatus}</p>}</div>{input('name','元件名称')}{input('description','规格描述')}<p className="text-sm text-muted">未知来源按独立 Partial 元件建档；不自动合并或创建制造商/供应商身份。</p>{!entry?.partialIdentity&&manufacturers.length>0&&<>{entry?.draft?.manufacturer&&<p className="text-sm text-muted">AI 识别建议制造商：{entry.draft.manufacturer} · MPN：{entry.draft.mpn??'未知'}</p>}{select('manufacturerId','制造商',manufacturers,'不关联制造商')}{input('mpn','制造商料号（MPN）')}{input('manufacturerLink','制造商料号来源 HTTPS','url')}</>}{!entry?.partialIdentity&&suppliers.length>0&&<>{entry?.draft?.supplier&&<p className="text-sm text-muted">AI 识别建议供应商：{entry.draft.supplier} · SKU：{entry.draft.sku??'未知'}</p>}{select('supplierId','供应商',suppliers,'不关联供应商')}{input('sku','供应商 SKU')}{input('supplierLink','供应商料号来源 HTTPS','url')}</>}{!entry?.partialIdentity&&(manufacturers.length>0&&f('manufacturerId')||suppliers.length>0&&f('supplierId'))&&<label className="flex gap-2 min-h-11 items-center"><input type="checkbox" disabled={busy} checked={f('sourceReviewed')==='true'} onChange={e=>set('sourceReviewed',String(e.target.checked))}/>已核对制造商 / 供应商身份、料号与 HTTPS 来源</label>}{!entry?.partialIdentity&&(manufacturers.length===0||suppliers.length===0)&&(entry?.draft?.manufacturer||entry?.draft?.supplier)&&<p className="text-xs text-muted">当前库内暂无制造商/供应商档案，本次将先建元件档案（可稍后补充厂家/供应商关联）。</p>}{entry?.draft&&<section className="space-y-3"><h3>识别资料继承</h3><div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={busy||!f('categoryId')} onClick={()=>void perform(async()=>{const fields=await runner.photoFields(entry.draft!,f('categoryId'));setPhotoFields(fields);setPhotoReviews([])})}>读取分类参数映射</Button>{photoFields&&photoFields.some(x=>x.kind==='parameter'&&!x.choices.length)&&<Button size="sm" variant="secondary" disabled={busy} onClick={()=>setPhotoReviews(rows=>{const unmapped=new Set(photoFields.filter(x=>x.kind==='parameter'&&!x.choices.length).map(x=>x.key));return [...rows.filter(r=>!unmapped.has(r.key)),...[...unmapped].map(key=>({key,include:false}))]})}>跳过未映射参数</Button>}</div>{photoFields?.map(field=>{const review=photoReviews.find(r=>r.key===field.key),change=(patch:Partial<InheritanceReview>)=>setPhotoReviews(rows=>[...rows.filter(x=>x.key!==field.key),{key:field.key,include:false,...review,...patch}]);return <div key={field.key} className="space-y-2"><p className="break-all text-sm">{catalog.fieldDefinitions[field.key]?.labelZh??field.key}：{field.value}</p>{field.reason&&<p className="text-sm text-warn">{field.reason}；请创建并关联模板后重新读取，或明确跳过。</p>}<label className="block">继承决定<select aria-label={field.key+' 继承决定'} disabled={busy} value={review?review.include?'include':'omit':''} onChange={e=>{if(!e.target.value){setPhotoReviews(x=>x.filter(r=>r.key!==field.key));return}change({include:e.target.value==='include'})}}><option value="">待审核</option><option value="include" disabled={field.kind==='parameter'&&!field.choices.length}>继承</option><option value="omit">本次不继承</option></select></label>{review?.include&&field.kind==='parameter'&&<><label className="block">直接参数模板<select value={review.templateId??''} onChange={e=>change({templateId:e.target.value})}><option value="">请选择并确认</option>{field.choices.map(t=><option key={t.templateId} value={t.templateId}>{t.templateName} ({t.templateId})</option>)}</select></label>{field.evidence.length?<p className="text-sm break-all">{field.evidence.map(e=>e.locator+' · '+e.url).join('；')}</p>:<><label>已核验来源 HTTPS<input type="url" value={review.evidence?.[0]?.url??''} onChange={e=>change({evidence:[{url:e.target.value,locator:review.evidence?.[0]?.locator??''}]})}/></label><label>来源章节 / 表格<input value={review.evidence?.[0]?.locator??''} onChange={e=>change({evidence:[{url:review.evidence?.[0]?.url??'',locator:e.target.value}]})}/></label></>}</>}</div>})}{photoFields?.length===0&&<p className="text-sm">没有待继承的非空参数或资料链接。</p>}</section>}{!batch.length&&<label className="flex gap-2 min-h-11 items-center"><input type="checkbox" disabled={busy} checked={f('receiveAfter')==='true'} onChange={e=>set('receiveAfter',String(e.target.checked))}/>建档验证后继续入库</label>}{__GATEWAY_BUILD__&&!entry?.draft&&!batch.length&&f('receiveAfter')!=='true'&&<NativeBatchImport key={f('categoryId')+'\u0000'+f('units')} disabled={busy||!categories.some(r=>id(r)===f('categoryId')&&r.structural===false)||!f('units').trim()||!!f('ipn')||!!f('name')||!!f('description')} lookup={ipn=>runner.partIpnExists(ipn)} onAccept={rows=>setBatch(rows)}/>}<Button variant="secondary" disabled={busy||!!entry?.draft||f('receiveAfter')==='true'||!f('ipn')||!f('name')} onClick={()=>{setBatch(b=>[...b,{ipn:f('ipn'),name:f('name'),description:f('description')}]);setFields(v=>({...v,ipn:'',name:'',description:''}))}}>加入批量建档</Button>{batch.map((b,i)=><div className="flex items-center gap-3" key={i}><span className="min-w-0 flex-1 break-words">{b.ipn} · {b.name}</span><Button variant="ghost" disabled={busy} onClick={()=>setBatch(x=>x.filter((_,j)=>j!==i))}>移除</Button></div>)}</>}
 {kind==='move-category'&&<>{select('categoryId','待迁移分类',categories.filter(r=>r.structural!==true))}{select('parentId','新的结构上级',categories.filter(r=>r.structural===true&&id(r)!==f('categoryId')),'选择结构分类')}<label className="flex gap-2 min-h-11 items-center"><input type="checkbox" disabled={busy} checked={f('sourceReviewed')==='true'} onChange={e=>set('sourceReviewed',String(e.target.checked))}/>已核对原分类、目标层级及现有库存引用</label></>}
  {kind==='category'&&<>{select('parentId','上级分类',categories,'根分类')}{input('name','分类名称')}{input('description','描述')}<label>类型<select disabled={busy} value={f('structural')||'false'} onChange={e=>set('structural',e.target.value)}><option value="false">元件分类</option><option value="true">结构分类</option></select></label></>}
 {kind==='template'&&<>{input('name','模板名称')}{input('units','单位')}{input('description','描述')}</>}
 {kind==='associate'&&<>{select('categoryId','真实分类',categories.filter(r=>!categories.some(x=>String(x.parent)===id(r))))}{select('templateId','真实参数模板',templates.filter(r=>r.model_type==='part.part'&&r.enabled===true&&!r.checkbox&&!r.choices&&r.selectionlist===null))}<label>标准分类<select aria-label="标准分类" disabled={busy} value={f('categoryKey')} onChange={e=>{set('categoryKey',e.target.value);set('fieldKey','')}}><option value="">请选择</option>{catalog.categories.map(c=><option key={c.key} value={c.key}>{c.labelZh??c.key}</option>)}</select></label><label>标准字段<select aria-label="标准字段" disabled={busy} value={f('fieldKey')} onChange={e=>set('fieldKey',e.target.value)}><option value="">请选择</option>{catalog.categories.find(c=>c.key===f('categoryKey'))?.parameters.filter(k=>['number','string'].includes(catalog.fieldDefinitions[k].type)).map(k=><option key={k} value={k}>{catalog.fieldDefinitions[k].labelZh} · {catalog.fieldDefinitions[k].unit??'无单位'}</option>)}</select></label></>}
 {kind==='new-cabinet'&&<section aria-label="新建柜体" className="space-y-3"><h3>柜体与格子</h3>{select('parentId','柜体上级结构库位',structural,'根库位')}{input('name','新柜体名称')}{input('description','描述')}{input('prefix','格子编号前缀')}<div className="grid grid-cols-2 gap-3">{input('rows','层数','number')}{input('cols','列数','number')}</div><fieldset disabled={busy} className="space-y-3"><legend>默认抽屉分隔</legend><CountChoice value={templateCount} onChange={setTemplateCount}/>{templateValid&&templateN>1&&<AxisChoice value={templateAxis} onChange={setTemplateAxis}/>} {templateValid&&<RatioPreview weights={Array(templateN).fill(1)} axis={templateAxis}/>}</fieldset>{templateValid&&<p>计划储物格：{Number(f('rows'))*Number(f('cols'))*templateN}</p>}<p className="text-sm text-muted">先审核并创建真实柜体根库位；读回后继续编辑分隔并逐项审核叶库位创建与布局绑定。不会在审核前写入。</p>{history.filter(isCabinetRoot).length>0&&<details><summary className="min-h-11">继续已创建的柜体</summary>{history.filter(isCabinetRoot).map(r=><Button key={r.preparation.id} variant="secondary" disabled={busy||pending.length>0} onClick={()=>void perform(()=>continueCabinet(r))}>继续 {r.preparation.input.kind==='operation'?String(r.preparation.input.payload.payload.name):'柜体'}</Button>)}</details>}</section>}
 {kind==='location'&&<>{select('parentId','上级结构库位',locations.filter(r=>r.structural===true||inferredCabinets.cabinets.some(c=>c.rootId===id(r))),'根库位')}{input('name','库位名称')}{input('description','描述')}<label>类型<select disabled={busy} value={f('structural')||'false'} onChange={e=>set('structural',e.target.value)}><option value="false">储物库位</option><option value="true">结构库位</option></select></label></>}
 {kind==='rename'&&<>{select('locationId','原库位',storageLeaves.filter(r=>r.parent!==null))}{input('name','新名称')}</>}
 {kind==='merge'&&<section aria-label="库存合并" className="space-y-3"><h3>选择保留的库存条目</h3>{select('locationId','合并候选库位',storageLeaves)}<div className="studio-action-bar"><Button variant="secondary" disabled={busy||!f('locationId')} onClick={()=>void perform(async()=>{const rows=records(await runner.listChoices('stock',f('locationId')));setStocks(rows);set('stockId',!mergeItems.length&&entry?.sourceLocationId===f('locationId')&&rows.some(r=>id(r)===entry.stockItemId)?entry.stockItemId??'':'')})}>读取合并候选库存</Button></div><label className="block">合并候选库存<select aria-label="合并候选库存" value={f('stockId')} disabled={busy} onChange={e=>set('stockId',e.target.value)}><option value="">请选择</option>{stocks.filter(r=>(!mergeBase||String(r.part)===String(mergeBase.part))&&!mergeItems.some(x=>id(x)===id(r))&&Number(r.quantity)>0).map(r=><option key={id(r)} value={id(r)}>{partDisplay(String(r.part))} · {String(r.quantity)} 件 · {String(r.batch??'无批次')} (#{id(r)})</option>)}</select></label><div className="studio-action-bar"><Button variant="secondary" disabled={busy||!mergeCandidate||mergeItems.length>=100||mergeItems.some(r=>id(r)===f('stockId'))||!!mergeBase&&String(mergeCandidate.part)!==String(mergeBase.part)} onClick={()=>{if(!mergeCandidate)return;setMergeItems(v=>[...v,mergeCandidate]);setMergeHistory(false);set('stockId','')}}>{mergeBase?'加入待合并条目':'设为保留条目'}</Button></div>{mergeBase&&<><h3>合并清单</h3>{mergeItems.map((r,i)=><div key={id(r)} className="flex flex-wrap items-center justify-between gap-2"><div><strong>#{id(r)} · {String(r.quantity)} 件</strong><p className="text-sm text-muted">{name(locations.find(l=>id(l)===String(r.location))??{pk:r.location})} · {i===0?'保留 ID':'合并后移除 ID'}</p></div><Button variant="ghost" disabled={busy} onClick={()=>{setMergeItems(v=>i===0?[]:v.filter(x=>id(x)!==id(r)));setMergeHistory(false)}}>{i===0?'重新选择保留项':'移除'}</Button></div>)}<p>合并后库存 #{id(mergeBase)} · {mergeTotal(mergeItems)} 件</p><p className="text-sm text-warn">InvenTree 会删除被合并的库存条目，其独立历史可能不再保留。存在批次冲突、分配、谱系、附件、测试、备注或元数据时拒绝合并。</p><label className="flex gap-2 items-start min-h-11"><input type="checkbox" disabled={busy||mergeItems.length<2} checked={mergeHistory} onChange={e=>setMergeHistory(e.target.checked)}/>已确认实物归并、保留的库存 ID 与被合并条目的历史影响</label></>}</section>}
 {kind==='batch-transfer'&&<section aria-label="批量移库" className="space-y-3"><h3>选择整条移库的库存</h3>{select('locationId','批量来源库位',storageLeaves)}<div className="studio-action-bar"><Button variant="secondary" disabled={busy||!f('locationId')} onClick={()=>void perform(async()=>{const rows=records(await runner.listChoices('stock',f('locationId')));setStocks(rows);if(!batchMoves.length&&entry?.sourceLocationId===f('locationId')){const chosen=rows.find(r=>id(r)===entry.stockItemId);if(chosen&&Number(chosen.quantity)>0)setBatchMoves([chosen])}})}>读取批量候选库存</Button></div>{stocks.filter(r=>batchScopePart===undefined||String(r.part)===batchScopePart).map(r=>{const chosen=batchMoves.some(x=>id(x)===id(r));const unavailable=!chosen&&(batchMoves.length>=100||Number(r.quantity)<=0);return <label key={id(r)} className="flex items-start gap-2 min-h-11"><input type="checkbox" aria-label={'选择库存 #'+id(r)} checked={chosen} disabled={busy||unavailable} onChange={e=>{setBatchMoves(v=>e.target.checked?[...v,r]:v.filter(x=>id(x)!==id(r)));set('targetId','')}}/><span>库存 #{id(r)} · {partDisplay(String(r.part))} · {String(r.quantity)} 件 · {String(r.batch??'无批次')}</span></label>})}{batchMoves.length>0&&<><h3>待移库 · {batchMoves.length} 条</h3>{batchMoves.map(r=><div key={id(r)} className="flex flex-wrap items-center justify-between gap-2"><span>#{id(r)} · {name(locations.find(l=>id(l)===String(r.location))??{pk:r.location})} · {String(r.quantity)} 件</span><Button variant="ghost" disabled={busy} onClick={()=>{setBatchMoves(v=>v.filter(x=>id(x)!==id(r)));set('targetId','')}}>移除 #{id(r)}</Button></div>)}{select('targetId','批量目标库位',storageLeaves.filter(r=>!batchMoves.some(x=>String(x.location)===id(r))))}<p>总数量：{mergeTotal(batchMoves)} 件</p></>}<p className="text-sm text-muted">仅批量移动完整库存条目；不自动合并或拆分。逐项审核、写入和读回，前一项未验证则停止；已完成的条目不会回滚。</p></section>}
 {kind==='transfer'&&(()=>{
  const sourceLoc=storageLeaves.find(r=>id(r)===f('locationId'));
  const targetLoc=storageLeaves.find(r=>id(r)===f('targetId'));
  const selectedStock=transferSelectedStock;
  const stockQtyNum=selectedStock?Number(selectedStock.quantity):0;
  const qtyNum=Number(f('quantity'));
  const isPartial=Number.isFinite(stockQtyNum)&&stockQtyNum>0&&Number.isFinite(qtyNum)&&qtyNum>0&&qtyNum<stockQtyNum;
  const srcCab=transferSrcCab,srcStandalone=transferSrcStandalone;
  if(!focusedTransfer){
   return <div className="space-y-4">
    {select('locationId','来源库位',storageLeaves)}
    <div className="studio-action-bar"><Button type="button" variant="secondary" disabled={busy||!f('locationId')} onClick={()=>void perform(()=>loadTransferStocks(f('locationId')))}>读取库存条目</Button></div>
    <label className="block min-w-0">库存条目<select aria-label="库存条目" disabled={busy} value={f('stockId')} onChange={e=>set('stockId',e.target.value)}><option value="">{transferStockLoading?'正在读取库存条目…':'请选择'}</option>{stocks.map(r=><option key={id(r)} value={id(r)}>{partDisplay(String(r.part))} · {String(r.quantity)} 件 · {String(r.batch??'无批次')} (#{id(r)})</option>)}</select></label>
    {select('targetId','目标库位',storageLeaves.filter(r=>id(r)!==f('locationId')))}
    {input('quantity','转移数量')}
    <label className="flex gap-2.5 min-h-10 items-center text-sm cursor-pointer"><input type="checkbox" disabled={busy} checked={f('split')==='true'} onChange={e=>set('split',String(e.target.checked))}/>确认部分库存拆分（非序列化库存）</label>
   </div>;
  }
  const sourcePartTitle=selectedStock?partDisplay(String(selectedStock.part)):'待读取元件';
  const targetSummaryText=transferTarget?(transferTarget.kind==='new'?`待新建：${transferTarget.displayPath}`:transferTarget.displayPath):(targetLoc?locationLabel(targetLoc):'请在下方点选目标格');
  return <div className="space-y-5">
   <div className="studio-transfer-route" aria-label="移库路径预览">
    <div className="min-w-0">
     <div className="flex items-center gap-2">
      <span className="text-xs text-muted">来源：{sourceLoc?locationPathById(id(sourceLoc)):'待选择来源'}</span>
      <button type="button" className="text-xs text-primary hover:underline" disabled={busy} onClick={()=>setShowTransferSourcePicker(v=>!v)}>{showTransferSourcePicker?'收起切换':'更换来源'}</button>
     </div>
     <strong className="block text-sm truncate mt-0.5">{sourcePartTitle}</strong>
     <span className="block text-xs text-muted truncate">{selectedStock?`库存 #${id(selectedStock)} · 现有 ${String(selectedStock.quantity)} 件${selectedStock.batch?` · 批次 ${String(selectedStock.batch)}`:''}`:(transferStockLoading?'正在读取库存…':'请选择库存条目')}</span>
    </div>
    <div className="justify-self-start sm:justify-self-center">
     <span className="studio-status-pill" data-tone={isPartial?'warn':'ok'}>
      <span className="studio-status-dot"/>
      {f('quantity').trim()?`${f('quantity').trim()} 件 · ${isPartial?'部分拆分':'整条移库'}`:'待填数量'}
     </span>
    </div>
    <div className="min-w-0 sm:text-right">
     <span className="block text-xs text-muted">{transferTarget?.kind==='new'?'待新建目标库位':'目标库位'}</span>
     <strong className="block text-sm truncate">{targetSummaryText}</strong>
     <span className="block text-xs text-muted truncate">{transferTarget?.kind==='new'?'确认后将先创建库位再自动移入':'可点选空闲、同元件、已占(混放)或未建格'}</span>
    </div>
   </div>

   {showTransferSourcePicker&&<section className="studio-inset space-y-2.5" aria-label="切换来源库位">
    <div className="flex flex-wrap items-center justify-between gap-2">
     <span className="text-xs font-medium text-muted">点选有库存的格子作为来源库位</span>
     <div className="flex flex-wrap gap-1.5">
      {inferredCabinets.cabinets.map(c=><Button key={c.rootId} type="button" size="sm" variant={!srcStandalone&&srcCab?.rootId===c.rootId?'primary':'secondary'} onClick={()=>setTransferSourceCabId(c.rootId)}>{c.title}</Button>)}
      {inferredCabinets.standalone.length>0&&<Button type="button" size="sm" variant={srcStandalone?'primary':'secondary'} onClick={()=>setTransferSourceCabId('__standalone__')}>其他库位（{inferredCabinets.standalone.length}）</Button>}
     </div>
    </div>
    {srcStandalone
     ?<div className="flex flex-wrap gap-1.5">{inferredCabinets.standalone.map(l=><Button key={l.id} type="button" size="sm" disabled={knownOccupancy?.[l.id]===false} variant={f('locationId')===l.id?'primary':'secondary'} onClick={()=>{set('locationId',l.id);setShowTransferSourcePicker(false)}}>{l.name}</Button>)}</div>
     :srcCab&&<CabinetMatrix key={'src-'+srcCab.rootId} cabinet={srcCab.cabinet} names={srcCab.names} showZoom={false} confirmSubcompartment liveOccupancy={knownOccupancy} occupied={()=>false} stockLabels={{occupied:'有库存',empty:'空闲'}} selection={lid=>lid===f('locationId')?'assigned':knownOccupancy?.[lid]===false?'blocked':'available'} onSelect={lid=>{set('locationId',lid);setShowTransferSourcePicker(false)}}/>}
   </section>}

   {(stocks.length>1||(transferStockLoading&&stocks.length===0)||(!transferStockLoading&&f('locationId')&&stocks.length===0))&&<section className="space-y-2" aria-label="来源库存条目">
    {stocks.length>1&&<>
     <div className="flex items-center justify-between gap-2">
      <h3 className="text-xs font-semibold text-muted">当前格有 {stocks.length} 条库存，请选择要移动的一条</h3>
      <Button type="button" size="sm" variant="ghost" disabled={busy||!f('locationId')} onClick={()=>void perform(()=>loadTransferStocks(f('locationId')))}><Refresh/>刷新</Button>
     </div>
     <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      {stocks.map(r=>{const active=f('stockId')===id(r);return <button key={id(r)} type="button" disabled={busy} onClick={()=>{transferQtyTouched.current=false;setFields(p=>({...p,stockId:id(r),quantity:String(r.quantity),split:'false'}));setPrepared(null);setChecks([false,false,false,false]);setProdConfirmed(false);setMessage('')}} className={'text-left rounded-lg border px-3 py-2 transition-colors '+(active?'border-primary bg-[#f4f8f5]':'border-line bg-canvas hover:border-control')}>
       <div className="flex items-center justify-between gap-2">
        <strong className="text-sm">{partDisplay(String(r.part))}</strong>
        <span className="studio-status-pill" data-tone={active?'ok':'neutral'}>{String(r.quantity)} 件</span>
       </div>
       <span className="block text-xs text-muted mt-0.5">库存 #{id(r)} · {r.batch?`批次 ${String(r.batch)}`:'无批次'}</span>
      </button>})}
     </div>
    </>}
    {!transferStockLoading&&f('locationId')&&stocks.length===0&&<p className="studio-callout">当前来源库位暂无可移动库存，可点击右上角「更换来源」切换其他格位。</p>}
   </section>}

   <section className="space-y-3" aria-label="目标库位与数量">
    <h3 className="text-sm font-semibold">选择目标格位</h3>
    <WarehouseSlotPicker
     inferredCabinets={inferredCabinets}
     locations={locations.map(r=>({id:id(r),name:name(r),parentId:r.parent==null?null:String(r.parent),structural:Boolean(r.structural)}))}
     value={transferTarget}
     onChange={slot=>{setTransferTarget(slot);setPrepared(null);setChecks([false,false,false,false]);setProdConfirmed(false);setMessage('')}}
     currentPartId={transferSelectedPartId}
     excludeLocationId={f('locationId')}
     allowCreateNew
     readSlotStock={readSlotStock}
     fallbackLoadStock={fallbackLoadSlotStock}
     readCabinetStock={readCabinetStock}
     knownOccupancy={knownOccupancy}
     knownSlotItems={knownSlotItems}
     onSlotItemsUpdate={onSlotItemsUpdate}
     partNames={partNames}
     mixConfirmed={transferMixConfirmed}
     onMixConfirmedChange={setTransferMixConfirmed}
     onRequiresMixChange={setTransferRequiresMix}
     resetKey={slotResetKey}
    />
    <div className="flex flex-wrap items-end gap-2 pt-1">
     <div className="flex-1 min-w-[140px]">{input('quantity','转移数量')}</div>
     {selectedStock&&stockQtyNum>0&&<div className="flex flex-wrap gap-1.5 pb-1">
      <Button type="button" size="sm" variant={!isPartial&&f('quantity')===String(selectedStock.quantity)?'primary':'secondary'} disabled={busy} onClick={()=>{set('quantity',String(selectedStock.quantity));set('split','false')}}>全部 ({String(selectedStock.quantity)})</Button>
      {stockQtyNum>1&&<Button type="button" size="sm" variant={isPartial&&qtyNum===Math.max(1,Math.floor(stockQtyNum/2))?'primary':'secondary'} disabled={busy} onClick={()=>{const half=Math.max(1,Math.floor(stockQtyNum/2));set('quantity',String(half));set('split','true')}}>对半 ({Math.max(1,Math.floor(stockQtyNum/2))})</Button>}
      {stockQtyNum>1&&<Button type="button" size="sm" variant={isPartial&&qtyNum===1?'primary':'secondary'} disabled={busy} onClick={()=>{set('quantity','1');set('split','true')}}>拆 1 件</Button>}
     </div>}
    </div>
    {isPartial&&<p className="text-xs text-warn">将从 {sourceLoc?locationPathById(id(sourceLoc)):'原格'} 拆分出 {qtyNum} 件，原格保留 {Number.isInteger(stockQtyNum-qtyNum)?stockQtyNum-qtyNum:Number((stockQtyNum-qtyNum).toFixed(4))} 件。</p>}
   </section>
  </div>;
 })()}
 {kind==='layout'&&<>{layoutStock&&layout?<><div className="studio-action-bar"><Button variant="ghost" onClick={invalidateLayoutReview}>返回布局</Button></div><p className="font-medium">{layout.name} · {layout.dimensions.rows} 层 × {layout.dimensions.cols} 列</p><NativeCabinetRelocation layout={layout} bindings={bindings} stocks={layoutStock} affected={cabinetAffectedLeaves(oldCabinet,layout)} locations={locations} moves={layoutMoves} onChange={setLayoutMoves} busy={busy}/></>:<>{(cabinetIntent==='bind'||!layout)&&select('rootId','柜体根库位',structural)}{(cabinetIntent==='bind'||cabinetIntent==='settings'&&layout)&&input('name','柜体名称')}{(cabinetIntent==='bind'||(cabinetIntent==='expand'||cabinetIntent==='number')&&layout)&&input('prefix','格子编号前缀')}{(cabinetIntent==='bind'||cabinetIntent==='expand'&&layout)&&<div className="grid grid-cols-2 gap-3">{input('rows','层数','number')}{input('cols','列数','number')}</div>}{layout&&layout.dimensions.layers>1&&<p className="text-sm text-muted">历史分区：{layout.dimensions.layers}（保留）</p>}{(cabinetIntent==='bind'||cabinetIntent==='expand'&&layout)&&<fieldset disabled={busy} className="space-y-3"><legend>默认抽屉</legend><CountChoice value={templateCount} onChange={setTemplateCount}/>{templateValid&&templateN>1&&<AxisChoice value={templateAxis} onChange={setTemplateAxis}/>} {templateValid&&<RatioPreview weights={Array(templateN).fill(1)} axis={templateAxis}/>}</fieldset>}{!layout&&<div className="studio-action-bar"><Button variant="secondary" disabled={busy||!f('rootId')} onClick={()=>void perform(loadLayout)}>{production?'载入布局':'读取现有布局 / 创建绑定草稿'}</Button></div>}{layout&&<>{(cabinetIntent==='bind'||cabinetIntent==='expand')&&<div className="studio-action-bar"><Button variant="secondary" disabled={busy} onClick={()=>void perform(async()=>{const dims=dimensions(),added=dims.layers*dims.rows*dims.cols-layout.cells.length;if(!Number.isSafeInteger(added)||added<=0||added*templateN+layout.cells.reduce((n,c)=>n+c.drawer.compartments.length,0)>999)throw Error('cabinet queue capacity');const next=expandCabinet(layout,dims,f('prefix')||'A',template());updateLayout(next,cabinetDraftBindings(oldCabinet,next,bindings))})}>扩容草稿</Button></div>}{(cabinetIntent==='bind'||cabinetIntent==='edit'||cabinetIntent==='expand')&&<><div className="studio-action-bar"><Button variant="secondary" disabled={busy||!past.length} onClick={undoLayout}>撤销布局</Button><Button variant="secondary" disabled={busy||!future.length} onClick={redoLayout}>重做布局</Button></div><div className="ux-editor">{(wide||!selectedDrawer)&&<section className="min-w-0 space-y-3"><h3>柜体布局</h3>{layout.dimensions.layers>1&&<label>历史分区<select disabled={busy} value={visiblePlane} onChange={e=>{setPlane(Number(e.target.value));setCellId('')}}>{Array.from({length:layout.dimensions.layers},(_,i)=><option key={i} value={i}>分区 {i+1}</option>)}</select></label>}<div className="studio-matrix-scroll" role="region" aria-label="柜体编辑矩阵"><div className="grid gap-1" style={{gridTemplateColumns:'repeat('+layout.dimensions.cols+',minmax(48px,1fr))'}}>{layout.cells.filter(c=>c.layer===visiblePlane).map(c=><button type="button" disabled={busy} key={c.id} aria-label={'编辑抽屉 '+c.name} aria-pressed={cellId===c.id} style={{gridRow:c.row+1,gridColumn:c.col+1}} className={'ux-cabinet-cell '+(cellId===c.id?'ux-selected':'')} onClick={()=>setCellId(c.id)}><span>{c.name}</span><svg viewBox="0 0 48 24" className="ux-cabinet-mini" aria-hidden="true">{c.drawer.compartments.slice(0,100).map(r=><rect key={r.id} x={48*r.x/c.drawer.width} y={24*r.y/c.drawer.height} width={48*r.width/c.drawer.width} height={24*r.height/c.drawer.height} fill="none" stroke="currentColor" strokeWidth=".6"/>)}</svg><small>{c.drawer.compartments.length} 格</small></button>)}</div></div></section>}{selectedDrawer&&<section className="min-w-0">{!wide&&<Button variant="ghost" onClick={()=>setCellId('')}>返回柜体</Button>}<h3>{selectedDrawer.name}</h3><NativeDrawerEditor key={selectedDrawer.id+':'+selectedDrawer.drawer.revision} drawer={selectedDrawer.drawer} busy={busy} onApply={editDrawer}/></section>}</div></>}{cabinetIntent==='number'&&oldCabinet&&<section className="space-y-2"><h3>命名迁移预览</h3>{numberingError?<p role="alert" className="text-warn">编号无效或与现有库位冲突。</p>:<><p>{numberingPreview?.changes.length??0} 项重命名 · 库存与库位 ID 保持不变</p>{numberingPreview?.changes.map(c=><div key={c.locationId} className="grid grid-cols-2 gap-2 text-sm"><span className="break-all">{c.from}</span><strong className="break-all">{c.to}</strong></div>)}</>}</section>}{cabinetIntent==='settings'&&<p className="text-sm">修改柜体显示名称，不重命名实际根库位。</p>}{(wide||!selectedDrawer)&&layout.cells.flatMap(c=>c.drawer.compartments.map((x,i)=><label key={x.id} className="block">{c.name} · {i+1}<select aria-label={c.name+' · '+(i+1)+' 库位'} disabled={busy||Object.hasOwn(preserved,x.id)} value={bindings[x.id]??''} onChange={e=>updateLayout(layout,{...bindings,[x.id]:e.target.value})}><option value="">选择实际叶库位</option><option value="@new">创建新库位</option>{cabinetEligibleLeaves(nativeLocationTree(locations),f('rootId')).filter(r=>r.id===bindings[x.id]||!Object.values(bindings).includes(r.id)).map(r=><option key={r.id} value={r.id}>{r.name} ({r.id})</option>)}</select></label>))}{(wide||!selectedDrawer)&&<div className="studio-action-bar"><Button variant="secondary" disabled={busy||layout.cells.some(c=>c.drawer.compartments.some(x=>!bindings[x.id]))} onClick={()=>void perform(loadLayoutStock)}>读取库存并分配迁移</Button></div>}</>}</>}</>}

 {kind==='source'&&<>{input('url','已核验 HTTPS 资料链接','url')}{input('description','资料名称')}</>}
 {kind==='parameter'&&<>{select('templateId','参数模板',templates.filter(r=>r.model_type==='part.part'&&r.enabled===true&&!r.checkbox&&!r.choices&&r.selectionlist===null))}{input('value','参数值')}{input('url','来源 HTTPS 链接','url')}{input('locator','来源位置（章节/表格）')}</>}
 <div className="studio-action-bar pt-3 border-t border-line"><Button disabled={busy||!store||pending.length>0||kind==='layout'&&(!layoutStock||numberingError||cabinetIntent==='settings'&&!f('name').trim())||kind==='new-cabinet'&&(!f('name').trim()||!templateValid||Number(f('rows'))*Number(f('cols'))*templateN>999)||kind==='merge'&&(!runner.stockMergeAllowed||mergeItems.length<2||!mergeHistory)||kind==='batch-transfer'&&(batchMoves.length<2||!f('targetId'))||(focusedTransfer&&(!transferTarget||(transferRequiresMix&&!transferMixConfirmed)))||(useVisualReceiptPicker&&(!receiptSlot||(receiptRequiresMix&&!receiptMixConfirmed)))} onClick={()=>void perform(()=>prepareNext(build()))}>{production?(transferTarget?.kind==='new'||receiptSlot?.kind==='new'?'确认新建与变更':'核对变更'):'读取基线并生成审核'}</Button></div></Panel>}
 {prepared&&(production
  ?<Panel variant="surface" className="space-y-4">
   <div className="flex items-center justify-between gap-2">
    <h3>确认执行变更</h3>
    <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void perform(async()=>{if(!store)return;const saved=await store.getQueue(runner.scope);if(saved.length)await store.stopQueue(runner.scope,queue[0]?.id??prepared.id);setQueue([]);setPrepared(null);setProdConfirmed(false)})}>返回修改</Button>
   </div>
   <div className="studio-review-diff">
    {(queue.length>0?queue:[prepared.input]).map((item,idx)=>{const step=describeQueueStep(item);return <div key={item.id} className="studio-review-step">
     <div className="flex items-center justify-between gap-2">
      <strong className="text-sm text-ink">{(queue.length>1?`${idx+1}. `:'')+step.title}</strong>
      {step.tone&&<span className="studio-status-pill" data-tone={step.tone}>{step.tone==='warn'?'请注意':'就绪'}</span>}
     </div>
     {step.detail&&<span className="text-xs text-muted">{step.detail}</span>}
    </div>})}
   </div>
   <details>
    <summary className="studio-summary min-h-9 cursor-pointer text-xs text-muted">查看技术详情</summary>
    <div className="space-y-2 pt-2">
     <pre className="whitespace-pre-wrap break-all text-xs max-h-48 overflow-auto">{JSON.stringify(prepared.input.payload,null,2)}</pre>
     <pre className="whitespace-pre-wrap break-all text-xs max-h-64 overflow-auto">{JSON.stringify(prepared.prepared.value,null,2)}</pre>
    </div>
   </details>
   <label className="flex gap-3 min-h-11 items-center text-sm cursor-pointer"><input type="checkbox" checked={prodConfirmed} disabled={busy} onChange={e=>setProdConfirmed(e.target.checked)}/>已核对元件、数量与实物库位</label>
   <Button disabled={busy||!reviewReady||pending.length>0} onClick={()=>void perform(execute)}>{busy?'正在执行并读回…':(transferTarget?.kind==='new'?'确认新建并移库':receiptSlot?.kind==='new'?'确认新建并入库':kind==='transfer'?'确认移库':'确认执行')}</Button>
  </Panel>
  :<Panel variant="surface" className="space-y-4"><h3>本次变更审核</h3><p className="text-sm">目标：隔离测试实例 · 尚未发送</p>{prepared.input.kind==='operation'&&prepared.input.payload.kind==='merge-stock'&&<p role="status">按清单保留第一条库存记录；其余库存 ID 将被移除。执行后核验合计数量与原有记录。</p>}<pre className="whitespace-pre-wrap break-all text-xs max-h-64 overflow-auto">{JSON.stringify(prepared.input.payload,null,2)}</pre><details><summary className="min-h-11">当前记录与原生请求证据</summary><pre className="whitespace-pre-wrap break-all text-xs max-h-80 overflow-auto">{JSON.stringify(prepared.prepared.value,null,2)}</pre></details>{checkLabels.map((t,i)=><label key={t} className="flex gap-3 min-h-11 items-start text-sm"><input type="checkbox" checked={checks[i]} disabled={busy} onChange={e=>setChecks(a=>a.map((v,j)=>i===j?e.target.checked:v))}/>{t}</label>)}<Button disabled={busy||!checks.every(Boolean)||pending.length>0} onClick={()=>void perform(execute)}>{busy?'正在执行并读回…':'确认执行本项'}</Button></Panel>)}
 {history.some(r=>r.state==='verified')&&<details className="studio-surface"><summary className="studio-summary min-h-11 cursor-pointer"><span className="font-medium text-sm">本地已验证操作记录</span><span className="studio-status-pill" data-tone="ok">{history.filter(r=>r.state==='verified').length} 项</span></summary><div className="divide-y divide-line pt-2">{history.filter(r=>r.state==='verified').map(r=>{const opLabel=r.preparation.input.kind==='operation'?String(r.preparation.input.payload.kind):r.preparation.input.kind;return <div key={r.preparation.id} className="flex items-center justify-between gap-2 py-2 text-sm"><span className="break-words text-ink">{opLabel}</span><span className="studio-status-pill" data-tone="ok">{stateLabel[r.state]}</span></div>})}</div></details>}
 <Modal open={confirmClose} onClose={()=>setConfirmClose(false)} title="返回库存？" presentation="alert" footer={<div className="grid grid-cols-2 gap-3"><Button variant="secondary" onClick={()=>setConfirmClose(false)}>继续审核</Button><Button variant="destructive" onClick={onClose}>返回库存</Button></div>}><p>已保存的待办队列和操作日志保留；返回业务操作后继续逐项审核。未保存的表单草稿不会保留。</p></Modal>
 </main>
}
