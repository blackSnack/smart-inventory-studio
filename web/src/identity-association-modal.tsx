import {useEffect,useMemo,useRef,useState} from 'react';
import {Button,Modal} from './ui';
import {Check,Info} from './icons';
import type {PhotoDraft} from '../../src/ai-provider';
import type {Catalog} from '../../src/catalog';
import {buildIdentityComparison,syncDraftWithSlotPart,type IdentityComparisonRow,type IdentitySyncChoice,type SlotPartOption} from '../../src/identity-sync';

export function IdentityAssociationModal({open,loading,error,locationPath,draft,catalog,slotParts,onClose,onConfirm}:{open:boolean;loading:boolean;error:string;locationPath:string;draft:PhotoDraft;catalog:Catalog;slotParts:SlotPartOption[];onClose:()=>void;onConfirm:(choice:IdentitySyncChoice,slot:SlotPartOption,syncedDraft:PhotoDraft,diffRows:IdentityComparisonRow[])=>void}){
 const [selectedPartId,setSelectedPartId]=useState('');
 const [choice,setChoice]=useState<IdentitySyncChoice>('incoming');
 const [infoOpen,setInfoOpen]=useState(false);
 const infoRef=useRef<HTMLDivElement>(null);

 useEffect(()=>{
  if(!open)return;
  setSelectedPartId(slotParts[0]?.record.id??'');
  const hasIncoming=Boolean(draft.mpn?.trim()||draft.sku?.trim()||draft.name?.trim());
  setChoice(hasIncoming?'incoming':'slot');
  setInfoOpen(false);
 },[open,slotParts,draft.mpn,draft.sku,draft.name]);

 useEffect(()=>{
  if(!infoOpen)return;
  const onDown=(e:MouseEvent)=>{if(infoRef.current&&!infoRef.current.contains(e.target as Node))setInfoOpen(false)};
  const onKey=(e:KeyboardEvent)=>{if(e.key==='Escape')setInfoOpen(false)};
  document.addEventListener('mousedown',onDown);
  document.addEventListener('keydown',onKey);
  return()=>{document.removeEventListener('mousedown',onDown);document.removeEventListener('keydown',onKey)};
 },[infoOpen]);

 const selectedSlot=slotParts.find(p=>p.record.id===selectedPartId)??slotParts[0]??null;
 const diffRows=useMemo(()=>selectedSlot?buildIdentityComparison(draft,selectedSlot.record,catalog):[],[draft,selectedSlot,catalog]);
 const diffCount=useMemo(()=>diffRows.filter(r=>r.different).length,[diffRows]);

 const renderRows=(side:IdentitySyncChoice)=><dl className="divide-y divide-line text-xs">
  {diffRows.map(row=>{
   const val=side==='incoming'?row.incomingValue:row.slotValue;
   return <div key={row.key} data-diff={row.different||undefined} className="studio-diff-row">
    <dt className="text-muted truncate">{row.label}</dt>
    <dd className="break-words text-right font-medium">{val}</dd>
   </div>;
  })}
 </dl>;

 return <Modal presentation="workspace" loading={loading} open={open} title="确认库位单品关联" description="对比待入库元件与库位既有元件，选择要保留的参数标准。" onClose={onClose} footer={<div className="flex items-center justify-end gap-2"><Button variant="secondary" onClick={onClose}>取消</Button><Button disabled={loading||!!error||!selectedSlot} onClick={()=>{if(selectedSlot)onConfirm(choice,selectedSlot,syncDraftWithSlotPart(draft,selectedSlot.record,choice,catalog),diffRows)}}><Check/>确认关联</Button></div>}>
  <div className="space-y-3">
   <div ref={infoRef} className="relative flex flex-wrap items-center justify-between gap-2">
    <div className="flex items-center gap-1.5 min-w-0">
     <span className="text-sm font-medium truncate">库位：{locationPath}</span>
     <button type="button" aria-label="查看库位单品规则说明" aria-expanded={infoOpen} className="inline-flex items-center justify-center w-7 h-7 rounded-full text-muted hover:bg-sage hover:text-ink shrink-0" onClick={()=>setInfoOpen(v=>!v)}><Info/></button>
    </div>
    {infoOpen&&<div role="tooltip" className="studio-tooltip">关联用于将当前待入库元件与库位中已有元件合并为同一物料身份。选中「待入库元件」将把既有元件同步为此参数；选中「库位既有元件」将用既有参数覆盖当前草稿。若确认是不同种元件需同格混放，请取消并在库位选择区勾选混放确认，或改选空闲格。</div>}
    {!loading&&!error&&selectedSlot&&<span className={diffCount>0?'text-xs font-medium text-danger':'text-xs text-success'}>{diffCount>0?`发现 ${diffCount} 处参数差异（已标红）`:'两边参数完全一致'}</span>}
   </div>

   <span role="status" className="sr-only">{loading?'正在读取该库位既有元件资料与参数…':''}</span>
   {loading&&<div className="grid grid-cols-1 md:grid-cols-2 gap-3" aria-hidden="true"><div className="studio-skeleton h-48 w-full"/><div className="studio-skeleton h-48 w-full"/></div>}
   {error&&<p role="alert" className="text-sm text-warn">{error}</p>}

   {!loading&&!error&&selectedSlot&&<>
    {slotParts.length>1&&<label className="block text-sm font-medium">
     选择该库位既有元件（共 {slotParts.length} 项）
     <select value={selectedSlot.record.id} onChange={e=>setSelectedPartId(e.target.value)}>
      {slotParts.map(p=><option key={p.record.id} value={p.record.id}>{p.record.name}{p.record.ipn?` (${p.record.ipn})`:''} · {p.quantityInSlot} 件</option>)}
     </select>
    </label>}

    <div role="radiogroup" aria-label="选择要保留的元件身份与参数卡片" className="grid grid-cols-1 md:grid-cols-2 gap-3">
     <button type="button" role="radio" aria-checked={choice==='incoming'} data-selected={choice==='incoming'} className="studio-compare-card text-left" onClick={()=>setChoice('incoming')}>
      <div className="flex items-start justify-between gap-2 pb-2 border-b border-line">
       <div className="min-w-0">
        <strong className="block text-sm">待入库元件（当前识别/编辑）</strong>
        <span className="block text-xs text-muted">选择此项 → 将既有元件参数同步为此卡片</span>
       </div>
       <span aria-hidden="true" className="studio-card-check" data-checked={choice==='incoming'}><Check/></span>
      </div>
      {renderRows('incoming')}
     </button>

     <button type="button" role="radio" aria-checked={choice==='slot'} data-selected={choice==='slot'} className="studio-compare-card text-left" onClick={()=>setChoice('slot')}>
      <div className="flex items-start justify-between gap-2 pb-2 border-b border-line">
       <div className="min-w-0">
        <strong className="block text-sm">库位既有元件 · 现存 {selectedSlot.quantityInSlot} 件</strong>
        <span className="block text-xs text-muted">选择此项 → 将当前入库参数替换为既有卡片</span>
       </div>
       <span aria-hidden="true" className="studio-card-check" data-checked={choice==='slot'}><Check/></span>
      </div>
      {renderRows('slot')}
     </button>
    </div>
   </>}
  </div>
 </Modal>;
}
