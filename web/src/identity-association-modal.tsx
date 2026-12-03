import {useEffect,useState} from 'react';
import {Button,Modal} from './ui';
import {Check} from './icons';
import type {PhotoDraft} from '../../src/ai-provider';
import type {Catalog} from '../../src/catalog';
import {syncDraftWithSlotPart,type IdentitySyncChoice,type SlotPartOption} from '../../src/identity-sync';

export function IdentityAssociationModal({open,loading,error,locationPath,draft,catalog,slotParts,onClose,onConfirm}:{open:boolean;loading:boolean;error:string;locationPath:string;draft:PhotoDraft;catalog:Catalog;slotParts:SlotPartOption[];onClose:()=>void;onConfirm:(choice:IdentitySyncChoice,slot:SlotPartOption,syncedDraft:PhotoDraft)=>void}){
 const [selectedPartId,setSelectedPartId]=useState('');
 const [activeTab,setActiveTab]=useState<IdentitySyncChoice>('incoming');

 useEffect(()=>{
  if(!open)return;
  setSelectedPartId(slotParts[0]?.record.id??'');
  const hasIncoming=Boolean(draft.mpn?.trim()||draft.sku?.trim()||draft.name?.trim());
  setActiveTab(hasIncoming?'incoming':'slot');
 },[open,slotParts,draft.mpn,draft.sku,draft.name]);

 const selectedSlot=slotParts.find(p=>p.record.id===selectedPartId)??slotParts[0]??null;
 const incomingParams=Object.entries(draft.parameters).filter(([,v])=>v!==null&&String(v).trim()!=='');
 const slotParams=(selectedSlot?.record.parameters??[]).filter(p=>p.value!==null&&String(p.value).trim()!=='');

 return <Modal open={open} title="确认库位单品身份关联" description="一个格子只允许存放同一种元件，请对比并选择要保留的身份与参数。" onClose={onClose} footer={<div className="grid grid-cols-2 gap-3"><Button variant="secondary" onClick={onClose}>取消（改选空闲格）</Button><Button disabled={loading||!!error||!selectedSlot} onClick={()=>{if(selectedSlot)onConfirm(activeTab,selectedSlot,syncDraftWithSlotPart(draft,selectedSlot.record,activeTab,catalog))}}><Check/>确认关联并同步</Button></div>}>
  <div className="space-y-4">
   <div role="status" className="studio-inset border border-line space-y-1">
    <p className="text-sm font-medium text-warn">一个格子只允许存放同一种元件</p>
    <p className="text-xs text-muted">库位「{locationPath}」已有库存，且与当前元件身份尚未确认一致。若确认是同一种元件，请选择下方要保留的身份与参数完成关联；否则请取消并改选空闲库位。</p>
   </div>

   {loading&&<p role="status" className="text-sm text-muted py-2">正在读取该库位既有元件资料与参数…</p>}
   {error&&<p role="alert" className="text-sm text-warn">{error}</p>}

   {!loading&&!error&&selectedSlot&&<>
    {slotParts.length>1&&<label className="block text-sm font-medium">
     选择该库位中的既有元件（共 {slotParts.length} 项）
     <select value={selectedSlot.record.id} onChange={e=>setSelectedPartId(e.target.value)}>
      {slotParts.map(p=><option key={p.record.id} value={p.record.id}>{p.record.name}{p.record.ipn?` (${p.record.ipn})`:''} · {p.quantityInSlot} 件</option>)}
     </select>
    </label>}

    <div role="tablist" aria-label="选择保留的身份与参数来源" className="studio-tabs">
     <button type="button" role="tab" aria-selected={activeTab==='incoming'} className="studio-tab" onClick={()=>setActiveTab('incoming')}>
      <span>识别 / 输入身份</span>
      {activeTab==='incoming'&&<span className="text-xs text-primary font-semibold">当前保留</span>}
     </button>
     <button type="button" role="tab" aria-selected={activeTab==='slot'} className="studio-tab" onClick={()=>setActiveTab('slot')}>
      <span>库位既有身份</span>
      {activeTab==='slot'&&<span className="text-xs text-primary font-semibold">当前保留</span>}
     </button>
    </div>

    {activeTab==='incoming'?<div role="tabpanel" className="studio-surface space-y-3" aria-label="识别或手动输入的身份卡片">
     <div className="flex flex-wrap items-center justify-between gap-2">
      <strong className="text-base break-words">{draft.name||draft.mpn||'未填写元件名称'}</strong>
      <span className="text-xs px-2 py-0.5 rounded bg-sage border border-line">待入库草稿</span>
     </div>
     <dl className="grid grid-cols-2 gap-2 text-xs">
      <div><dt className="text-muted">MPN / 型号</dt><dd className="font-medium break-all">{draft.mpn||'未填写'}</dd></div>
      <div><dt className="text-muted">制造商</dt><dd className="font-medium break-words">{draft.manufacturer||'未填写'}</dd></div>
      <div><dt className="text-muted">供应商</dt><dd className="font-medium break-words">{draft.supplier||'未填写'}</dd></div>
      <div><dt className="text-muted">SKU / 编号</dt><dd className="font-medium break-all">{draft.sku||'未填写'}</dd></div>
     </dl>
     {draft.description&&<p className="text-xs text-muted break-words pt-1 border-t border-line">{draft.description}</p>}
     {incomingParams.length>0?<dl className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-line text-xs">
      {incomingParams.map(([k,v])=><div key={k}><dt className="text-muted truncate">{catalog.fieldDefinitions[k]?.labelZh??k}</dt><dd className="font-medium break-words">{v}</dd></div>)}
     </dl>:<p className="text-xs text-muted pt-2 border-t border-line">暂无已提取参数</p>}
    </div>:<div role="tabpanel" className="studio-surface space-y-3" aria-label="库位既有元件身份卡片">
     <div className="flex flex-wrap items-center justify-between gap-2">
      <strong className="text-base break-words">{selectedSlot.record.name}</strong>
      <span className="text-xs px-2 py-0.5 rounded bg-sage border border-line">库位现存 {selectedSlot.quantityInSlot} 件</span>
     </div>
     <dl className="grid grid-cols-2 gap-2 text-xs">
      <div><dt className="text-muted">IPN / 编号</dt><dd className="font-medium break-all">{selectedSlot.record.ipn||selectedSlot.record.id}</dd></div>
      <div><dt className="text-muted">制造商 / 型号</dt><dd className="font-medium break-words">{selectedSlot.record.manufacturerParts[0]?`${selectedSlot.record.manufacturerParts[0].manufacturer} · ${selectedSlot.record.manufacturerParts[0].mpn}`:'未登记'}</dd></div>
      <div><dt className="text-muted">供应商 / SKU</dt><dd className="font-medium break-words">{selectedSlot.record.supplierParts[0]?`${selectedSlot.record.supplierParts[0].supplier} · ${selectedSlot.record.supplierParts[0].sku}`:'未登记'}</dd></div>
      <div><dt className="text-muted">参考链接</dt><dd className="font-medium">{selectedSlot.record.sources.length} 项</dd></div>
     </dl>
     {selectedSlot.record.description&&<p className="text-xs text-muted break-words pt-1 border-t border-line">{selectedSlot.record.description}</p>}
     {slotParams.length>0?<dl className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-line text-xs">
      {slotParams.map(p=><div key={p.templateId}><dt className="text-muted truncate">{p.template?.name??`模板 ${p.templateId}`}</dt><dd className="font-medium break-words">{p.value}{p.template?.unit?` ${p.template.unit}`:''}</dd></div>)}
     </dl>:<p className="text-xs text-muted pt-2 border-t border-line">该既有元件暂无登记参数</p>}
    </div>}
   </>}
  </div>
 </Modal>;
}
