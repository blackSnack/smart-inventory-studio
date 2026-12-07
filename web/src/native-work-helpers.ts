import type {PhotoDraft} from '../../src/ai-provider';
import type {NativeWorkInput} from '../../src/browser-native-workflow';
import type {PartSummary} from '../../src/inventory-provider';
import type {CabinetIntent} from '../../src/native-cabinet-edit';
import type {ApprovedPlan} from '../../src/operation-journal';
import type {SlotPickTarget} from './warehouse-slot-picker';

export type Kind='receipt'|'part'|'company'|'manufacturer-part'|'supplier-part'|'category'|'move-category'|'template'|'associate'|'location'|'new-cabinet'|'rename'|'transfer'|'batch-transfer'|'merge'|'layout'|'source'|'parameter';

export type BatchLocationSpec={
 parentId:string|null;
 parentName:string|null;
 parentStructural:boolean;
 name:string;
 description?:string;
 structural?:boolean;
};

export type NativeEntry={
 kind:Kind;
 cabinetIntent?:CabinetIntent;
 rootId?:string;
 part?:PartSummary;
 draft?:PhotoDraft;
 categoryId?:string;
 quantity?:number;
 receiveAfter?:boolean;
 sourceLocationId?:string;
 stockItemId?:string;
 targetSlot?:SlotPickTarget;
 initialBatchLocations?:BatchLocationSpec[];
 beforeCreate?:()=>Promise<void>;
 partialIdentity?:boolean;
};

export function enrichmentWork(plan:ApprovedPlan,parts:PartSummary[]):NativeWorkInput[]{
 return plan.operations.map(o=>{
  const p=o.payload,part=parts.find(x=>x.id===p.partId);
  if(!part?.ipn)throw Error('reviewed identity missing');
  if(o.kind==='set-part-source')return {id:o.id,kind:'enrichment',payload:{kind:'source',partId:part.id,ipn:part.ipn,url:p.url,comment:p.comment}};
  if(o.kind==='set-part-parameter')return {id:o.id,kind:'enrichment',payload:{kind:'parameter',partId:part.id,ipn:part.ipn,templateId:p.templateId,templateName:p.templateName,units:p.units,value:p.value,evidence:p.evidence},expectedBefore:p.before};
  throw Error('unsupported reviewed enrichment operation');
 });
}
