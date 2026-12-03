import {frontDimensions,type CabinetCell,type CabinetLayout} from '../../src/cabinet-layout';
import {isRetiredLocationName} from '../../src/native-retired-location';
import type {LocationSummary} from '../../src/inventory-provider';
import type {StoredCabinet} from '../../src/warehouse-state';

export interface InferredLiveCabinet{
 rootId:string;
 title:string;
 cabinet:StoredCabinet;
 names:Record<string,string>;
 leafIds:string[];
 extras:LocationSummary[];
}
export interface InferredWarehouseView{
 cabinets:InferredLiveCabinet[];
 standalone:LocationSummary[];
 activeLocations:LocationSummary[];
}

const ROW_COL=/^([1-9]\d?)-([1-9]\d?)$/;
const compareNames=(a:string,b:string)=>a.localeCompare(b,undefined,{numeric:true,sensitivity:'base'});

export function inferLiveCabinets(locations:LocationSummary[]):InferredWarehouseView{
 const activeLocations=locations.filter(l=>!isRetiredLocationName(l.name));
 const byId=new Map(activeLocations.map(l=>[l.id,l]));
 const childrenByParent=new Map<string|null,LocationSummary[]>();
 for(const loc of activeLocations){
  const parent=loc.parentId!==null&&byId.has(loc.parentId)?loc.parentId:null;
  const list=childrenByParent.get(parent)??[];
  list.push(loc);
  childrenByParent.set(parent,list);
 }
 const pathLabel=(id:string)=>{
  const parts:string[]=[];const seen=new Set<string>();
  let cur:string|null=id;
  while(cur&&!seen.has(cur)){
   seen.add(cur);
   const node=byId.get(cur);
   if(!node)break;
   parts.unshift(node.name);
   cur=node.parentId;
  }
  return parts.join(' / ');
 };

 const cabinets:InferredLiveCabinet[]=[];
 const coveredIds=new Set<string>();

 for(const container of activeLocations){
  const kids=childrenByParent.get(container.id)??[];
  if(kids.length<4)continue;
  const parsed:Array<{loc:LocationSummary;row:number;col:number}>=[];
  const seenCoord=new Set<string>();
  const extras:LocationSummary[]=[];
  let maxRow=0,maxCol=0;
  for(const kid of kids){
   const m=ROW_COL.exec(kid.name.trim());
   if(!m){extras.push(kid);continue}
   const row=Number(m[1]),col=Number(m[2]);
   if(row<1||row>50||col<1||col>50){extras.push(kid);continue}
   const key=row+':'+col;
   if(seenCoord.has(key)){extras.push(kid);continue}
   seenCoord.add(key);
   if(row>maxRow)maxRow=row;
   if(col>maxCol)maxCol=col;
   parsed.push({loc:kid,row,col});
  }
  if(parsed.length<4||maxRow*maxCol>2500)continue;

  coveredIds.add(container.id);
  for(const x of extras)coveredIds.add(x.id);

  const cells:CabinetCell[]=[];
  const leaves:Record<string,string>={};
  const names:Record<string,string>={};
  const leafIds:string[]=[];
  const rootId=container.id;
  const title=pathLabel(container.id);

  for(const {loc,row,col} of parsed.sort((a,b)=>a.row-b.row||a.col-b.col)){
   coveredIds.add(loc.id);
   const cellId=`${rootId}:0/${row-1}/${col-1}`;
   const subKids=(childrenByParent.get(loc.id)??[]).filter(k=>(childrenByParent.get(k.id)?.length??0)===0);
   if(subKids.length===0){
    const compId=cellId+':whole';
    leaves[compId]=loc.id;
    names[loc.id]=loc.name;
    leafIds.push(loc.id);
    cells.push({id:cellId,layer:0,row:row-1,col:col-1,name:loc.name,locationId:loc.id,drawer:{id:cellId,width:12,height:12,revision:0,compartments:[{id:compId,x:0,y:0,width:12,height:12}]}});
   }else{
    const sorted=[...subKids].sort((a,b)=>compareNames(a.name,b.name));
    for(const s of sorted)coveredIds.add(s.id);
    if(sorted.length===1){
     const s=sorted[0];
     const compId=cellId+':whole';
     leaves[compId]=s.id;
     names[s.id]=`${loc.name} / ${s.name}`;
     leafIds.push(s.id);
     cells.push({id:cellId,layer:0,row:row-1,col:col-1,name:loc.name,locationId:s.id,drawer:{id:cellId,width:12,height:12,revision:0,compartments:[{id:compId,x:0,y:0,width:12,height:12}]}});
    }else{
     const width=sorted.length;
     const compartments=sorted.map((s,idx)=>{
      const compId=`${cellId}:sub:${idx}`;
      leaves[compId]=s.id;
      names[s.id]=`${loc.name} / ${s.name}`;
      leafIds.push(s.id);
      return {id:compId,x:idx,y:0,width:1,height:12};
     });
     cells.push({id:cellId,layer:0,row:row-1,col:col-1,name:loc.name,locationId:null,drawer:{id:cellId,width,height:12,revision:0,compartments}});
    }
   }
  }

  for(const e of extras)names[e.id]=e.name;
  const layout:CabinetLayout={schemaVersion:1,id:rootId,name:title,revision:0,dimensions:frontDimensions(maxRow,maxCol),cells};
  cabinets.push({rootId,title,cabinet:{layout,leaves},names,leafIds,extras});
 }

 const standalone=activeLocations.filter(l=>!coveredIds.has(l.id)&&!l.structural&&(childrenByParent.get(l.id)?.length??0)===0);
 return {cabinets,standalone,activeLocations};
}
