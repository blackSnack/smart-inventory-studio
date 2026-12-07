import type {ReactNode} from 'react';
import {CabinetMatrix} from './cabinet-matrix';
import {Refresh} from './icons';
import type {InferredLiveCabinet,InferredWarehouseView} from './infer-live-cabinets';
import {Button} from './ui';
import {WarehouseSlotPicker,type PartNameInfo,type SlotPickTarget,type SlotSnapshot,type SlotStockEntry} from './warehouse-slot-picker';
import type {LocationSummary} from '../../src/inventory-provider';

type Row=Record<string,unknown>;
const rowId=(r:Row)=>String(r.pk);

export function NativeTransferSection({
 busy,
 focusedTransfer,
 locationId,
 stockId,
 targetId,
 quantity,
 split,
 stocks,
 storageLeaves,
 slotPickerLocations,
 inferredCabinets,
 transferSrcCab,
 transferSrcStandalone,
 transferSelectedStock,
 transferSelectedPartId,
 showTransferSourcePicker,
 transferStockLoading,
 transferTarget,
 transferMixConfirmed,
 knownOccupancy,
 knownSlotItems,
 partNames,
 slotResetKey,
 readSlotStock,
 fallbackLoadSlotStock,
 readCabinetStock,
 onSlotItemsUpdate,
 partDisplay,
 locationLabel,
 locationPathById,
 renderSelect,
 renderInput,
 onSetField,
 onLoadTransferStocks,
 onToggleSourcePicker,
 onSelectSourceCab,
 onSelectStockRow,
 onSelectTransferTarget,
 onMixConfirmedChange,
 onRequiresMixChange,
}:{
 busy:boolean;
 focusedTransfer:boolean;
 locationId:string;
 stockId:string;
 targetId:string;
 quantity:string;
 split:string;
 stocks:Row[];
 storageLeaves:Row[];
 slotPickerLocations:LocationSummary[];
 inferredCabinets:InferredWarehouseView;
 transferSrcCab:InferredLiveCabinet|null;
 transferSrcStandalone:boolean;
 transferSelectedStock:Row|undefined;
 transferSelectedPartId:string;
 showTransferSourcePicker:boolean;
 transferStockLoading:boolean;
 transferTarget:SlotPickTarget|null;
 transferMixConfirmed:boolean;
 knownOccupancy?:Record<string,boolean>;
 knownSlotItems?:Record<string,SlotStockEntry[]>;
 partNames?:Record<string,PartNameInfo>;
 slotResetKey:number;
 readSlotStock?:(locationId:string,signal?:AbortSignal)=>Promise<SlotSnapshot>;
 fallbackLoadSlotStock:(locationId:string)=>Promise<Array<{partId:string;quantity:string}>>;
 readCabinetStock?:(rootId:string,signal?:AbortSignal)=>Promise<ReadonlyArray<{locationId:string;partId:string;quantity:string}>|null>;
 onSlotItemsUpdate?:(patch:Record<string,SlotStockEntry[]>)=>void;
 partDisplay:(partId:string)=>string;
 locationLabel:(r:Row)=>string;
 locationPathById:(locId:string)=>string;
 renderSelect:(key:string,label:string,rows:Row[],empty?:string)=>ReactNode;
 renderInput:(key:string,label:string,type?:string)=>ReactNode;
 onSetField:(key:string,value:string)=>void;
 onLoadTransferStocks:(locId:string)=>void;
 onToggleSourcePicker:()=>void;
 onSelectSourceCab:(id:string)=>void;
 onSelectStockRow:(row:Row)=>void;
 onSelectTransferTarget:(slot:SlotPickTarget|null)=>void;
 onMixConfirmedChange:(checked:boolean)=>void;
 onRequiresMixChange:(required:boolean)=>void;
}){
 const sourceLoc=storageLeaves.find(r=>rowId(r)===locationId);
 const targetLoc=storageLeaves.find(r=>rowId(r)===targetId);
 const selectedStock=transferSelectedStock;
 const stockQtyNum=selectedStock?Number(selectedStock.quantity):0;
 const qtyNum=Number(quantity);
 const isPartial=Number.isFinite(stockQtyNum)&&stockQtyNum>0&&Number.isFinite(qtyNum)&&qtyNum>0&&qtyNum<stockQtyNum;

 if(!focusedTransfer){
  return <div className="space-y-4">
   {renderSelect('locationId','来源库位',storageLeaves)}
   <div className="studio-action-bar"><Button type="button" variant="secondary" disabled={busy||!locationId} onClick={()=>onLoadTransferStocks(locationId)}>读取库存条目</Button></div>
   <label className="block min-w-0">库存条目<select aria-label="库存条目" disabled={busy} value={stockId} onChange={e=>onSetField('stockId',e.target.value)}><option value="">{transferStockLoading?'正在读取库存条目…':'请选择'}</option>{stocks.map(r=><option key={rowId(r)} value={rowId(r)}>{partDisplay(String(r.part))} · {String(r.quantity)} 件 · {String(r.batch??'无批次')} (#{rowId(r)})</option>)}</select></label>
   {renderSelect('targetId','目标库位',storageLeaves.filter(r=>rowId(r)!==locationId))}
   {renderInput('quantity','转移数量')}
   <label className="flex gap-2.5 min-h-10 items-center text-sm cursor-pointer"><input type="checkbox" disabled={busy} checked={split==='true'} onChange={e=>onSetField('split',String(e.target.checked))}/>确认部分库存拆分（非序列化库存）</label>
  </div>;
 }

 const sourcePartTitle=selectedStock?partDisplay(String(selectedStock.part)):'待读取元件';
 const targetSummaryText=transferTarget?(transferTarget.kind==='new'?`待新建：${transferTarget.displayPath}`:transferTarget.displayPath):(targetLoc?locationLabel(targetLoc):'请在下方点选目标格');

 return <div className="space-y-5">
  <div className="studio-transfer-route" aria-label="移库路径预览">
   <div className="min-w-0">
    <div className="flex items-center gap-2">
     <span className="text-xs text-muted">来源：{sourceLoc?locationPathById(rowId(sourceLoc)):'待选择来源'}</span>
     <button type="button" className="text-xs text-primary hover:underline" disabled={busy} onClick={onToggleSourcePicker}>{showTransferSourcePicker?'收起切换':'更换来源'}</button>
    </div>
    <strong className="block text-sm truncate mt-0.5">{sourcePartTitle}</strong>
    <span className="block text-xs text-muted truncate">{selectedStock?`库存 #${rowId(selectedStock)} · 现有 ${String(selectedStock.quantity)} 件${selectedStock.batch?` · 批次 ${String(selectedStock.batch)}`:''}`:(transferStockLoading?'正在读取库存…':'请选择库存条目')}</span>
   </div>
   <div className="justify-self-start sm:justify-self-center">
    <span className="studio-status-pill" data-tone={isPartial?'warn':'ok'}>
     <span className="studio-status-dot"/>
     {quantity.trim()?`${quantity.trim()} 件 · ${isPartial?'部分拆分':'整条移库'}`:'待填数量'}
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
     {inferredCabinets.cabinets.map(c=><Button key={c.rootId} type="button" size="sm" variant={!transferSrcStandalone&&transferSrcCab?.rootId===c.rootId?'primary':'secondary'} onClick={()=>onSelectSourceCab(c.rootId)}>{c.title}</Button>)}
     {inferredCabinets.standalone.length>0&&<Button type="button" size="sm" variant={transferSrcStandalone?'primary':'secondary'} onClick={()=>onSelectSourceCab('__standalone__')}>其他库位（{inferredCabinets.standalone.length}）</Button>}
    </div>
   </div>
   {transferSrcStandalone
    ?<div className="flex flex-wrap gap-1.5">{inferredCabinets.standalone.map(l=><Button key={l.id} type="button" size="sm" disabled={knownOccupancy?.[l.id]===false} variant={locationId===l.id?'primary':'secondary'} onClick={()=>{onSetField('locationId',l.id);onToggleSourcePicker()}}>{l.name}</Button>)}</div>
    :transferSrcCab&&<CabinetMatrix key={'src-'+transferSrcCab.rootId} cabinet={transferSrcCab.cabinet} names={transferSrcCab.names} showZoom={false} confirmSubcompartment liveOccupancy={knownOccupancy} occupied={()=>false} stockLabels={{occupied:'有库存',empty:'空闲'}} selection={lid=>lid===locationId?'assigned':knownOccupancy?.[lid]===false?'blocked':'available'} onSelect={lid=>{onSetField('locationId',lid);onToggleSourcePicker()}}/>}
  </section>}

  {(stocks.length>1||(transferStockLoading&&stocks.length===0)||(!transferStockLoading&&locationId&&stocks.length===0))&&<section className="space-y-2" aria-label="来源库存条目">
   {stocks.length>1&&<>
    <div className="flex items-center justify-between gap-2">
     <h3 className="text-xs font-semibold text-muted">当前格有 {stocks.length} 条库存，请选择要移动的一条</h3>
     <Button type="button" size="sm" variant="ghost" disabled={busy||!locationId} onClick={()=>onLoadTransferStocks(locationId)}><Refresh/>刷新</Button>
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
     {stocks.map(r=>{const active=stockId===rowId(r);return <button key={rowId(r)} type="button" disabled={busy} onClick={()=>onSelectStockRow(r)} className={'text-left rounded-lg border px-3 py-2 transition-colors '+(active?'border-primary bg-primary-surface':'border-line bg-canvas hover:border-control')}>
      <div className="flex items-center justify-between gap-2">
       <strong className="text-sm">{partDisplay(String(r.part))}</strong>
       <span className="studio-status-pill" data-tone={active?'ok':'neutral'}>{String(r.quantity)} 件</span>
      </div>
      <span className="block text-xs text-muted mt-0.5">库存 #{rowId(r)} · {r.batch?`批次 ${String(r.batch)}`:'无批次'}</span>
     </button>})}
    </div>
   </>}
   {!transferStockLoading&&locationId&&stocks.length===0&&<p className="studio-callout">当前来源库位暂无可移动库存，可点击右上角「更换来源」切换其他格位。</p>}
  </section>}

  <section className="space-y-3" aria-label="目标库位与数量">
   <h3 className="text-sm font-semibold">选择目标格位</h3>
   <WarehouseSlotPicker
    inferredCabinets={inferredCabinets}
    locations={slotPickerLocations}
    value={transferTarget}
    onChange={onSelectTransferTarget}
    currentPartId={transferSelectedPartId}
    excludeLocationId={locationId}
    allowCreateNew
    readSlotStock={readSlotStock}
    fallbackLoadStock={fallbackLoadSlotStock}
    readCabinetStock={readCabinetStock}
    knownOccupancy={knownOccupancy}
    knownSlotItems={knownSlotItems}
    onSlotItemsUpdate={onSlotItemsUpdate}
    partNames={partNames}
    mixConfirmed={transferMixConfirmed}
    onMixConfirmedChange={onMixConfirmedChange}
    onRequiresMixChange={onRequiresMixChange}
    resetKey={slotResetKey}
   />
   <div className="flex flex-wrap items-end gap-2 pt-1">
    <div className="flex-1 min-w-[140px]">{renderInput('quantity','转移数量')}</div>
    {selectedStock&&stockQtyNum>0&&<div className="flex flex-wrap gap-1.5 pb-1">
     <Button type="button" size="sm" variant={!isPartial&&quantity===String(selectedStock.quantity)?'primary':'secondary'} disabled={busy} onClick={()=>{onSetField('quantity',String(selectedStock.quantity));onSetField('split','false')}}>全部 ({String(selectedStock.quantity)})</Button>
     {stockQtyNum>1&&<Button type="button" size="sm" variant={isPartial&&qtyNum===Math.max(1,Math.floor(stockQtyNum/2))?'primary':'secondary'} disabled={busy} onClick={()=>{const half=Math.max(1,Math.floor(stockQtyNum/2));onSetField('quantity',String(half));onSetField('split','true')}}>对半 ({Math.max(1,Math.floor(stockQtyNum/2))})</Button>}
     {stockQtyNum>1&&<Button type="button" size="sm" variant={isPartial&&qtyNum===1?'primary':'secondary'} disabled={busy} onClick={()=>{onSetField('quantity','1');onSetField('split','true')}}>拆 1 件</Button>}
    </div>}
   </div>
   {isPartial&&<p className="text-xs text-warn">将从 {sourceLoc?locationPathById(rowId(sourceLoc)):'原格'} 拆分出 {qtyNum} 件，原格保留 {Number.isInteger(stockQtyNum-qtyNum)?stockQtyNum-qtyNum:Number((stockQtyNum-qtyNum).toFixed(4))} 件。</p>}
  </section>
 </div>;
}
