import {Check,Refresh,Settings} from './icons';
import {Button,Panel} from './ui';
import type {InventorySession} from '../../src/inventory-contract';
import type {BrowserNativeWorkflow} from '../../src/browser-native-workflow';
import type {GatewayNativeRunner} from './gateway-native';

export function LiveConnectionPanel({
 loopback,
 configured,
 provider,
 native,
 busy,
 readinessBusy,
 catalogApproved,
 readinessSummary,
 isolated,
 productionRequested,
 productionEvidence,
 productionApproval,
 nativeError,
 onReconnect,
 onOpenMaintenance,
 onDisableProductionWrite,
 onQuickEnableProductionWrite,
 onIsolatedChange,
 onProductionRequestedChange,
 onLoadProductionReadiness,
 onProductionEvidenceFile,
 onProductionApprovalChange,
 onEnableManagedNative,
 onOpenIsolatedAcceptance,
}:{
 loopback:boolean;
 configured:boolean;
 provider:InventorySession|null;
 native:BrowserNativeWorkflow|GatewayNativeRunner|null;
 busy:boolean;
 readinessBusy:boolean;
 catalogApproved:boolean;
 readinessSummary:string;
 isolated:boolean;
 productionRequested:boolean;
 productionEvidence:unknown;
 productionApproval:boolean;
 nativeError:string;
 onReconnect:()=>void;
 onOpenMaintenance:()=>void;
 onDisableProductionWrite:()=>void;
 onQuickEnableProductionWrite:()=>void;
 onIsolatedChange:(checked:boolean)=>void;
 onProductionRequestedChange:(checked:boolean)=>void;
 onLoadProductionReadiness:()=>void;
 onProductionEvidenceFile:(file:File)=>void;
 onProductionApprovalChange:(checked:boolean)=>void;
 onEnableManagedNative:()=>void;
 onOpenIsolatedAcceptance:()=>void;
}){
 return <Panel variant="surface" className="space-y-3">
  <div className="flex flex-wrap items-center justify-between gap-2">
   <div className="flex flex-wrap items-center gap-2">
    <h3 className="text-base font-semibold">{loopback?'库存读取与验收':'库存连接'}</h3>
    <span role="status" className="studio-status-pill" data-tone={native?'ok':provider?'neutral':'warn'}>
     <span className="studio-status-dot"/>
     {native?'已连接 · '+(native.mode==='production'?'可写入':'隔离验收'):provider?'已连接 · 只读':busy?'连接中…':'未连接'}
    </span>
   </div>
   <div className="flex flex-wrap items-center gap-1.5">
    <Button size="sm" variant="secondary" disabled={busy||!configured} onClick={onReconnect}><Refresh className={busy?'studio-spin':''}/>重连</Button>
    {!loopback&&provider&&native?.mode==='production'&&<>
     <Button size="sm" variant="secondary" onClick={onOpenMaintenance}><Settings/>维护</Button>
     <Button size="sm" variant="ghost" disabled={busy} onClick={onDisableProductionWrite}>切回只读</Button>
    </>}
    {!loopback&&provider&&!native&&!readinessBusy&&catalogApproved&&<Button size="sm" variant="secondary" disabled={busy||readinessBusy} onClick={onQuickEnableProductionWrite}><Check/>开启写入</Button>}
   </div>
  </div>
  {provider&&<>
   {!loopback&&readinessSummary&&<p className="text-xs text-muted break-all">{readinessSummary}</p>}
   {!loopback&&!native&&!readinessBusy&&catalogApproved&&<p className="text-xs text-muted">当前 Token 仅具备只读权限，若已授予写入权限可点击「开启写入」。</p>}
   {loopback&&<div className="studio-inset space-y-2.5">
    <label className="flex gap-2 items-center text-sm cursor-pointer"><input type="checkbox" checked={isolated} disabled={busy} onChange={e=>onIsolatedChange(e.target.checked)}/>确认当前配置是独立、可丢弃的回环测试实例</label>
    {catalogApproved&&<details className="space-y-2 pt-1 border-t border-line">
     <summary className="studio-summary cursor-pointer text-xs font-medium text-muted">高级：手动导入验收凭证 JSON</summary>
     <div className="space-y-2 pt-2">
      <label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={productionRequested} disabled={busy} onChange={e=>onProductionRequestedChange(e.target.checked)}/>正式库存写入审核</label>
      {productionRequested&&<><div className="flex flex-wrap items-center gap-2"><Button size="sm" variant="secondary" disabled={busy||readinessBusy} onClick={onLoadProductionReadiness}>{readinessBusy?'读取目标信息…':'自动生成当前目标凭证'}</Button>{readinessSummary&&<span className="text-xs text-success break-all">{readinessSummary}</span>}</div><label className="block text-xs">现场验收授权凭证（JSON）<input type="file" accept=".json,application/json" onChange={e=>{const file=e.target.files?.[0];if(file)onProductionEvidenceFile(file)}}/></label><label className="flex gap-2 items-center text-xs"><input type="checkbox" checked={productionApproval} onChange={e=>onProductionApprovalChange(e.target.checked)}/>已核对正式实例备份、权限、验收凭证与授权范围</label></>}
     </div>
    </details>}
    <div className="flex flex-wrap items-center gap-2">
     <Button size="sm" variant="secondary" disabled={busy||readinessBusy||(!isolated&&!(productionRequested&&productionEvidence&&productionApproval))} onClick={onEnableManagedNative}>验证写入验收权限</Button>
     {native&&native.mode!=='production'&&<Button size="sm" variant="secondary" onClick={onOpenIsolatedAcceptance}>业务验收与恢复</Button>}
    </div>
   </div>}
  </>}
  {nativeError&&<p role="alert" className="text-sm text-warn">{nativeError}</p>}
 </Panel>;
}
