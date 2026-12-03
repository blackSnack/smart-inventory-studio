import {useEffect,useMemo,useState} from 'react';
import {Button,Modal} from './ui';
import {Check,Info} from './icons';
import type {PhotoDraft} from '../../src/ai-provider';
import type {Catalog} from '../../src/catalog';
import {buildIdentityComparison,syncDraftWithSlotPart,type IdentityComparisonRow,type IdentitySyncChoice,type SlotPartOption} from '../../src/identity-sync';

export function IdentityAssociationModal({open,loading,error,locationPath,draft,catalog,slotParts,canWrite=false,onClose,onConfirm}:{open:boolean;loading:boolean;error:string;locationPath:string;draft:PhotoDraft;catalog:Catalog;slotParts:SlotPartOption[];canWrite?:boolean;onClose:()=>void;onConfirm:(choice:IdentitySyncChoice,slot:SlotPartOption,syncedDraft:PhotoDraft,diffRows:IdentityComparisonRow[])=>void}){
 const [selectedPartId,setSelectedPartId]=useState('');
 const [choice,setChoice]=useState<IdentitySyncChoice>('incoming');
 const [infoOpen,setInfoOpen]=useState(false);

 useEffect(()=>{
  if(!open)return;
  setSelectedPartId(slotParts[0]?.record.id??'');
  const hasIncoming=Boolean(draft.mpn?.trim()||draft.sku?.trim()||draft.name?.trim());
  setChoice(hasIncoming?'incoming':'slot');
  setInfoOpen(false);
 },[open,slotParts,draft.mpn,draft.sku,draft.name]);

 const selectedSlot=slotParts.find(p=>p.record.id===selectedPartId)??slotParts[0]??null;
 const diffRows=useMemo(()=>selectedSlot?buildIdentityComparison(draft,selectedSlot.record,catalog):[],[draft,selectedSlot,catalog]);
 const diffCount=useMemo(()=>diffRows.filter(r=>r.different).length,[diffRows]);

 const confirmText=choice==='incoming'?'采用待入库参数并关联':'采用库位既有参数并关联';
 const syncHint=selectedSlot
  ?(choice==='incoming'
   ?(canWrite?`确认后将关联「${selectedSlot.record.name}」，并用待入库参数更新该既有元件（${diffCount} 处差异）`:`确认后将关联「${selectedSlot.record.name}」，并记录以待入库参数为准的更新（${diffCount} 处差异，待写入授权）`)
   :`确认后将关联「${selectedSlot.record.name}」，并以库位既有参数更新当前入库草稿（${diffCount} 处差异）`)
  :'';

 const renderRows=(side:IdentitySyncChoice)=><dl className="divide-y divide-line text-xs">
  {diffRows.map(row=>{
   const val=side==='incoming'?row.incomingValue:row.slotValue;
   return <div key={row.key} data-diff={row.different||undefined} className="studio-diff-row">
    <dt className="text-muted truncate">{row.label}</dt>
    <dd className="break-words text-right font-medium">{val}</dd>
   </div>;
  })}
 </dl>;

 return <Modal presentation="workspace" open={open} title="确认库位单品关联" description="对比待入库元件与库位既有元件，选择要保留的参数标准。" onClose={onClose} footer={<div className="flex flex-wrap items-center justify-between gap-3"><span className="text-xs text-muted min-w-0 flex-1">{syncHint}</span><div className="flex items-center gap-2 shrink-0"><Button variant="secondary" onClick={onClose}>取消</Button><Button disabled={loading||!!error||!selectedSlot} onClick={()=>{if(selectedSlot)onConfirm(choice,selectedSlot,syncDraftWithSlotPart(draft,selectedSlot.record,choice,catalog),diffRows)}}><Check/>{confirmText}</Button></div></div>}>
  <div className="space-y-3">
   <div className="flex flex-wrap items-center justify-between gap-2">
    <div className="flex items-center gap-1.5 min-w-0">
     <span className="text-sm font-medium truncate">库位：{locationPath}</span>
     <button type="button" aria-label="查看库位单品规则说明" aria-expanded={infoOpen} className="inline-flex items-center justify-center w-7 h-7 rounded-full text-muted hover:bg-sage hover:text-ink" onClick={()=>setInfoOpen(v=>!v)}><Info/></button>
    </div>
    {!loading&&!error&&selectedSlot&&<span className={diffCount>0?'text-xs font-medium text-danger':'text-xs text-success'}>{diffCount>0?`发现 ${diffCount} 处参数差异（已标红）`:'两边参数完全一致'}</span>}
   </div>

   {infoOpen&&<p role="note" className="text-xs text-muted bg-sage rounded-lg px-3 py-2 border border-line">一个格子仅允许存放同一种元件。请选中下方任一卡片作为最终保留标准：选「待入库元件」将同步修正既有元件参数；选「库位既有元件」将把当前草稿替换为既有参数；若非同一元件请点取消并改选空闲格。</p>}

   {loading&&<p role="status" className="text-sm text-muted py-4">正在读取该库位既有元件资料与参数…</p>}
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
