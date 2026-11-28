import {useEffect,useState} from 'react';
import {WorkspaceHeader} from './workspace-header';
import {WorkspaceShell,type Page} from './workspace-shell';
import {GatewayAdmin} from './gateway-admin';
import {gatewayClient,type Connections} from './gateway-client';
import {LiveWorkspace} from './live-workspace';
import {Button} from './ui';
const noBrowserCredentials={url:'',key:'',model:''};
export function GatewayApp(){
 const [page,setPage]=useState<Page>('settings'),[connections,setConnections]=useState<Connections|null>(null),[versionRequest,setVersionRequest]=useState(0);
 useEffect(()=>{gatewayClient.onAuthLost=()=>{setConnections(null);setPage('settings')};return()=>{gatewayClient.onAuthLost=undefined}},[]);
 return <><WorkspaceHeader versionRequest={versionRequest}/><WorkspaceShell page={page} onPage={setPage} gateway={noBrowserCredentials} onGateway={()=>{}} onOpenVersion={()=>setVersionRequest(n=>n+1)} managed>
 {page==='settings'&&<GatewayAdmin client={gatewayClient} onChanged={setConnections}/>}
 {connections?<LiveWorkspace page={page} setPage={setPage} gateway={noBrowserCredentials} setGateway={()=>{}} onExit={()=>setPage('settings')} managed={{client:gatewayClient,connections}}/>:page!=='settings'?<Button onClick={()=>setPage('settings')}>登录本地 Gateway</Button>:null}
 </WorkspaceShell></>
}
