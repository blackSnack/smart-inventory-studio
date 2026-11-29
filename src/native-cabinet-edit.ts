import {sameCompartmentGeometry} from './storage-layout.js';
import type {CabinetLayout,ExistingLocation} from './cabinet-layout.js';
import type {CabinetMetadata} from './cabinet-metadata.js';
import {isRetiredLocationName} from './native-retired-location.js';
import type {NativeWorkInput} from './browser-native-workflow.js';
export type CabinetIntent='bind'|'expand'|'edit'|'number'|'settings';
export function preservedCabinetBindings(old:CabinetMetadata|null,next:CabinetLayout){
 const ids=new Map(next.cells.flatMap(c=>c.drawer.compartments.map(r=>[r.id,{cell:c,rect:r}] as const)));
 for(const cell of old?.layout.cells??[])for(const rect of cell.drawer.compartments){const found=ids.get(rect.id);if(found&&(found.cell.id!==cell.id||!sameCompartmentGeometry(cell.drawer,rect,found.cell.drawer,found.rect)))throw Error('existing compartment identity cannot change geometry')}
 return Object.fromEntries((old?.leafBindings??[]).filter(b=>ids.has(b.compartmentId)).map(b=>[b.compartmentId,b.locationId]));
}
export function assertPreservedCabinetBindings(old:CabinetMetadata|null,next:CabinetLayout,bindings:Record<string,string>){
 for(const [id,location] of Object.entries(preservedCabinetBindings(old,next)))if(bindings[id]!==location)throw Error('unchanged compartment binding must be preserved');
}
export function cabinetDraftBindings(old:CabinetMetadata|null,next:CabinetLayout,current:Record<string,string>){
 const kept=preservedCabinetBindings(old,next);
 return Object.fromEntries(next.cells.flatMap(c=>c.drawer.compartments.map(r=>[r.id,kept[r.id]??current[r.id]??(old?'@new':'')])));
}
export function cabinetAffectedLeaves(old:CabinetMetadata|null,next:CabinetLayout){
 const preserved=new Set(Object.values(preservedCabinetBindings(old,next)));
 return new Set((old?.leafBindings??[]).map(b=>b.locationId).filter(id=>!preserved.has(id)));
}
export type CabinetNumberingProof={operationId:string;locationId:string;parentId:string;from:string;to:string};
export function cabinetNumbering(old:CabinetMetadata,tree:ExistingLocation[],prefix:string,uid:()=>string){
 const p=prefix.trim();if(!p||p.length>80||/[\u0000-\u001f]/.test(p))throw Error('invalid cabinet prefix');
 const binding=new Map(old.leafBindings.map(b=>[b.compartmentId,b.locationId])),changes:{locationId:string;parentId:string;from:string;to:string}[]=[];
 const layout={...old.layout,cells:old.layout.cells.map(c=>{const name=p+'-L'+(c.layer+1)+'-R'+(c.row+1)+'-C'+(c.col+1);
  c.drawer.compartments.forEach((r,i)=>{const location=tree.find(x=>x.id===binding.get(r.id)),to=name+(c.drawer.compartments.length>1?'-S'+(i+1):'');
   if(!location?.parentId||location.structural||isRetiredLocationName(location.name)||to.length>128||isRetiredLocationName(to))throw Error('invalid numbering target');
   if(location.name!==to)changes.push({locationId:location.id,parentId:location.parentId,from:location.name,to});
  });return {...c,name}})};
 const targets=new Set<string>();for(const c of changes){const key=c.parentId+'/'+c.to.trim().toLowerCase();if(targets.has(key)||tree.some(l=>l.id!==c.locationId&&l.parentId===c.parentId&&l.name.trim().toLowerCase()===c.to.trim().toLowerCase()))throw Error('numbering conflicts with existing sibling');targets.add(key)}
 const proofs=changes.map(c=>({...c,operationId:uid()}));
 const operations:NativeWorkInput[]=proofs.map(c=>({id:c.operationId,kind:'operation',payload:{id:c.operationId,kind:'rename-location',payload:{locationId:c.locationId,expectedParentId:c.parentId,expectedName:c.from,name:c.to}}}));
 return {layout,changes,operations,proofs};
}
