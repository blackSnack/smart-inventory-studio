import {useEffect,useMemo,useState} from 'react';
import type {InferredWarehouseView} from './infer-live-cabinets';
import type {BatchLocationSpec} from './native-work-helpers';
import {Button} from './ui';

type Row=Record<string,unknown>;
const rowId=(r:Row)=>String(r.pk);
const rowName=(r:Row)=>String(r.name??r.IPN??r.pk);

type BuilderMode='missing'|'expand'|'custom';

function compareCoord(a:string,b:string){
 const [ar=0,ac=0]=a.split('-').map(Number);
 const [br=0,bc=0]=b.split('-').map(Number);
 return (ar-br)||(ac-bc)||a.localeCompare(b);
}

function formatCoordSummary(names:string[]){
 if(!names.length)return '请选择或输入格位';
 if(names.length<=6)return names.join('、');
 return `${names.slice(0,5).join('、')} … 共 ${names.length} 格`;
}

export function NativeSlotBuilder({
 inferredCabinets,
 locations,
 locationById,
 initialRootId,
 busy,
 locationPathById,
 onDraftChange,
}:{
 inferredCabinets:InferredWarehouseView;
 locations:Row[];
 locationById:Map<string,Row>;
 initialRootId:string;
 busy:boolean;
 locationPathById:(locId:string)=>string;
 onDraftChange:(specs:BatchLocationSpec[],summaryText:string)=>void;
}){
 const [cabinetId,setCabinetId]=useState(()=>{
  if(initialRootId&&inferredCabinets.cabinets.some(c=>c.rootId===initialRootId))return initialRootId;
  return inferredCabinets.cabinets[0]?.rootId??'';
 });
 const active=useMemo(
  ()=>inferredCabinets.cabinets.find(c=>c.rootId===cabinetId)??inferredCabinets.cabinets[0]??null,
  [inferredCabinets.cabinets,cabinetId]
 );

 const gridInfo=useMemo(()=>{
  if(!active)return {rows:0,cols:0,existingCoords:new Set<string>(),missingCoords:[] as string[],missingByRow:new Map<number,string[]>()};
  const {rows,cols}=active.cabinet.layout.dimensions;
  const existingCoords=new Set(active.cabinet.layout.cells.map(c=>`${c.row+1}-${c.col+1}`));
  const missingCoords:string[]=[];
  const missingByRow=new Map<number,string[]>();
  for(let r=1;r<=rows;r++){
   for(let c=1;c<=cols;c++){
    const coord=`${r}-${c}`;
    if(!existingCoords.has(coord)){
     missingCoords.push(coord);
     const list=missingByRow.get(r)??[];
     list.push(coord);
     missingByRow.set(r,list);
    }
   }
  }
  return {rows,cols,existingCoords,missingCoords,missingByRow};
 },[active]);

 const [mode,setMode]=useState<BuilderMode>(()=>gridInfo.missingCoords.length>0?'missing':'expand');
 const [selectedMissing,setSelectedMissing]=useState<string[]>(()=>(gridInfo.missingCoords.slice(0,10)));
 const [addRows,setAddRows]=useState(1);
 const [addCols,setAddCols]=useState(0);
 const [customParentId,setCustomParentId]=useState(()=>active?.rootId??initialRootId??'');
 const [customName,setCustomName]=useState('');
 const [customDesc,setCustomDesc]=useState('');

 useEffect(()=>{
  if(!active)return;
  if(gridInfo.missingCoords.length>0){
   const firstRow=gridInfo.missingByRow.keys().next().value;
   setSelectedMissing(firstRow!==undefined?(gridInfo.missingByRow.get(firstRow)??[]):[]);
   setMode('missing');
  }else{
   setSelectedMissing([]);
   setMode(prev=>prev==='missing'?'expand':prev);
  }
  setCustomParentId(active.rootId);
 },[active?.rootId]);

 const activeParentMeta=useMemo(()=>{
  if(!active)return {parentId:null as string|null,parentName:null as string|null,parentStructural:false};
  const rootRow=locationById.get(active.rootId);
  return {
   parentId:active.rootId,
   parentName:rootRow?rowName(rootRow):active.title,
   parentStructural:Boolean(rootRow?.structural),
  };
 },[active,locationById]);

 const expandCoords=useMemo(()=>{
  if(!active)return [] as string[];
  const out:string[]=[];
  const totalRows=gridInfo.rows+addRows,totalCols=gridInfo.cols+addCols;
  for(let r=1;r<=totalRows;r++){
   for(let c=1;c<=totalCols;c++){
    if(r<=gridInfo.rows&&c<=gridInfo.cols)continue;
    const coord=`${r}-${c}`;
    if(!gridInfo.existingCoords.has(coord))out.push(coord);
   }
  }
  return out;
 },[active,gridInfo,addRows,addCols]);

 const specs=useMemo<BatchLocationSpec[]>(()=>{
  if(mode==='missing'){
   if(!active)return [];
   return selectedMissing.map(coord=>({
    ...activeParentMeta,
    name:coord,
    description:'Studio warehouse compartment',
    structural:false,
   }));
  }
  if(mode==='expand'){
   if(!active)return [];
   return expandCoords.map(coord=>({
    ...activeParentMeta,
    name:coord,
    description:'Studio warehouse compartment',
    structural:false,
   }));
  }
  const trimmed=customName.trim();
  if(!trimmed)return [];
  const pRow=customParentId?locationById.get(customParentId):undefined;
  return [{
   parentId:customParentId||null,
   parentName:pRow?rowName(pRow):null,
   parentStructural:Boolean(pRow?.structural),
   name:trimmed,
   description:customDesc.trim()||'Studio warehouse compartment',
   structural:false,
  }];
 },[mode,active,activeParentMeta,selectedMissing,expandCoords,customName,customDesc,customParentId,locationById]);

 const summaryText=useMemo(()=>formatCoordSummary(specs.map(s=>s.name)),[specs]);

 useEffect(()=>{
  onDraftChange(specs,summaryText);
 },[specs,summaryText,onDraftChange]);

 const toggleCoord=(coord:string)=>{
  setSelectedMissing(prev=>(prev.includes(coord)?prev.filter(x=>x!==coord):[...prev,coord]).sort(compareCoord));
 };
 const toggleRow=(list:string[])=>{
  const allSelected=list.every(c=>selectedMissing.includes(c));
  setSelectedMissing(prev=>(allSelected?prev.filter(c=>!list.includes(c)):[...new Set([...prev,...list])]).sort(compareCoord));
 };

 const previewStartRow=Math.max(1,gridInfo.rows-1);
 const totalExpandRows=gridInfo.rows+addRows;
 const totalExpandCols=gridInfo.cols+addCols;
 const customParents=useMemo(()=>{
  const cabIds=new Set(inferredCabinets.cabinets.map(c=>c.rootId));
  return locations.filter(r=>r.structural===true||cabIds.has(rowId(r)));
 },[locations,inferredCabinets.cabinets]);

 return <div className="space-y-4">
  {active&&<div className="space-y-2">
   <div className="flex flex-wrap items-center justify-between gap-2">
    <div className="flex flex-wrap gap-1.5">
     {inferredCabinets.cabinets.map(c=><Button key={c.rootId} type="button" size="sm" disabled={busy} variant={active.rootId===c.rootId?'primary':'secondary'} onClick={()=>setCabinetId(c.rootId)}>{c.title}</Button>)}
    </div>
    <span className="text-xs text-muted tabular-nums">{gridInfo.rows}×{gridInfo.cols} · 已建 {gridInfo.existingCoords.size} · {gridInfo.missingCoords.length>0?`缺 ${gridInfo.missingCoords.length}`:'无空位'}</span>
   </div>
  </div>}

  <div className="studio-tabs" role="tablist" aria-label="格位扩展方式" style={{gridTemplateColumns:'repeat(3,minmax(0,1fr))'}}>
   <button type="button" role="tab" aria-selected={mode==='missing'} disabled={busy} className="studio-tab" onClick={()=>setMode('missing')}>补齐未建 ({gridInfo.missingCoords.length})</button>
   <button type="button" role="tab" aria-selected={mode==='expand'} disabled={busy} className="studio-tab" onClick={()=>setMode('expand')}>增行 / 增列</button>
   <button type="button" role="tab" aria-selected={mode==='custom'} disabled={busy} className="studio-tab" onClick={()=>setMode('custom')}>自定义格位</button>
  </div>

  {mode==='missing'&&active&&<div className="space-y-3">
   {gridInfo.missingCoords.length===0
    ?<p className="studio-callout">当前柜体 {gridInfo.rows}×{gridInfo.cols} 已全部初始化，可切换至「增行 / 增列」继续扩展。</p>
    :<>
     <div className="flex flex-wrap items-center gap-1.5">
      {[...gridInfo.missingByRow.entries()].map(([r,list])=>{
       const all=list.every(x=>selectedMissing.includes(x));
       return <Button key={r} type="button" size="sm" disabled={busy} variant={all?'primary':'secondary'} aria-pressed={all} onClick={()=>toggleRow(list)}>第 {r} 行 · 缺 {list.length} 格</Button>;
      })}
      {selectedMissing.length>0&&<Button type="button" size="sm" variant="ghost" disabled={busy} onClick={()=>setSelectedMissing([])}>清空</Button>}
     </div>
     <div className="studio-matrix-frame studio-matrix-scroll">
      <div className="studio-matrix grid gap-1.5" style={{gridTemplateColumns:`repeat(${gridInfo.cols},minmax(48px,1fr))`}}>
       {Array.from({length:gridInfo.rows*gridInfo.cols},(_,i)=>{
        const r=Math.floor(i/gridInfo.cols)+1,c=(i%gridInfo.cols)+1,coord=`${r}-${c}`;
        if(gridInfo.existingCoords.has(coord)){
         return <div key={coord} className="min-h-11 rounded-lg border border-line bg-canvas text-muted/60 text-xs flex flex-col items-center justify-center"><span>{coord}</span><small>已建</small></div>;
        }
        const picked=selectedMissing.includes(coord);
        return <button key={coord} type="button" disabled={busy} data-stock={picked?'pending-new':'missing'} aria-pressed={picked} className="min-h-11 rounded-lg border text-xs" onClick={()=>toggleCoord(coord)}>{coord}<small className="block">{picked?'待建 ✓':'未建'}</small></button>;
       })}
      </div>
     </div>
    </>}
  </div>}

  {mode==='expand'&&active&&<div className="space-y-3">
   <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
    <div className="studio-inset flex items-center justify-between gap-2">
     <div className="min-w-0">
      <strong className="block text-sm">追加新行</strong>
      <span className="text-xs text-muted">第 {gridInfo.rows+1} 行起</span>
     </div>
     <div className="flex items-center gap-1.5">
      <Button type="button" size="sm" variant="secondary" aria-label="减少追加行数" disabled={busy||addRows<=0} onClick={()=>setAddRows(n=>Math.max(0,n-1))}>−</Button>
      <span className="w-7 text-center font-semibold tabular-nums">{addRows}</span>
      <Button type="button" size="sm" variant="secondary" aria-label="增加追加行数" disabled={busy||addRows>=5} onClick={()=>setAddRows(n=>Math.min(5,n+1))}>+</Button>
     </div>
    </div>
    <div className="studio-inset flex items-center justify-between gap-2">
     <div className="min-w-0">
      <strong className="block text-sm">追加新列</strong>
      <span className="text-xs text-muted">第 {gridInfo.cols+1} 列起</span>
     </div>
     <div className="flex items-center gap-1.5">
      <Button type="button" size="sm" variant="secondary" aria-label="减少追加列数" disabled={busy||addCols<=0} onClick={()=>setAddCols(n=>Math.max(0,n-1))}>−</Button>
      <span className="w-7 text-center font-semibold tabular-nums">{addCols}</span>
      <Button type="button" size="sm" variant="secondary" aria-label="增加追加列数" disabled={busy||addCols>=5} onClick={()=>setAddCols(n=>Math.min(5,n+1))}>+</Button>
     </div>
    </div>
   </div>
   <div className="studio-matrix-frame studio-matrix-scroll">
    <div className="studio-matrix grid gap-1.5" style={{gridTemplateColumns:`repeat(${totalExpandCols},minmax(48px,1fr))`}}>
     {Array.from({length:totalExpandRows-previewStartRow+1},(_,ri)=>{
      const r=previewStartRow+ri;
      return Array.from({length:totalExpandCols},(_,ci)=>{
       const c=ci+1,coord=`${r}-${c}`,isNew=r>gridInfo.rows||c>gridInfo.cols;
       return <div key={coord} className={'min-h-11 rounded-lg border text-xs flex flex-col items-center justify-center '+(isNew?'border-primary border-dashed bg-primary-soft text-primary-ink font-semibold':'border-line bg-canvas text-muted/60')}><span>{coord}</span><small>{isNew?'新增':'现有'}</small></div>;
      });
     })}
    </div>
   </div>
  </div>}

  {mode==='custom'&&<div className="space-y-3">
   <label className="block min-w-0">归属位置<select aria-label="归属位置" disabled={busy} value={customParentId} onChange={e=>setCustomParentId(e.target.value)}><option value="">根库位</option>{customParents.map(r=><option key={rowId(r)} value={rowId(r)}>{locationPathById(rowId(r))} ({rowId(r)})</option>)}</select></label>
   <label className="block min-w-0">格位名称<input aria-label="格位名称" disabled={busy} value={customName} placeholder="例如：备品区、M2、7-11" onChange={e=>setCustomName(e.target.value)}/></label>
   <p className="text-xs text-muted">路径：{customParentId?locationPathById(customParentId)+' / ':''}{customName.trim()||'待输入'}</p>
   <label className="block min-w-0">备注（可选）<input aria-label="备注（可选）" disabled={busy} value={customDesc} placeholder="例如：临时存放大体积器件" onChange={e=>setCustomDesc(e.target.value)}/></label>
  </div>}

  <div className="studio-callout flex flex-wrap items-center justify-between gap-2" data-tone={specs.length>100?'warn':specs.length>0?'ok':undefined}>
   <strong className="text-xs">待建 {specs.length} 格</strong>
   <span className="text-xs truncate max-w-full">{specs.length>100?'单次最多创建 100 格，请缩小范围。':summaryText}</span>
  </div>
 </div>;
}
