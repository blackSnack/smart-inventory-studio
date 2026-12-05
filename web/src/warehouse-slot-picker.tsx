import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {CabinetMatrix} from './cabinet-matrix';
import {Button} from './ui';
import {Refresh} from './icons';
import type {InferredLiveCabinet,InferredWarehouseView} from './infer-live-cabinets';
import {isRetiredLocationName} from '../../src/native-retired-location';

export type SlotStockEntry={partId:string;quantity:string};
export type PartNameInfo={name:string;ipn?:string|null};
export type SlotSnapshot={locationId:string;hasPositiveQuantity:boolean;items:ReadonlyArray<SlotStockEntry>};
export type SlotPickTarget=
 |{kind:'existing';locationId:string;displayPath:string}
 |{kind:'new';parentId:string;parentName:string;parentStructural:boolean;name:string;displayPath:string};

export function summarizeSlotMix(items:ReadonlyArray<SlotStockEntry>,currentPartId?:string){
 const pos=items.filter(x=>Number(x.quantity)>0);
 if(!pos.length)return {empty:true,samePartOnly:false,otherEntries:[] as SlotStockEntry[],allEntries:[] as SlotStockEntry[]};
 const byPart=new Map<string,number>();
 for(const item of pos)byPart.set(item.partId,(byPart.get(item.partId)??0)+Number(item.quantity));
 const aggregated=[...byPart.entries()].map(([partId,qty])=>({partId,quantity:String(Number.isInteger(qty)?qty:Number(qty.toFixed(4)))}));
 const otherEntries=currentPartId?aggregated.filter(x=>x.partId!==currentPartId):aggregated;
 const samePartOnly=Boolean(currentPartId&&aggregated.length>0&&otherEntries.length===0);
 return {empty:false,samePartOnly,otherEntries,allEntries:aggregated};
}

