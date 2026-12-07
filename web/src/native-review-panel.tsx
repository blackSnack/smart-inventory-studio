import type {BrowserPreparation,NativeQueueItem} from '../../src/browser-native-workflow';
import type {Kind} from './native-work-helpers';
import {Button,Panel} from './ui';

export function NativeReviewPanel({
 production,
 busy,
 prepared,
 queue,
 fastBatchCreate,
 pendingCount,
 kind,
 transferTargetKind,
 receiptSlotKind,
 batchProgress,
 checkLabels,
 checks,
 prodConfirmed,
 reviewReady,
 describeQueueStep,
 onBackToEdit,
 onProdConfirmedChange,
 onCheckChange,
 onExecute,
}:{
 production:boolean;
 busy:boolean;
 prepared:BrowserPreparation|null;
 queue:NativeQueueItem[];
 fastBatchCreate?:{items:{key:string;title:string}[];payload:unknown}|null;
 pendingCount:number;
 kind:Kind;
 transferTargetKind?:string;
 receiptSlotKind?:string;
 batchProgress?:{done:number;total:number}|null;
 checkLabels:string[];
 checks:boolean[];
 prodConfirmed:boolean;
 reviewReady:boolean;
 describeQueueStep:(item:NativeQueueItem)=>{title:string;detail?:string;tone?:'warn'|'ok'};
 onBackToEdit:()=>void;
 onProdConfirmedChange:(checked:boolean)=>void;
 onCheckChange:(index:number,checked:boolean)=>void;
 onExecute:()=>void;
}){
 if(production&&fastBatchCreate&&fastBatchCreate.items.length>0){
  const total=fastBatchCreate.items.length;
  return <Panel variant="surface" className="space-y-4">
   <div className="flex items-center justify-between gap-2">
    <h3>确认执行变更</h3>
    <Button size="sm" variant="ghost" disabled={busy} onClick={onBackToEdit}>返回修改</Button>
   </div>
   <div className={'studio-review-diff'+(total>5?' studio-review-scroll':'')}>
    {fastBatchCreate.items.map((item,idx)=><div key={item.key} className="studio-review-step">
     <div className="flex items-center justify-between gap-2">
      <strong className="text-sm text-ink">{`${idx+1}. ${item.title}`}</strong>
      <span className="studio-status-pill" data-tone="ok">就绪</span>
     </div>
    </div>)}
   </div>
   <details>
    <summary className="studio-summary min-h-9 cursor-pointer text-xs text-muted">查看技术详情</summary>
    <div className="space-y-2 pt-2">
     <pre className="whitespace-pre-wrap break-all text-xs max-h-48 overflow-auto">{JSON.stringify(fastBatchCreate.payload,null,2)}</pre>
    </div>
   </details>
   {busy&&<div className="space-y-1.5" role="status">
    <div className="flex items-center justify-between text-xs text-muted">
     <span>正在并发创建 {total} 格并统一读回核验…</span>
     <span className="tabular-nums font-medium">{total} 格</span>
    </div>
    <div className="studio-progress"><div style={{width:'100%'}}/></div>
   </div>}
   <label className="flex gap-3 min-h-11 items-center text-sm cursor-pointer"><input type="checkbox" checked={prodConfirmed} disabled={busy} onChange={e=>onProdConfirmedChange(e.target.checked)}/>已核对元件、数量与实物库位</label>
   <Button disabled={busy||!prodConfirmed||pendingCount>0} onClick={onExecute}>{busy?`正在并发创建（${total} 格）…`:`确认创建 ${total} 格`}</Button>
  </Panel>;
 }
 if(!prepared)return null;
 if(production){
  const batchCreateOnly=queue.length>1&&queue.every(item=>item.kind==='operation'&&item.payload.kind==='create-location');
  const activeTotal=batchProgress?.total??(batchCreateOnly?queue.length:0);
  const activeDone=batchProgress?.done??0;
  return <Panel variant="surface" className="space-y-4">
   <div className="flex items-center justify-between gap-2">
    <h3>确认执行变更</h3>
    <Button size="sm" variant="ghost" disabled={busy} onClick={onBackToEdit}>返回修改</Button>
   </div>
   <div className={'studio-review-diff'+(queue.length>5?' studio-review-scroll':'')}>
    {(queue.length>0?queue:[prepared.input]).map((item,idx)=>{const step=describeQueueStep(item);return <div key={item.id} className="studio-review-step">
     <div className="flex items-center justify-between gap-2">
      <strong className="text-sm text-ink">{(queue.length>1?`${idx+1}. `:'')+step.title}</strong>
      {step.tone&&<span className="studio-status-pill" data-tone={step.tone}>{step.tone==='warn'?'请注意':'就绪'}</span>}
     </div>
     {step.detail&&<span className="text-xs text-muted">{step.detail}</span>}
    </div>})}
   </div>
   <details>
    <summary className="studio-summary min-h-9 cursor-pointer text-xs text-muted">查看技术详情</summary>
    <div className="space-y-2 pt-2">
     <pre className="whitespace-pre-wrap break-all text-xs max-h-48 overflow-auto">{JSON.stringify(prepared.input.payload,null,2)}</pre>
     <pre className="whitespace-pre-wrap break-all text-xs max-h-64 overflow-auto">{JSON.stringify(prepared.prepared.value,null,2)}</pre>
    </div>
   </details>
   {busy&&activeTotal>1&&<div className="space-y-1.5" role="status">
    <div className="flex items-center justify-between text-xs text-muted">
     <span>正在创建格位…</span>
     <span className="tabular-nums font-medium">{activeDone} / {activeTotal}</span>
    </div>
    <div className="studio-progress"><div style={{width:`${Math.min(100,Math.round((activeDone/activeTotal)*100))}%`}}/></div>
   </div>}
   <label className="flex gap-3 min-h-11 items-center text-sm cursor-pointer"><input type="checkbox" checked={prodConfirmed} disabled={busy} onChange={e=>onProdConfirmedChange(e.target.checked)}/>已核对元件、数量与实物库位</label>
   <Button disabled={busy||!reviewReady||pendingCount>0} onClick={onExecute}>{busy?(activeTotal>1?`正在创建（${activeDone}/${activeTotal}）…`:'正在执行并读回…'):(batchCreateOnly?`确认创建 ${queue.length} 格`:transferTargetKind==='new'?'确认新建并移库':receiptSlotKind==='new'?'确认新建并入库':kind==='transfer'?'确认移库':'确认执行')}</Button>
  </Panel>;
 }

 return <Panel variant="surface" className="space-y-4"><h3>本次变更审核</h3><p className="text-sm">目标：隔离测试实例 · 尚未发送</p>{prepared.input.kind==='operation'&&prepared.input.payload.kind==='merge-stock'&&<p role="status">按清单保留第一条库存记录；其余库存 ID 将被移除。执行后核验合计数量与原有记录。</p>}<pre className="whitespace-pre-wrap break-all text-xs max-h-64 overflow-auto">{JSON.stringify(prepared.input.payload,null,2)}</pre><details><summary className="min-h-11">当前记录与原生请求证据</summary><pre className="whitespace-pre-wrap break-all text-xs max-h-80 overflow-auto">{JSON.stringify(prepared.prepared.value,null,2)}</pre></details>{checkLabels.map((t,i)=><label key={t} className="flex gap-3 min-h-11 items-start text-sm"><input type="checkbox" checked={checks[i]} disabled={busy} onChange={e=>onCheckChange(i,e.target.checked)}/>{t}</label>)}<Button disabled={busy||!checks.every(Boolean)||pendingCount>0} onClick={onExecute}>{busy?'正在执行并读回…':'确认执行本项'}</Button></Panel>;
}
