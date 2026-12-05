import {useEffect,useRef,useState} from 'react';
import {WorkspaceHeader} from './workspace-header';
import {WorkspaceShell,useWorkspaceFrame,type Page} from './workspace-shell';
import {GatewayAdmin} from './gateway-admin';
import {gatewayClient,type Connections} from './gateway-client';
import {LiveWorkspace} from './live-workspace';
import {Button} from './ui';
const noBrowserCredentials={url:'',key:'',model:''};
function SignedOutFrame({onPage}:{onPage:(page:Page)=>void}){useWorkspaceFrame({source:'本地 Gateway · 未登录',linkedDetail:false,workflow:false},onPage,()=>{});return null}
export function GatewayApp(){
 const [page,setPage]=useState<Page>('settings'),[connections,setConnections]=useState<Connections|null>(null),[versionRequest,setVersionRequest]=useState(0);
 const wasSignedIn=useRef(false);
 useEffect(()=>{gatewayClient.onAuthLost=()=>{wasSignedIn.current=false;setConnections(null);setPage('settings')};return()=>{gatewayClient.onAuthLost=undefined}},[]);
 function handleConnections(next:Connections|null,source?:'resume'|'login'|'setup'|'update'){
  setConnections(next);
  if(next&&!wasSignedIn.current){wasSignedIn.current=true;if(source==='resume'&&next.inventree.configured)setPage('home')}
  else if(!next)wasSignedIn.current=false;
 }
 return <><WorkspaceHeader versionRequest={versionRequest}/><WorkspaceShell page={page} onPage={setPage} gateway={noBrowserCredentials} onGateway={()=>{}} onOpenVersion={()=>setVersionRequest(n=>n+1)} managed>
 {!connections&&<SignedOutFrame onPage={setPage}/>}
 {page==='settings'&&<GatewayAdmin client={gatewayClient} initialConnections={connections} onChanged={handleConnections}/>}
 {connections?<LiveWorkspace page={page} setPage={setPage} gateway={noBrowserCredentials} setGateway={()=>{}} onExit={()=>setPage('settings')} managed={{client:gatewayClient,connections}}/>:page!=='settings'?<Button onClick={()=>setPage('settings')}>登录本地 Gateway</Button>:null}
 </WorkspaceShell></>
}