export function WarehouseSlotPicker({
 inferredCabinets,locations,value,onChange,currentPartId,excludeLocationId,allowCreateNew=false,
 readSlotStock,fallbackLoadStock,readCabinetStock,knownOccupancy,onOccupancyUpdate,knownSlotItems,onSlotItemsUpdate,partNames,mixConfirmed=false,
 onMixConfirmedChange,onRequiresMixChange,onInspectOccupied,initialCabinetId='',resetKey=0,label='目标库位',compact=false
}:{
 inferredCabinets:InferredWarehouseView;
 locations:ReadonlyArray<{id:string;name:string;parentId:string | null;structural?:boolean}>;
 value:SlotPickTarget|null;
 onChange:(target:SlotPickTarget|null)=>void;
 currentPartId?:string;
 excludeLocationId?:string;
 allowCreateNew?:boolean;
 readSlotStock?:(locationId:string,signal?:AbortSignal)=>Promise<SlotSnapshot>;
 fallbackLoadStock?:(locationId:string)=>Promise<SlotStockEntry[]>;
 readCabinetStock?:(rootId:string,signal?:AbortSignal)=>Promise<ReadonlyArray<{locationId:string;partId:string;quantity:string}>|null>;
 knownOccupancy?:Record<string,boolean>;
 onOccupancyUpdate?:(patch:Record<string,boolean>)=>void;
 knownSlotItems?:Record<string,SlotStockEntry[]>;
 onSlotItemsUpdate?:(patch:Record<string,SlotStockEntry[]>)=>void;
 partNames?:Record<string,PartNameInfo>;
 mixConfirmed?:boolean;
 onMixConfirmedChange?:(confirmed:boolean)=>void;
 onRequiresMixChange?:(required:boolean)=>void;
 onInspectOccupied?:(locationId:string)=>void;
 initialCabinetId?:string;
 resetKey?:number;
 label?:string;
 compact?:boolean;
}){
 const [cabinetId,setCabinetId]=useState(initialCabinetId);
 const [slotItems,setSlotItems]=useState<Record<string,SlotStockEntry[]>>(()=>resetKey===0&&knownSlotItems?knownSlotItems:{});
 const [scanBusy,setScanBusy]=useState(false);
 const [extraDims,setExtraDims]=useState<Record<string,{rows:number;cols:number}>>({});
 const [customOpen,setCustomOpen]=useState(false);
 const [customParentId,setCustomParentId]=useState('');
 const [customName,setCustomName]=useState('');
 const [customError,setCustomError]=useState('');
 const [pickError,setPickError]=useState('');

 const mounted=useRef(true);
 const slotItemsRef=useRef<Record<string,SlotStockEntry[]>>(resetKey===0&&knownSlotItems?knownSlotItems:{});
 const scanAbort=useRef<AbortController|null>(null);
 const allowSeed=useRef(true);
 const readRef=useRef(readSlotStock);readRef.current=readSlotStock;
 const fallbackRef=useRef(fallbackLoadStock);fallbackRef.current=fallbackLoadStock;
 const readCabinetRef=useRef(readCabinetStock);readCabinetRef.current=readCabinetStock;
 const occupancyUpdateRef=useRef(onOccupancyUpdate);occupancyUpdateRef.current=onOccupancyUpdate;
 const slotItemsUpdateRef=useRef(onSlotItemsUpdate);slotItemsUpdateRef.current=onSlotItemsUpdate;
 const requiresMixRef=useRef(onRequiresMixChange);requiresMixRef.current=onRequiresMixChange;

 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;scanAbort.current?.abort()}},[]);

 useEffect(()=>{
  if(resetKey===0)return;
  scanAbort.current?.abort();
  allowSeed.current=false;
  slotItemsRef.current={};
  setSlotItems({});
  setPickError('');
 },[resetKey]);

 const locationById=useMemo(()=>new Map(locations.map(l=>[l.id,l])),[locations]);
 const pathOf=useCallback((locId:string)=>{
  const parts:string[]=[];const seen=new Set<string>();let cur:string|null=locId;
  while(cur&&!seen.has(cur)){
   seen.add(cur);
   const loc=locationById.get(cur);
   if(!loc){parts.unshift('库位 '+cur);break}
   parts.unshift(loc.name);cur=loc.parentId;
  }
  return parts.join(' / ');
 },[locationById]);

 const mergeSlots=useCallback((patch:Record<string,SlotStockEntry[]>)=>{
  slotItemsRef.current={...slotItemsRef.current,...patch};
  setSlotItems(slotItemsRef.current);
  const occPatch:Record<string,boolean>={};
  for(const [k,items] of Object.entries(patch))occPatch[k]=items.some(x=>Number(x.quantity)>0);
  if(Object.keys(occPatch).length>0)occupancyUpdateRef.current?.(occPatch);
  if(Object.keys(patch).length>0)slotItemsUpdateRef.current?.(patch);
 },[]);

 const fetchSlotEntries=useCallback(async(lid:string,signal?:AbortSignal):Promise<SlotStockEntry[]>=>{
  if(readRef.current){
   const res=await readRef.current(lid,signal);
   return res.items.filter(x=>Number(x.quantity)>0).map(x=>({partId:String(x.partId),quantity:String(x.quantity)}));
  }
  if(fallbackRef.current){
   const rows=await fallbackRef.current(lid);
   return rows.filter(x=>Number(x.quantity)>0);
  }
  return [];
 },[]);

 const showStandalone=inferredCabinets.cabinets.length>0&&cabinetId==='__standalone__';
 const activeCabinet=inferredCabinets.cabinets.find(c=>c.rootId===cabinetId)??inferredCabinets.cabinets[0]??null;

 useEffect(()=>{
  scanAbort.current?.abort();
  if(!readRef.current&&!fallbackRef.current&&!readCabinetRef.current){setScanBusy(false);return}
  const ids=new Set<string>();
  if(showStandalone||inferredCabinets.cabinets.length===0){
   inferredCabinets.standalone.forEach(l=>ids.add(l.id));
  }else if(activeCabinet){
   activeCabinet.leafIds.forEach(x=>ids.add(x));
   activeCabinet.extras.forEach(x=>ids.add(x.id));
  }
  if(allowSeed.current){
   const seed:Record<string,SlotStockEntry[]>={};
   for(const lid of ids){
    if(!Object.hasOwn(slotItemsRef.current,lid)){
     if(knownSlotItems&&Object.hasOwn(knownSlotItems,lid))seed[lid]=knownSlotItems[lid];
     else if(knownOccupancy?.[lid]===false)seed[lid]=[];
    }
   }
   if(Object.keys(seed).length>0){
    slotItemsRef.current={...slotItemsRef.current,...seed};
    setSlotItems(slotItemsRef.current);
   }
  }
  const missing=[...ids].filter(lid=>!Object.hasOwn(slotItemsRef.current,lid));
  if(!missing.length){setScanBusy(false);return}
  const ac=new AbortController();scanAbort.current=ac;setScanBusy(true);
  void (async()=>{
   try{
    if(!showStandalone&&activeCabinet&&readCabinetRef.current){
     try{
      const bulk=await readCabinetRef.current(activeCabinet.rootId,ac.signal);
      if(ac.signal.aborted||!mounted.current)return;
      if(bulk){
       const patch:Record<string,SlotStockEntry[]>={};
       for(const lid of ids)patch[lid]=[];
       for(const row of bulk){
        if(Number(row.quantity)>0&&Object.hasOwn(patch,row.locationId)){
         patch[row.locationId].push({partId:String(row.partId),quantity:String(row.quantity)});
        }
       }
       mergeSlots(patch);
       return;
      }
     }catch{
      if(ac.signal.aborted||!mounted.current)return;
     }
    }
    const queue=[...missing];
    const workers=Array.from({length:Math.min(6,queue.length)},async()=>{
     while(queue.length&&!ac.signal.aborted&&mounted.current){
      const lid=queue.shift();if(!lid)break;
      try{
       const entries=await fetchSlotEntries(lid,ac.signal);
       if(ac.signal.aborted||!mounted.current)return;
       mergeSlots({[lid]:entries});
      }catch{/**/}
     }
    });
    await Promise.all(workers);
   }finally{if(mounted.current&&!ac.signal.aborted)setScanBusy(false)}
  })();
  return()=>ac.abort();
 },[inferredCabinets,showStandalone,activeCabinet?.rootId,knownOccupancy,knownSlotItems,fetchSlotEntries,mergeSlots]);

 const selectExisting=useCallback(async(locId:string)=>{
  if(!locId||locId===excludeLocationId)return;
  setPickError('');
  if(!Object.hasOwn(slotItemsRef.current,locId)&&(readRef.current||fallbackRef.current)){
   try{
    const entries=await fetchSlotEntries(locId);
    if(!mounted.current)return;
    mergeSlots({[locId]:entries});
   }catch{
    if(mounted.current)setPickError('读取该格库存失败，请重试或改选其他格位。');
    return;
   }
  }
  onMixConfirmedChange?.(false);
  onChange({kind:'existing',locationId:locId,displayPath:pathOf(locId)});
 },[excludeLocationId,fetchSlotEntries,mergeSlots,onChange,onMixConfirmedChange,pathOf]);

 const selectNewCoord=useCallback((cab:InferredLiveCabinet,row1:number,col1:number)=>{
  setPickError('');
  const coord=`${row1}-${col1}`;
  const existingSibling=locations.find(l=>l.parentId===cab.rootId&&l.name.trim().toLowerCase()===coord.toLowerCase());
  if(existingSibling){
   void selectExisting(existingSibling.id);
   return;
  }
  const parentLoc=locationById.get(cab.rootId);
  const parentName=parentLoc?.name??cab.cabinet.layout.name.split(' / ').at(-1)??cab.title;
  onMixConfirmedChange?.(false);
  onChange({
   kind:'new',
   parentId:cab.rootId,
   parentName,
   parentStructural:Boolean(parentLoc?.structural),
   name:coord,
   displayPath:`${cab.title} / ${coord}`
  });
 },[locationById,locations,onChange,onMixConfirmedChange,selectExisting]);

 const extraForActive=activeCabinet?(extraDims[activeCabinet.rootId]??{rows:0,cols:0}):{rows:0,cols:0};
 const canExpandRow=Boolean(allowCreateNew&&activeCabinet&&!showStandalone&&activeCabinet.cabinet.layout.dimensions.rows+extraForActive.rows<50);
 const canExpandCol=Boolean(allowCreateNew&&activeCabinet&&!showStandalone&&activeCabinet.cabinet.layout.dimensions.cols+extraForActive.cols<50);

 const customParentChoices=useMemo(()=>{
  if(!activeCabinet)return locations.filter(l=>l.structural);
  const cabChildren=locations.filter(l=>l.parentId===activeCabinet.rootId);
  const emptyLeaves=cabChildren.filter(l=>{
   const items=slotItems[l.id];
   if(items&&items.length>0)return false;
   if(knownOccupancy?.[l.id]===true)return false;
   return true;
  });
  const parentNode=locationById.get(activeCabinet.rootId);
  return [...(parentNode?[parentNode]:[]),...emptyLeaves];
 },[activeCabinet,knownOccupancy,locationById,locations,slotItems]);

 function openCustomCreator(){
  setCustomError('');
  setCustomName('');
  setCustomParentId(activeCabinet?.rootId??customParentChoices[0]?.id??'');
  setCustomOpen(true);
 }

 async function confirmCustomSlot(){
  setCustomError('');
  const trimmed=customName.trim();
  const parent=locationById.get(customParentId);
  if(!parent){setCustomError('请选择上级容器或格位。');return}
  if(!trimmed||trimmed.length>128||isRetiredLocationName(trimmed)){setCustomError('请输入有效的格位名称。');return}
  if(locations.some(l=>l.parentId===parent.id&&l.name.trim().toLowerCase()===trimmed.toLowerCase())){
   setCustomError('同一上级下已存在同名库位，请换一个名称。');return;
  }
  if(!parent.structural){
   let entries=slotItemsRef.current[parent.id];
   if(entries===undefined&&(readRef.current||fallbackRef.current)){
    try{
     entries=await fetchSlotEntries(parent.id);
     if(!mounted.current)return;
     mergeSlots({[parent.id]:entries});
    }catch{
     if(mounted.current)setCustomError('无法核对上级格位库存状态，暂不可在其下创建子格。');
     return;
    }
   }
   if(entries&&entries.some(x=>Number(x.quantity)>0)){
    setCustomError('该格位已有库存，请先移走库存再在其下建子分隔，或改选柜体容器。');
    return;
   }
  }
  onMixConfirmedChange?.(false);
  onChange({
   kind:'new',
   parentId:parent.id,
   parentName:parent.name,
   parentStructural:Boolean(parent.structural),
   name:trimmed,
   displayPath:`${pathOf(parent.id)} / ${trimmed}`
  });
  setCustomOpen(false);
 }

 const cellTone=useCallback((lid:string)=>{
  if(!Object.hasOwn(slotItems,lid))return 'unknown' as const;
  const info=summarizeSlotMix(slotItems[lid],currentPartId);
  if(info.empty)return 'empty' as const;
  if(info.samePartOnly)return 'occupied' as const;
  return 'other' as const;
 },[currentPartId,slotItems]);

 const cellMeta=useCallback((lid:string)=>{
  if(!Object.hasOwn(slotItems,lid))return '…';
  const info=summarizeSlotMix(slotItems[lid],currentPartId);
  if(info.empty)return '空闲';
  if(info.samePartOnly)return '同元件';
  return info.otherEntries.length>1?`已占·${info.otherEntries.length}`:'已占';
 },[currentPartId,slotItems]);

 const liveOccupancy=useMemo(()=>Object.fromEntries(Object.entries(slotItems).map(([k,items])=>[k,items.some(x=>Number(x.quantity)>0)])),[slotItems]);
 const selectedExistingId=value?.kind==='existing'?value.locationId:'';

 const legendItems=useMemo(()=>[
  {stock:'empty',label:'空闲'},
  ...(currentPartId?[{stock:'occupied',label:'同元件'}]:[]),
  {stock:'other',label:currentPartId?'已占(可混放)':'已占'},
  ...(allowCreateNew?[{stock:'missing',label:'未建(点选新建)'}]:[]),
  {stock:'assigned',label:'已选'}
 ],[allowCreateNew,currentPartId]);

 const selectedMix=useMemo(()=>{
  if(value?.kind!=='existing')return null;
  const items=slotItems[value.locationId];
  if(!items)return null;
  return summarizeSlotMix(items,currentPartId);
 },[currentPartId,slotItems,value]);

 useEffect(()=>{
  requiresMixRef.current?.(Boolean(value?.kind==='existing'&&selectedMix&&selectedMix.otherEntries.length>0));
 },[selectedMix,value?.kind]);

 const renderPartLabel=(entry:SlotStockEntry)=>{
  const info=partNames?.[entry.partId];
  const base=info?info.name:`Part ${entry.partId}`;
  const ipn=info?.ipn?` (${info.ipn})`:'';
  return `${base}${ipn} × ${entry.quantity} 件`;
 };

 return <div className="space-y-3 min-w-0" aria-label={label}>
  <div className="studio-inset space-y-2.5">
   <div className="flex flex-wrap items-center justify-between gap-2">
    <span className="text-xs font-medium text-muted inline-flex items-center gap-1.5">
     {scanBusy&&<Refresh className="studio-spin"/>}
     {scanBusy?'同步格位…':allowCreateNew?'点选格位（支持混放或点未建格新建）':'点选目标柜格'}
    </span>
    <div className="flex flex-wrap gap-1.5">
     {inferredCabinets.cabinets.map(c=><Button key={c.rootId} type="button" size="sm" variant={!showStandalone&&activeCabinet?.rootId===c.rootId?'primary':'secondary'} onClick={()=>{setCabinetId(c.rootId);setCustomOpen(false)}}>{c.title}</Button>)}
     {inferredCabinets.standalone.length>0&&<Button type="button" size="sm" variant={showStandalone?'primary':'secondary'} onClick={()=>{setCabinetId('__standalone__');setCustomOpen(false)}}>其他库位（{inferredCabinets.standalone.length}）</Button>}
    </div>
   </div>

   {showStandalone||!activeCabinet
    ?<div className="flex flex-wrap gap-1.5">
     {inferredCabinets.standalone.filter(l=>l.id!==excludeLocationId).map(l=>{
      const entries=slotItems[l.id];
      const mix=entries?summarizeSlotMix(entries,currentPartId):null;
      const suffix=mix?.samePartOnly?' · 同元件':mix&&mix.otherEntries.length>0?' · 已占':mix?.empty?' · 空闲':'';
      return <Button key={l.id} type="button" size="sm" variant={selectedExistingId===l.id?'primary':'secondary'} onClick={()=>void selectExisting(l.id)}>{l.name}{suffix}</Button>;
     })}
    </div>
    :<>
     <CabinetMatrix
      key={activeCabinet.rootId}
      cabinet={activeCabinet.cabinet}
      names={activeCabinet.names}
      showZoom={!compact}
      confirmSubcompartment
      liveOccupancy={liveOccupancy}
      occupied={()=>false}
      stockLabels={{occupied:'同元件',empty:'空闲'}}
      cellTone={cellTone}
      cellMeta={cellMeta}
      legendItems={legendItems}
      extraRows={extraForActive.rows}
      extraCols={extraForActive.cols}
      onSelectMissing={allowCreateNew?(r,c)=>selectNewCoord(activeCabinet,r,c):undefined}
      pendingMissingCoord={value?.kind==='new'&&value.parentId===activeCabinet.rootId?value.name:null}
      selection={lid=>lid===selectedExistingId?'assigned':lid===excludeLocationId?'blocked':'available'}
      onSelect={lid=>void selectExisting(lid)}
     />
     {activeCabinet.extras.length>0&&<div className="flex flex-wrap gap-1.5">
      {activeCabinet.extras.filter(x=>x.id!==excludeLocationId).map(x=>{
       const entries=slotItems[x.id];
       const mix=entries?summarizeSlotMix(entries,currentPartId):null;
       const suffix=mix?.samePartOnly?' · 同元件':mix&&mix.otherEntries.length>0?' · 已占':'';
       return <Button key={x.id} type="button" size="sm" variant={selectedExistingId===x.id?'primary':'secondary'} onClick={()=>void selectExisting(x.id)}>{x.name}{suffix}</Button>;
      })}
     </div>}
    </>}

   {allowCreateNew&&<div className="flex flex-wrap items-center gap-2 pt-1 border-t border-line">
    {canExpandRow&&<Button type="button" size="sm" variant="ghost" onClick={()=>setExtraDims(p=>({...p,[activeCabinet!.rootId]:{rows:(p[activeCabinet!.rootId]?.rows??0)+1,cols:p[activeCabinet!.rootId]?.cols??0}}))}>+ 扩展一行</Button>}
    {canExpandCol&&<Button type="button" size="sm" variant="ghost" onClick={()=>setExtraDims(p=>({...p,[activeCabinet!.rootId]:{rows:p[activeCabinet!.rootId]?.rows??0,cols:(p[activeCabinet!.rootId]?.cols??0)+1}}))}>+ 扩展一列</Button>}
    <Button type="button" size="sm" variant="ghost" onClick={()=>customOpen?setCustomOpen(false):openCustomCreator()}>+ 自定义格位</Button>
   </div>}

   {allowCreateNew&&customOpen&&<div className="rounded-lg border border-line bg-paper p-3 space-y-2.5">
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
     <label className="block text-xs min-w-0">上级容器 / 空余抽屉<select aria-label="新格位上级" value={customParentId} onChange={e=>{setCustomParentId(e.target.value);setCustomError('')}}>{customParentChoices.map(l=><option key={l.id} value={l.id}>{pathOf(l.id)}{l.structural?'':'（空叶格）'}</option>)}</select></label>
     <label className="block text-xs min-w-0">新格位名称<input aria-label="新格位名称" placeholder="例如 6-1 或 L1" value={customName} onChange={e=>{setCustomName(e.target.value);setCustomError('')}}/></label>
    </div>
    {customError&&<p role="alert" className="text-xs text-danger">{customError}</p>}
    <div className="flex flex-wrap gap-2 justify-end">
     <Button type="button" size="sm" variant="secondary" onClick={()=>setCustomOpen(false)}>取消</Button>
     <Button type="button" size="sm" onClick={()=>void confirmCustomSlot()}>确定选用</Button>
    </div>
   </div>}
  </div>

  {pickError&&<p role="alert" className="text-xs text-danger">{pickError}</p>}

  {value?.kind==='new'&&<div className="studio-callout" data-tone="ok">
   <strong className="block text-ink">待新建库位：{value.displayPath}</strong>
   <span>确认执行后将先创建该库位，再自动完成后续存放。</span>
  </div>}

  {value?.kind==='existing'&&selectedMix&&!selectedMix.empty&&selectedMix.otherEntries.length>0&&<div className="studio-callout space-y-2" data-tone="warn">
   <div>
    <strong className="block text-ink">该格现有元件：{selectedMix.otherEntries.map(renderPartLabel).join('；')}</strong>
    <span>移入 / 放入后该格将同时存放多种元件（保留各自库存条目）。</span>
   </div>
   <div className="flex flex-wrap items-center justify-between gap-2">
    <label className="flex items-center gap-2 min-h-9 text-xs font-medium text-ink cursor-pointer">
     <input type="checkbox" checked={mixConfirmed} onChange={e=>onMixConfirmedChange?.(e.target.checked)}/>确认与该格现有元件混放
    </label>
    {onInspectOccupied&&<Button type="button" size="sm" variant="secondary" onClick={()=>onInspectOccupied(value.locationId)}>关联为该格已有元件</Button>}
   </div>
  </div>}

  {value?.kind==='existing'&&selectedMix?.samePartOnly&&<div className="studio-callout" data-tone="ok">
   <strong className="block text-ink">目标格已有同元件库存：{selectedMix.allEntries.map(renderPartLabel).join('；')}</strong>
   <span>将按标准方式保留原有库存条目与批次记录。</span>
  </div>}
 </div>;
}
