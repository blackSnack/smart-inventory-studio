import {useState} from 'react';
import {Button} from './ui';
import {CountChoice,AxisChoice,DrawerDiagram,type Axis} from './drawer-controls';
import {splitByRatio,mergeCompartments,MAX_COMPARTMENTS,type Drawer} from '../../src/storage-layout';

export function NativeDrawerEditor({drawer,busy,onApply}:{drawer:Drawer;busy:boolean;onApply:(next:Drawer)=>void}){
 const [selected,setSelected]=useState<string[]>([]),[count,setCount]=useState('2'),[axis,setAxis]=useState<Axis>('vertical'),[custom,setCustom]=useState(false),[ratio,setRatio]=useState('1:1');
 const chosen=selected.filter(id=>drawer.compartments.some(c=>c.id===id)),n=Number(count),max=MAX_COMPARTMENTS-drawer.compartments.length+1;
 const valid=Number.isSafeInteger(n)&&n>=2&&n<=max;
 const weights=valid?(custom?ratio.split(/[:：]/).map(Number):Array(n).fill(1)):[];
 let split:Drawer|null=null,merged:Drawer|null=null,error='';
 if(chosen.length===1&&valid&&weights.length===n&&weights.every(v=>Number.isSafeInteger(v)&&v>0)){
  try{split=splitByRatio(drawer,chosen[0],axis,weights,weights.map((_,i)=>'preview:'+i))}catch(e){error=e instanceof Error?e.message:'分隔无效'}
 }
 if(chosen.length>=2){try{merged=mergeCompartments(drawer,chosen,'preview:merged')}catch{error='所选格子必须组成连续矩形'}}
 const apply=(kind:'split'|'merge')=>{if(busy)return;const next=kind==='split'?splitByRatio(drawer,chosen[0],axis,weights,weights.map(()=>crypto.randomUUID())):mergeCompartments(drawer,chosen,crypto.randomUUID());onApply(next);setSelected([])};
 return <fieldset disabled={busy} className="space-y-3 min-w-0">
 <legend className="font-semibold">抽屉分隔</legend>
 <DrawerDiagram drawer={drawer} selected={chosen} onSelect={id=>setSelected(v=>v.includes(id)?v.filter(x=>x!==id):[...v,id])}/>
 <p className="text-sm text-muted">{drawer.compartments.length} 格 · 已选 {chosen.length} 格</p>
 {chosen.length===1&&<><CountChoice value={count} min={2} max={max} onChange={v=>{setCount(v);setCustom(false)}}/><AxisChoice value={axis} onChange={setAxis}/>
 <label className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={custom} onChange={e=>{setCustom(e.target.checked);setRatio(valid?Array(n).fill(1).join(':'):'')}}/>自定义分隔比例</label>
 {custom&&<label>各格比例<input value={ratio} onChange={e=>setRatio(e.target.value)} placeholder="1:2:1"/></label>}
 {!split&&!error&&<p className="text-sm text-warn">数量与比例项数需一致，每项为正整数。</p>}
 {split&&<section aria-label="拆分预览"><h4>拆分预览 · {split.compartments.length} 格</h4><DrawerDiagram drawer={split}/></section>}
 <div className="flex gap-2"><Button variant="secondary" onClick={()=>setSelected([])}>取消拆分</Button><Button disabled={!split||busy} onClick={()=>apply('split')}>应用拆分</Button></div></>}
 {chosen.length>=2&&<>{merged&&<section aria-label="合并预览"><h4>合并预览 · {merged.compartments.length} 格</h4><DrawerDiagram drawer={merged}/></section>}<div className="flex gap-2"><Button variant="secondary" onClick={()=>setSelected([])}>取消合并</Button><Button disabled={!merged||busy} onClick={()=>apply('merge')}>应用合并</Button></div></>}
 {error&&<p role="alert" className="text-warn text-sm">{error}</p>}
 </fieldset>
}
