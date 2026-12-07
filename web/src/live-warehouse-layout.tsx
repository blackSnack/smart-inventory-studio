import type {CabinetIntent} from '../../src/native-cabinet-edit';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Button,Panel,Modal,SearchField} from './ui';
import {Edit,Grid3X3,Maximize,Plus,Refresh,Settings,Sliders,Trash} from './icons';
import {CabinetMatrix} from './cabinet-matrix';
import {inferLiveCabinets} from './infer-live-cabinets';
import {GatewayError} from './gateway-client';
import type {BatchDeleteBlockedItem,BatchDeleteLocationsResult} from './gateway-native';
import type {BatchLocationSpec} from './native-work-helpers';
import type {LocationStockReadback} from '../../src/inventree-location-stock';
import type {CabinetMetadata} from '../../src/cabinet-metadata';
import type {LocationSummary} from '../../src/inventory-provider';
import type {StockPort,MetadataPort} from './gateway-ports';

export function LiveWarehouseLayout({locations,open,openStock,openCatalog,managed=false,canWrite=false,sharedOccupancy,onOccupancyUpdate,sharedSlotItems,onSlotItemsUpdate,onCreateSlot,onCreateSlots,onDeleteSlots,onRenameLocation,onOpenTransfer,onOpenBatchTransfer,canMerge=false,onMerge,onOpenMerge,onTransfer,onBatchTransfer,onCabinetAction,onNewCabinet}:{locations:LocationSummary[];open:(model:string)=>Promise<MetadataPort>;openStock:()=>Promise<StockPort>;openCatalog?:()=>Promise<{getPart(id:string):Promise<{name:string;ipn?:string|null}>}>;managed?:boolean;canWrite?:boolean;sharedOccupancy?:Record<string,boolean>;onOccupancyUpdate?:(patch:Record<string,boolean>)=>void;sharedSlotItems?:Record<string,{partId:string;quantity:string}[]>;onSlotItemsUpdate?:(patch:Record<string,{partId:string;quantity:string}[]>)=>void;onCreateSlot?:(parentId:string)=>void;onCreateSlots?:(slots:BatchLocationSpec[],rootId:string)=>void;onDeleteSlots?:(locationIds:string[])=>Promise<BatchDeleteLocationsResult>;onRenameLocation?:()=>void;onOpenTransfer?:()=>void;onOpenBatchTransfer?:()=>void;onOpenMerge?:()=>void;onTransfer?:(locationId:string,stockId:string)=>void;canMerge?:boolean;onMerge?:(locationId:string,stockId:string)=>void;onBatchTransfer?:(locationId:string,stockId:string)=>void;onCabinetAction?:(intent:CabinetIntent,rootId:string)=>void;onNewCabinet?:()=>void}){
 const [model,setModel]=useState(managed?'stocklocation':''),[root,setRoot]=useState(''),[layout,setLayout]=useState<CabinetMetadata|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[unmanaged,setUnmanaged]=useState(false);
 const [stockStatus,setStockStatus]=useState<Record<string,boolean>>({}),[stockBusy,setStockBusy]=useState(false),[stockError,setStockError]=useState(''),[stockRead,setStockRead]=useState(false);const stockAbort=useRef<AbortController|null>(null);
 const [selectedLocation,setSelectedLocation]=useState<string|null>(null),[locationStock,setLocationStock]=useState<LocationStockReadback|null>(null),[locationBusy,setLocationBusy]=useState(false),[locationError,setLocationError]=useState(false);const detailAbort=useRef<AbortController|null>(null);
 const [partMeta,setPartMeta]=useState<Record<string,{name:string;ipn:string|null}>>({});const partMetaRef=useRef<Record<string,{name:string;ipn:string|null}>>({});
 const [activeTab,setActiveTab]=useState<string>('');
 const [autoStatus,setAutoStatus]=useState<Record<string,boolean>>({});const [autoBusy,setAutoBusy]=useState(false);const [autoError,setAutoError]=useState('');const [autoGeneration,setAutoGeneration]=useState(0);const autoAbort=useRef<AbortController|null>(null);
 const sharedOccRef=useRef<Record<string,boolean>>(sharedOccupancy??{});sharedOccRef.current=sharedOccupancy??{};
 const onOccUpdateRef=useRef(onOccupancyUpdate);onOccUpdateRef.current=onOccupancyUpdate;
 const sharedSlotsRef=useRef(sharedSlotItems??{});sharedSlotsRef.current=sharedSlotItems??{};
 const onSlotItemsUpdateRef=useRef(onSlotItemsUpdate);onSlotItemsUpdateRef.current=onSlotItemsUpdate;
 const autoStatusRef=useRef(autoStatus);autoStatusRef.current=autoStatus;
 const [locationFilter,setLocationFilter]=useState('');
 const [configOpen,setConfigOpen]=useState(false);
 const [initCell,setInitCell]=useState<{row:number;col:number}|null>(null);
 const [deleteMode,setDeleteMode]=useState(false);
 const [selectedDeleteIds,setSelectedDeleteIds]=useState<string[]>([]);
 const [deleteConfirmIds,setDeleteConfirmIds]=useState<string[]|null>(null);
 const [deleteConfirmed,setDeleteConfirmed]=useState(false);
 const [deleteBusy,setDeleteBusy]=useState(false);
 const [deleteMessage,setDeleteMessage]=useState('');
 const [deleteError,setDeleteError]=useState('');
 const [deleteBlocked,setDeleteBlocked]=useState<BatchDeleteBlockedItem[]>([]);
 const [detailDeleteHint,setDetailDeleteHint]=useState(false);
 const generation=useRef(0);
 useEffect(()=>()=>{generation.current++;stockAbort.current?.abort();detailAbort.current?.abort();autoAbort.current?.abort()},[]);

 const inferred=useMemo(()=>inferLiveCabinets(locations),[locations]);
 const activeCabinet=useMemo(()=>{
  if(!inferred.cabinets.length)return null;
  if(activeTab==='__standalone__')return null;
  return inferred.cabinets.find(c=>c.rootId===activeTab)??inferred.cabinets[0];
 },[inferred,activeTab]);
 const showStandalone=inferred.cabinets.length>0&&activeTab==='__standalone__';

 useEffect(()=>{
  if(!inferred.cabinets.length){setActiveTab('');return}
  if(activeTab!=='__standalone__'&&!inferred.cabinets.some(c=>c.rootId===activeTab)){
   setActiveTab(inferred.cabinets[0].rootId);
  }
 },[inferred,activeTab]);

 useEffect(()=>{
  autoAbort.current?.abort();
  if(!activeCabinet){setAutoBusy(false);return}
  const allIds=[...activeCabinet.leafIds,...activeCabinet.extras.map(x=>x.id)];
  const ids=autoGeneration>0?allIds:allIds.filter(id=>!Object.hasOwn(sharedOccRef.current,id)&&!Object.hasOwn(autoStatusRef.current,id)||!Object.hasOwn(sharedSlotsRef.current,id));
  if(!ids.length){setAutoBusy(false);return}
  const ac=new AbortController();autoAbort.current=ac;
  setAutoBusy(true);setAutoError('');
  let cancelled=false;
  void (async()=>{
   try{
    const reader=await openStock();
    if(cancelled||ac.signal.aborted)return;
    if(reader.getStockUnderLocation){
     try{
      const rows=await reader.getStockUnderLocation(activeCabinet.rootId,ac.signal);
      if(ac.signal.aborted||cancelled)return;
      const slotPatch:Record<string,{partId:string;quantity:string}[]>={};
      for(const lid of allIds)slotPatch[lid]=[];
      for(const row of rows){
       if(Number(row.quantity)>0&&Object.hasOwn(slotPatch,row.locationId)){
        slotPatch[row.locationId].push({partId:row.partId,quantity:row.quantity});
       }
      }
      const occPatch:Record<string,boolean>={};
      for(const [lid,entries] of Object.entries(slotPatch))occPatch[lid]=entries.length>0;
      setAutoStatus(prev=>({...prev,...occPatch}));
      onOccUpdateRef.current?.(occPatch);
      onSlotItemsUpdateRef.current?.(slotPatch);
      return;
     }catch{
      if(ac.signal.aborted||cancelled)return;
     }
    }
    const queue=[...activeCabinet.leafIds.filter(id=>autoGeneration>0||(!Object.hasOwn(sharedOccRef.current,id)&&!Object.hasOwn(autoStatusRef.current,id)))];
    if(!queue.length)return;
    let failedCount=0;
    const workerCount=Math.min(6,queue.length);
    const workers=Array.from({length:workerCount},async()=>{
     while(queue.length&&!ac.signal.aborted&&!cancelled){
      const id=queue.shift();
      if(!id)break;
      try{
       const res=await reader.getLocationStock(id);
       if(!ac.signal.aborted&&!cancelled&&res.locationId===id){
        const patch={[id]:res.hasPositiveQuantity};
        setAutoStatus(prev=>({...prev,...patch}));
        onOccUpdateRef.current?.(patch);
        onSlotItemsUpdateRef.current?.({[id]:res.items.filter(x=>Number(x.quantity)>0).map(x=>({partId:x.partId,quantity:x.quantity}))});
       }
      }catch{
       failedCount++;
      }
     }
    });
    await Promise.all(workers);
    if(!ac.signal.aborted&&!cancelled&&failedCount>0){
     setAutoError(`部分库位（${failedCount} 项）库存读取失败，显示为库存未知。`);
    }
   }catch{
    if(!ac.signal.aborted&&!cancelled)setAutoError('库位占用状态读取失败，仍可点击任意格子查看实时库存。');
   }finally{
    if(!ac.signal.aborted&&!cancelled)setAutoBusy(false);
   }
  })();
  return()=>{cancelled=true;ac.abort()};
 },[activeCabinet?.rootId,openStock,autoGeneration]);

 const byId=useMemo(()=>new Map(locations.map(l=>[l.id,l])),[locations]);
 const locPath=useCallback((id:string)=>{const parts:string[]=[];const visited=new Set<string>();let cur:string|null=id;while(cur&&!visited.has(cur)){visited.add(cur);const node=byId.get(cur);if(!node)break;parts.unshift(node.name);cur=node.parentId}return parts.join(' / ')},[byId]);

 function closeLocation(){detailAbort.current?.abort();setSelectedLocation(null);setLocationStock(null);setLocationBusy(false);setLocationError(false);setDetailDeleteHint(false)}
 async function inspectLocation(id:string,fromDeleteOccupied=false){
  detailAbort.current?.abort();const controller=new AbortController();detailAbort.current=controller;
  setSelectedLocation(id);setLocationStock(null);setLocationBusy(true);setLocationError(false);setDetailDeleteHint(fromDeleteOccupied);
  try{
   const reader=await openStock();const result=await reader.getLocationStock(id);
   if(!controller.signal.aborted&&result.locationId===id){
    setLocationStock(result);
    const patch={[id]:result.hasPositiveQuantity};
    setAutoStatus(prev=>({...prev,...patch}));
    onOccUpdateRef.current?.(patch);
    onSlotItemsUpdateRef.current?.({[id]:result.items.filter(x=>Number(x.quantity)>0).map(x=>({partId:x.partId,quantity:x.quantity}))});
    const missing=[...new Set(result.items.map(i=>i.partId))].filter(pid=>!partMetaRef.current[pid]).slice(0,20);
    if(missing.length&&openCatalog){
     try{
      const catalog=await openCatalog();
      const resolved=await Promise.allSettled(missing.map(async pid=>[pid,await catalog.getPart(pid)] as const));
      if(!controller.signal.aborted){
       const updates:Record<string,{name:string;ipn:string|null}>={};
       for(const entry of resolved){
        if(entry.status==='fulfilled'&&entry.value[1]?.name){
         updates[entry.value[0]]={name:entry.value[1].name,ipn:entry.value[1].ipn??null};
        }
       }
       if(Object.keys(updates).length){partMetaRef.current={...partMetaRef.current,...updates};setPartMeta(partMetaRef.current)}
      }
     }catch{/**/}
    }
   }else if(!controller.signal.aborted)setLocationError(true);
  }catch{if(!controller.signal.aborted)setLocationError(true)}
  finally{if(!controller.signal.aborted)setLocationBusy(false)}
 }
 function reset(){closeLocation();stockAbort.current?.abort();setStockStatus({});setStockBusy(false);setStockError('');setStockRead(false);generation.current++;setLayout(null);setBusy(false);setError('');setUnmanaged(false)}
 async function load(){reset();const n=++generation.current;setBusy(true);try{const adapter=await open(model.trim());if(n!==generation.current)return;const next=await adapter.getCabinet(root);if(n!==generation.current)return;setLayout(next);setUnmanaged(next===null)}catch{if(n===generation.current)setError('布局读取失败，请核对 Metadata 模型标识、接口权限及库位绑定。')}finally{if(n===generation.current)setBusy(false)}}
 async function readStock(){if(!layout||stockBusy)return;stockAbort.current?.abort();const controller=new AbortController();stockAbort.current=controller;const n=generation.current,ids=layout.leafBindings.map(b=>b.locationId);setStockStatus({});setStockBusy(true);setStockRead(false);setStockError('');
  try{const reader=await openStock();if(controller.signal.aborted||n!==generation.current)return;const results=await reader.getLocationStocks(ids,controller.signal);if(controller.signal.aborted||n!==generation.current)return;const entries=results.flatMap(r=>r.status==='fulfilled'?[[r.value.locationId,r.value.hasPositiveQuantity] as const]:[]);setStockStatus(Object.fromEntries(entries));setStockRead(true);if(entries.length!==ids.length)setStockError('部分库位读取失败，库存状态保持未知。')}
  catch{if(!controller.signal.aborted&&n===generation.current)setStockError('库存记录读取失败，布局仍可查看。')}finally{if(!controller.signal.aborted&&n===generation.current)setStockBusy(false)}}

 const childCountByParent=useMemo(()=>{const counts=new Map<string,number>();for(const l of inferred.activeLocations){if(l.parentId!==null)counts.set(l.parentId,(counts.get(l.parentId)??0)+1)}return counts},[inferred.activeLocations]);
 const roots=useMemo(()=>inferred.activeLocations.filter(l=>l.structural===true),[inferred.activeLocations]);
 const trimmedFilter=locationFilter.trim().toLowerCase();
 const filteredLocations=useMemo(()=>trimmedFilter
  ?inferred.activeLocations.filter(l=>l.name.toLowerCase().includes(trimmedFilter)||l.id===trimmedFilter||locPath(l.id).toLowerCase().includes(trimmedFilter)).slice(0,80)
  :(inferred.cabinets.length>0?inferred.standalone:inferred.activeLocations.filter(l=>!l.structural&&(childCountByParent.get(l.id)??0)===0)),[trimmedFilter,inferred,childCountByParent,locPath]);

 const mergedAutoStatus=useMemo(()=>sharedOccupancy?{...sharedOccupancy,...autoStatus}:autoStatus,[sharedOccupancy,autoStatus]);
 const {occupiedCount,emptyCount}=useMemo(()=>{
  if(!activeCabinet)return {occupiedCount:0,emptyCount:0};
  let occupied=0,empty=0;
  for(const lid of activeCabinet.leafIds){
   const state=mergedAutoStatus[lid];
   if(state===true)occupied++;
   else if(state===false)empty++;
  }
  return {occupiedCount:occupied,emptyCount:empty};
 },[activeCabinet,mergedAutoStatus]);
 const activeRootStructural=activeCabinet?Boolean(byId.get(activeCabinet.rootId)?.structural):false;
 const canDeleteLeaf=useCallback((id:string)=>{const loc=byId.get(id);return !!loc&&!loc.structural&&(childCountByParent.get(id)??0)===0},[byId,childCountByParent]);
 useEffect(()=>{setDeleteMode(false);setSelectedDeleteIds([]);setDeleteError('');setDeleteBlocked([]);setDeleteMessage('')},[activeCabinet?.rootId]);
 useEffect(()=>{
  setSelectedDeleteIds(prev=>prev.filter(id=>byId.has(id)));
  setDeleteConfirmIds(prev=>{
   if(!prev)return null;
   const next=prev.filter(id=>byId.has(id));
   return next.length?next:null;
  });
 },[byId]);
 const deleteGridInfo=useMemo(()=>{
  if(!activeCabinet)return {emptyByRow:[] as [number,string[]][],allEmptyIds:[] as string[]};
  const byRow=new Map<number,string[]>(),allEmptyIds:string[]=[];
  const cells=[...activeCabinet.cabinet.layout.cells].filter(c=>c.layer===0).sort((a,b)=>(a.row-b.row)||(a.col-b.col));
  for(const cell of cells){
   const compIds=cell.drawer.compartments.map(comp=>activeCabinet.cabinet.leaves[comp.id]).filter((x):x is string=>x!==undefined);
   if(compIds.length!==1)continue;
   const lid=compIds[0];
   if(mergedAutoStatus[lid]!==false||!canDeleteLeaf(lid))continue;
   allEmptyIds.push(lid);
   const list=byRow.get(cell.row+1)??[];
   list.push(lid);
   byRow.set(cell.row+1,list);
  }
  return {emptyByRow:[...byRow.entries()].sort((a,b)=>a[0]-b[0]),allEmptyIds};
 },[activeCabinet,mergedAutoStatus,canDeleteLeaf]);
 const selectedDeleteSet=useMemo(()=>new Set(selectedDeleteIds),[selectedDeleteIds]);
 const toggleDeleteId=useCallback((id:string)=>{setDeleteMessage('');setDeleteError('');setDeleteBlocked([]);setSelectedDeleteIds(prev=>prev.includes(id)?prev.filter(x=>x!==id):[...prev,id])},[]);
 const toggleDeleteList=useCallback((ids:string[])=>{
  setDeleteMessage('');setDeleteError('');setDeleteBlocked([]);
  setSelectedDeleteIds(prev=>{
   const allPicked=ids.every(x=>prev.includes(x));
   return allPicked?prev.filter(x=>!ids.includes(x)):[...new Set([...prev,...ids])];
  });
 },[]);
 const openDeleteConfirm=useCallback((ids:string[])=>{
  if(!ids.length)return;
  const sorted=[...ids].sort((a,b)=>{
   const na=byId.get(a)?.name??a,nb=byId.get(b)?.name??b;
   const [ar=0,ac=0]=na.split('-').map(Number),[br=0,bc=0]=nb.split('-').map(Number);
   return (ar-br)||(ac-bc)||na.localeCompare(nb);
  });
  setDeleteConfirmIds(sorted);setDeleteConfirmed(false);setDeleteError('');setDeleteBlocked([]);setDeleteMessage('');
 },[byId]);
 async function runConfirmedDelete(){
  if(!deleteConfirmIds?.length||!onDeleteSlots||!deleteConfirmed||deleteBusy)return;
  setDeleteBusy(true);setDeleteError('');setDeleteBlocked([]);
  try{
   const res=await onDeleteSlots(deleteConfirmIds);
   if(res.status==='verified'){
    const count=res.deleted.length;
    setDeleteConfirmIds(null);setDeleteConfirmed(false);setSelectedDeleteIds([]);setDeleteMode(false);
    if(selectedLocation&&deleteConfirmIds.includes(selectedLocation))closeLocation();
    setDeleteMessage(`已删除 ${count} 个空闲格位并完成读回校验`);
    return;
   }
   if(res.status==='blocked'){
    const blockedIds=new Set(res.blocked.map(b=>b.id));
    setDeleteBlocked(res.blocked);
    setSelectedDeleteIds(prev=>prev.filter(id=>!blockedIds.has(id)));
    const remaining=deleteConfirmIds.filter(id=>!blockedIds.has(id));
    setDeleteConfirmIds(remaining.length?remaining:null);
    setDeleteConfirmed(false);
    setDeleteError('部分格位存在库存或不可删除状态，已拦截本次删除。');
    return;
   }
   const deletedSet=new Set(res.deleted.map(d=>d.id));
   setSelectedDeleteIds(prev=>prev.filter(id=>!deletedSet.has(id)));
   const remaining=deleteConfirmIds.filter(id=>!deletedSet.has(id));
   setDeleteConfirmIds(remaining.length?remaining:null);
   setDeleteConfirmed(false);
   setDeleteError(res.deleted.length>0?`已删除 ${res.deleted.length} 格，仍有 ${res.failed.length} 格未删除：${res.failed.slice(0,3).map(f=>`${f.name}（${f.error}）`).join('；')}`:`删除未完成：${res.failed.slice(0,3).map(f=>`${f.name}（${f.error}）`).join('；')||'请重试'}`);
  }catch(e){
   if(e instanceof GatewayError&&e.code==='UNSUPPORTED_DELETE_LOCATION')setDeleteError('当前 InvenTree 服务未开放删除库位接口。');
   else if(e instanceof GatewayError&&e.code==='NATIVE_OPERATION_CONFLICT')setDeleteError('存在尚未完成的挂起写入任务，请先处理后再删格。');
   else setDeleteError('删除未完成，请检查网络与接口权限后刷新重试。');
  }finally{setDeleteBusy(false)}
 }
 const selectedDeletable=selectedLocation!==null&&canWrite&&!!onDeleteSlots&&!!locationStock&&locationStock.items.length===0&&canDeleteLeaf(selectedLocation);
 const metadataBody=<div className="space-y-4 pt-3 border-t border-line">
  {!managed&&<label className="block">Metadata 模型标识<input value={model} onChange={e=>{reset();setModel(e.target.value)}} autoComplete="off"/></label>}
  {inferred.cabinets.length>0&&roots.length===0
   ?<p className="studio-callout">当前库内暂无结构化柜体根库位（structural = true）；现有柜体已由矩阵自动识别。</p>
   :<>
    <label className="block">柜体根库位<select value={root} onChange={e=>{reset();setRoot(e.target.value)}}><option value="">选择仓库或结构库位</option>{roots.map(l=><option key={l.id} value={l.id}>{l.name} ({l.id})</option>)}</select></label>
    <Button disabled={busy||!model.trim()||!root} onClick={()=>void load().then(()=>setConfigOpen(false))}>{busy?'读取中…':'读取布局'}</Button>
    {error&&<p role="alert" className="text-sm">{error}</p>}
    {unmanaged&&<p role="status" className="text-sm">该库位没有已保存的柜体布局。</p>}
   </>}
 </div>;

 const initModalInfo=useMemo(()=>{
  if(!initCell||!activeCabinet)return null;
  const existing=new Set(activeCabinet.cabinet.layout.cells.map(c=>`${c.row+1}-${c.col+1}`));
  const totalCols=activeCabinet.cabinet.layout.dimensions.cols;
  const rowMissing:string[]=[];
  for(let col=1;col<=totalCols;col++){
   const coord=`${initCell.row}-${col}`;
   if(!existing.has(coord))rowMissing.push(coord);
  }
  const rootLoc=byId.get(activeCabinet.rootId);
  const toSpec=(coord:string):BatchLocationSpec=>({
   parentId:activeCabinet.rootId,
   parentName:rootLoc?.name??activeCabinet.title,
   parentStructural:Boolean(rootLoc?.structural),
   name:coord,
   description:'Studio warehouse compartment',
   structural:false,
  });
  return {coord:`${initCell.row}-${initCell.col}`,rowMissing,toSpec};
 },[initCell,activeCabinet,byId]);

 return <div className="space-y-4">
  {inferred.cabinets.length>0&&<>
   <div className="flex flex-wrap items-center gap-2">
    {inferred.cabinets.map(c=><Button key={c.rootId} aria-pressed={activeCabinet?.rootId===c.rootId&&!showStandalone} variant={activeCabinet?.rootId===c.rootId&&!showStandalone?'primary':'secondary'} onClick={()=>{setInitCell(null);setActiveTab(c.rootId)}}>{c.title}</Button>)}
    {inferred.standalone.length>0&&<Button aria-pressed={showStandalone} variant={showStandalone?'primary':'secondary'} onClick={()=>{setInitCell(null);setActiveTab('__standalone__')}}>其他库位（{inferred.standalone.length}）</Button>}
    <Button size="sm" variant="ghost" className="ml-auto" onClick={()=>setConfigOpen(true)}><Sliders/>配置</Button>
   </div>

   {activeCabinet&&!showStandalone&&<Panel variant="surface" className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
     <h3 className="font-semibold text-lg">{activeCabinet.title}</h3>
     <div className="flex flex-wrap items-center gap-1.5">
      <Button size="sm" variant="ghost" aria-label="刷新库存" disabled={autoBusy||deleteBusy} onClick={()=>setAutoGeneration(g=>g+1)}><Refresh className={autoBusy?'studio-spin':''}/>刷新</Button>
      {canWrite&&onCreateSlot&&<Button size="sm" variant="secondary" disabled={deleteBusy} onClick={()=>{setDeleteMode(false);onCreateSlot(activeCabinet.rootId)}}><Plus/>扩格</Button>}
      {canWrite&&onDeleteSlots&&<Button size="sm" variant={deleteMode?'primary':'secondary'} aria-pressed={deleteMode} disabled={deleteBusy} onClick={()=>{setDeleteMode(v=>!v);setSelectedDeleteIds([]);setDeleteError('');setDeleteBlocked([]);setDeleteMessage('')}}><Trash/>{deleteMode?'退出删格':'删格'}</Button>}
      {canWrite&&onCabinetAction&&activeRootStructural&&<>
       <Button size="sm" variant="secondary" onClick={()=>onCabinetAction('edit',activeCabinet.rootId)}><Edit/>布局</Button>
       <Button size="sm" variant="secondary" onClick={()=>onCabinetAction('expand',activeCabinet.rootId)}><Maximize/>扩容</Button>
       <Button size="sm" variant="secondary" onClick={()=>onCabinetAction('settings',activeCabinet.rootId)}><Settings/>设置</Button>
      </>}
     </div>
    </div>
    <dl className="studio-stat-grid">
     <div className="studio-inset"><dt className="text-xs text-muted">总库位</dt><dd className="text-xl font-semibold tabular-nums">{activeCabinet.leafIds.length}</dd></div>
     <div className="studio-inset"><dt className="text-xs text-muted">有库存</dt><dd className="text-xl font-semibold tabular-nums">{autoBusy&&occupiedCount+emptyCount===0?'…':occupiedCount}</dd></div>
     <div className="studio-inset"><dt className="text-xs text-muted">空闲</dt><dd className="text-xl font-semibold tabular-nums">{autoBusy&&occupiedCount+emptyCount===0?'…':emptyCount}</dd></div>
    </dl>
    {deleteMode&&<div className="studio-inset space-y-2.5" aria-label="批量删除空位工具栏">
     <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
       <strong className="text-sm block">批量删除空闲格位</strong>
       <span className="text-xs text-muted">点选空闲格或按行选中；有库存格位需先点击移库清空后才能删除。</span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
       <Button size="sm" variant="ghost" disabled={deleteBusy} onClick={()=>{setDeleteMode(false);setSelectedDeleteIds([])}}>退出</Button>
       <Button size="sm" variant="destructive" disabled={selectedDeleteIds.length===0||deleteBusy} onClick={()=>openDeleteConfirm(selectedDeleteIds)}>删除已选 ({selectedDeleteIds.length} 格)</Button>
      </div>
     </div>
     {deleteGridInfo.allEmptyIds.length===0
      ?<p className="text-xs text-muted">{autoBusy?'正在读取各格库存状态…':'当前柜体暂无可删除的空闲格位（有库存格位需先移库清空；库存未知格请先刷新）。'}</p>
      :<div className="flex flex-wrap items-center gap-1.5">
       {deleteGridInfo.emptyByRow.map(([rowNum,ids])=>{
        const allPicked=ids.every(x=>selectedDeleteSet.has(x));
        return <Button key={rowNum} size="sm" variant={allPicked?'primary':'secondary'} aria-pressed={allPicked} disabled={deleteBusy} onClick={()=>toggleDeleteList(ids)}>第 {rowNum} 行空位 ({ids.length})</Button>;
       })}
       <Button size="sm" variant={deleteGridInfo.allEmptyIds.every(x=>selectedDeleteSet.has(x))?'primary':'secondary'} aria-pressed={deleteGridInfo.allEmptyIds.every(x=>selectedDeleteSet.has(x))} disabled={deleteBusy} onClick={()=>toggleDeleteList(deleteGridInfo.allEmptyIds)}>全选空位 ({deleteGridInfo.allEmptyIds.length})</Button>
       {selectedDeleteIds.length>0&&<Button size="sm" variant="ghost" disabled={deleteBusy} onClick={()=>setSelectedDeleteIds([])}>清空</Button>}
      </div>}
    </div>}
    {deleteMessage&&<p role="status" className="text-sm text-success">{deleteMessage}</p>}
    {deleteError&&!deleteConfirmIds&&<div role="alert" className="studio-callout space-y-1 text-sm text-danger"><p>{deleteError}</p>{deleteBlocked.length>0&&<ul className="list-disc pl-5 text-xs">{deleteBlocked.map(b=><li key={b.id}>{b.name?`${b.name}：`:`库位 ${b.id}：`}{b.message}</li>)}</ul>}</div>}
    {autoError&&<p role="alert" className="text-sm text-warn">{autoError}</p>}
    <CabinetMatrix key={activeCabinet.rootId} cabinet={activeCabinet.cabinet} names={activeCabinet.names} layoutOnly inspectBound directSingleLeaf showZoom={false} stockLabels={{occupied:'有库存',empty:'空闲'}} stockStatus={mergedAutoStatus} occupied={()=>false} deleteMode={deleteMode} selectedDeleteIds={selectedDeleteSet} canDeleteLeaf={canDeleteLeaf} onToggleDelete={toggleDeleteId} onOccupiedInDeleteMode={id=>void inspectLocation(id,true)} onSelectMissing={!deleteMode&&canWrite&&onCreateSlots?(row,col)=>setInitCell({row,col}):undefined} onSelect={id=>void inspectLocation(id)}/>
    {activeCabinet.extras.length>0&&<div className="space-y-2 pt-2 border-t border-line">
     <p className="text-xs text-muted">未归入行列网格的同级库位（{activeCabinet.extras.length} 项）</p>
     <div className="flex flex-wrap gap-2">{activeCabinet.extras.map(x=><Button key={x.id} size="sm" variant="secondary" onClick={()=>void inspectLocation(x.id)}>{x.name} ({x.id}) 查看库存</Button>)}</div>
    </div>}
   </Panel>}

   {showStandalone&&<Panel variant="surface" className="space-y-3">
    <h3 className="font-semibold">其他库位与全局检索</h3>
    <SearchField label="筛选库位名称" placeholder="输入编号或路径快速定位（如 1-5、Y1）" value={locationFilter} onChange={setLocationFilter}/>
    <div className="studio-list-group">{filteredLocations.map(l=><Button key={l.id} variant="ghost" className="studio-result w-full justify-between" onClick={()=>void inspectLocation(l.id)}><span className="break-all text-left">{trimmedFilter?locPath(l.id):`${l.name} (${l.id})`}</span><span className="text-xs text-muted">查看库存</span></Button>)}</div>
   </Panel>}
  </>}

  {(inferred.cabinets.length===0||layout)&&<Panel variant="surface" className={layout?"studio-live-layout":"space-y-4"}>
   {inferred.cabinets.length===0&&<details className="studio-live-layout-config space-y-4">
    <summary className="studio-summary studio-disclosure-trigger min-h-11 cursor-pointer">
     <Grid3X3 className="text-primary"/>
     <span className="font-medium">读取柜体布局</span>
     <span className="text-xs text-muted">按 Metadata 读取自定义布局</span>
    </summary>
    {metadataBody}
   </details>}
   {layout&&<section className="studio-live-layout-matrix space-y-4"><h3 className="font-semibold break-words">{layout.layout.name}</h3>{canWrite&&onCabinetAction&&<div className="flex flex-wrap gap-2">{([['expand','扩容此柜体'],['edit','编辑此柜体'],['number','修改此柜体编号'],['settings','此柜体设置']] as const).map(([intent,label])=><Button key={intent} variant="secondary" onClick={()=>onCabinetAction(intent,root)}>{label}</Button>)}</div>}<Button variant="secondary" disabled={stockBusy||!layout.leafBindings.length} onClick={()=>void readStock()}>{stockBusy?'读取库存中…':'读取库存记录'}</Button>{stockError&&<p role="alert" className="text-sm">{stockError}</p>}<p className="text-sm text-muted">{stockRead?'正量仅表示后端库存记录，不代表可用库存或实际空闲。':'仅布局及绑定；库存未读取。'}</p><CabinetMatrix key={generation.current} cabinet={{layout:layout.layout,leaves:Object.fromEntries(layout.leafBindings.map(b=>[b.compartmentId,b.locationId]))}} layoutOnly inspectBound showZoom={false} stockStatus={stockStatus} occupied={()=>false} onSelect={id=>void inspectLocation(id)}/></section>}
   {inferred.cabinets.length===0&&<section className="space-y-3"><h3 className="font-semibold">库位库存</h3>{filteredLocations.length===0?<p className="text-sm text-muted">未发现可读取的末级储物库位。</p>:<div className="studio-list-group">{filteredLocations.map(l=><Button key={l.id} variant="ghost" className="studio-result w-full justify-between" onClick={()=>void inspectLocation(l.id)}><span className="break-all text-left">{`${l.name} (${l.id})`}</span><span className="text-xs text-muted">查看库存</span></Button>)}</div>}</section>}
  </Panel>}

  <Modal open={configOpen} title="仓储配置" onClose={()=>setConfigOpen(false)}>
   <div className="space-y-4">
    {canWrite
     ?<div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
       {onNewCabinet&&<button type="button" className="studio-compare-card text-left" onClick={()=>{setConfigOpen(false);onNewCabinet()}}><strong className="text-sm">新建柜体</strong><span className="text-xs text-muted">创建结构化柜体根库位与矩阵</span></button>}
       {onRenameLocation&&<button type="button" className="studio-compare-card text-left" onClick={()=>{setConfigOpen(false);onRenameLocation()}}><strong className="text-sm">库位重命名</strong><span className="text-xs text-muted">修改已有储物格名称</span></button>}
       {onOpenTransfer&&<button type="button" className="studio-compare-card text-left" onClick={()=>{setConfigOpen(false);onOpenTransfer()}}><strong className="text-sm">库存转移 / 拆分</strong><span className="text-xs text-muted">在柜格间移动或拆出部分库存</span></button>}
       {onOpenBatchTransfer&&<button type="button" className="studio-compare-card text-left" onClick={()=>{setConfigOpen(false);onOpenBatchTransfer()}}><strong className="text-sm">批量移库</strong><span className="text-xs text-muted">多条库存一次移至同一目标格</span></button>}
       {canMerge&&onOpenMerge&&<button type="button" className="studio-compare-card text-left" onClick={()=>{setConfigOpen(false);onOpenMerge()}}><strong className="text-sm">合并库存条目</strong><span className="text-xs text-muted">合并同元件同格多条库存</span></button>}
      </div>
     :<p className="studio-callout">当前只读，可在「设置」开启写入授权。</p>}
    <details className="space-y-3 pt-2 border-t border-line">
     <summary className="studio-summary studio-disclosure-trigger min-h-10 cursor-pointer"><Grid3X3 className="text-primary"/><span className="font-medium text-sm">读取柜体布局</span><span className="text-xs text-muted">Metadata</span></summary>
     {metadataBody}
    </details>
   </div>
  </Modal>

  <Modal presentation="alert" open={!!initModalInfo} title={initModalInfo?`新建格位 · ${initModalInfo.coord}`:'新建格位'} description={activeCabinet?.title} onClose={()=>setInitCell(null)}>
   {initModalInfo&&activeCabinet&&onCreateSlots&&<div className="space-y-2.5">
    <button type="button" className="studio-compare-card w-full text-left" onClick={()=>{const specs=[initModalInfo.toSpec(initModalInfo.coord)];setInitCell(null);onCreateSlots(specs,activeCabinet.rootId)}}>
     <strong className="text-sm">新建此格（{initModalInfo.coord}）</strong>
     <span className="text-xs text-muted">创建 1 个格位：{activeCabinet.title} / {initModalInfo.coord}</span>
    </button>
    {initModalInfo.rowMissing.length>1&&<button type="button" className="studio-compare-card w-full text-left" onClick={()=>{const specs=initModalInfo.rowMissing.map(initModalInfo.toSpec);setInitCell(null);onCreateSlots(specs,activeCabinet.rootId)}}>
     <strong className="text-sm">补齐第 {initCell!.row} 行（{initModalInfo.rowMissing.length} 格）</strong>
     <span className="text-xs text-muted">连续创建：{initModalInfo.rowMissing[0]} ~ {initModalInfo.rowMissing[initModalInfo.rowMissing.length-1]}</span>
    </button>}
   </div>}
  </Modal>

  <Modal presentation="alert" open={!!deleteConfirmIds} title={deleteConfirmIds?`确认删除 ${deleteConfirmIds.length} 个空闲格位`:'确认删除格位'} description="仅删除无库存且无子库位的空闲储物格。" onClose={()=>{if(!deleteBusy){setDeleteConfirmIds(null);setDeleteConfirmed(false)}}} footer={deleteConfirmIds?<div className="grid grid-cols-2 gap-3"><Button variant="secondary" disabled={deleteBusy} onClick={()=>{setDeleteConfirmIds(null);setDeleteConfirmed(false)}}>取消</Button><Button variant="destructive" disabled={!deleteConfirmed||deleteBusy} onClick={()=>void runConfirmedDelete()}>{deleteBusy?'正在删除并读回…':`确认删除 ${deleteConfirmIds.length} 格`}</Button></div>:undefined}>
   {deleteConfirmIds&&<div className="space-y-3">
    <p className="text-sm text-muted">仅删除无库存、无子库位的空储物格，不会删除任何库存；提交前后端会再次核查库存，非空格位将被自动拦截。</p>
    <div className="studio-review-diff studio-review-scroll">
     {deleteConfirmIds.map((id,idx)=><div key={id} className="studio-review-step"><strong className="text-sm text-ink">{`${idx+1}. ${locPath(id)||id}`}</strong></div>)}
    </div>
    {deleteError&&<div role="alert" className="studio-callout space-y-1 text-sm text-danger"><p>{deleteError}</p>{deleteBlocked.length>0&&<ul className="list-disc pl-5 text-xs">{deleteBlocked.map(b=><li key={b.id}>{b.name?`${b.name}：`:`库位 ${b.id}：`}{b.message}</li>)}</ul>}</div>}
    {deleteBusy&&<div className="space-y-1.5" role="status"><div className="flex items-center justify-between text-xs text-muted"><span>正在并发删除并统一读回校验…</span><span>{deleteConfirmIds.length} 格</span></div><div className="studio-progress"><div style={{width:'100%'}}/></div></div>}
    <label className="flex gap-3 min-h-11 items-center text-sm cursor-pointer"><input type="checkbox" checked={deleteConfirmed} disabled={deleteBusy} onChange={e=>setDeleteConfirmed(e.target.checked)}/>已核对实物，确认移除以上空闲格位</label>
   </div>}
  </Modal>

  <Modal presentation="detail" loading={locationBusy} open={selectedLocation!==null} title="库位库存详情" onClose={closeLocation} footer={selectedDeletable?<div className="flex justify-end"><Button variant="destructive" size="sm" disabled={deleteBusy} onClick={()=>openDeleteConfirm([selectedLocation!])}><Trash/>删除此空位</Button></div>:undefined}>{selectedLocation!==null&&<div className="space-y-3"><h3>{locPath(selectedLocation)||selectedLocation}</h3><span role="status" className="sr-only">{locationBusy?'正在读取库存…':''}</span>{locationBusy&&!locationStock&&<div className="space-y-2.5 py-1" aria-hidden="true"><div className="studio-skeleton h-14 w-full"/><div className="studio-skeleton h-14 w-full"/></div>}{locationError&&<div role="alert">库存读取失败。<Button variant="secondary" onClick={()=>void inspectLocation(selectedLocation)}>重试</Button></div>}{locationStock&&<>{!canWrite&&<p className="text-sm text-muted">当前库存只读，库存移动与拆分需要写入授权。</p>}{detailDeleteHint&&locationStock.items.length>0&&<p className="studio-callout text-sm" data-tone="warn">该格位当前有库存，请先完成移库使其为空闲状态后再删除。</p>}{locationStock.items.length===0?<p className="text-sm text-muted">当前库位无库存记录</p>:<>{locationStock.items.map(item=>{const meta=partMeta[item.partId];return <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-line last:border-b-0"><div><div className="flex flex-wrap items-baseline gap-1.5"><strong>{meta?.name||('Part '+item.partId)}</strong>{meta?.ipn&&meta.ipn!==meta.name&&<span className="text-xs text-muted">{meta.ipn}</span>}</div><p className="text-sm text-muted">库存 #{item.id} · {item.quantity} 件</p><p className="text-xs text-muted break-all">{item.batch===undefined?'批次未知':item.batch?'批次 '+item.batch:'无批次'}</p></div><div className="flex flex-wrap gap-2"><Button variant="secondary" size="sm" disabled={!canWrite||!onTransfer||Number(item.quantity)<=0} onClick={()=>onTransfer?.(selectedLocation,item.id)}>移库 / 拆分</Button>{canMerge&&onMerge&&<Button variant="secondary" size="sm" disabled={Number(item.quantity)<=0} onClick={()=>onMerge(selectedLocation,item.id)}>合并库存</Button>}{onBatchTransfer&&<Button variant="secondary" size="sm" disabled={!canWrite||Number(item.quantity)<=0} onClick={()=>onBatchTransfer(selectedLocation,item.id)}>批量移库</Button>}</div></div>})}{canWrite&&onDeleteSlots&&<p className="text-xs text-muted pt-1">{locationStock.items.some(i=>Number(i.quantity)>0)?'需先移出全部库存为空闲状态，方可删除此格位。':'当前库位含历史归零库存记录，暂不允许直接删除。'}</p>}</>}</>}</div>}</Modal>
 </div>;
}
