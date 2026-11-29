import {createUpstreamClient} from './upstream-client.mjs';
import {readInventoryRoute,InventoryReadError} from './inventory-read-routes.mjs';

export async function testConnection(provider,connection,signal){
  if(provider==='inventree'){
    const transport=createUpstreamClient(provider,connection);
    const {result:capabilities,inventoryVersion}=await readInventoryRoute({path:'/api/v1/capabilities',searchParams:new URLSearchParams(),baseUrl:connection.baseUrl,transport,signal,includeVersion:true});
    if(!capabilities.read||!capabilities.locations)throw new InventoryReadError(501,'UPSTREAM_UNSUPPORTED','Required inventory read capabilities are not declared');
    const locations=await readInventoryRoute({path:'/api/v1/locations',searchParams:new URLSearchParams({limit:'1'}),baseUrl:connection.baseUrl,transport,signal,includeVersion:true});
    if(locations.inventoryVersion.apiVersion!==inventoryVersion.apiVersion||locations.inventoryVersion.softwareVersion!==inventoryVersion.softwareVersion)throw new InventoryReadError(409,'UPSTREAM_VERSION_CHANGED','Inventory version changed during connection test');
    return {provider,verified:'inventory-read',capabilities,inventoryVersion,writeEnabled:false};
  }
  if(provider!=='ai')throw new Error('Unsupported provider');
  const transport=createUpstreamClient('ai',connection,{timeoutMs:20000,maxResponseBytes:512*1024});
  const response=await transport.request('chat/completions',{method:'POST',signal,body:JSON.stringify({model:connection.model,messages:[{role:'user',content:'Reply with OK. Connection test only. Do not use tools.'}],stream:false})});
  if(!response.ok)throw new InventoryReadError(response.status===401||response.status===403?403:response.status===429?503:502,'AI_TEST_FAILED','AI text connection test failed');
  const data=await response.json(),choice=data?.choices?.[0],message=choice?.message;
  if(typeof message?.content!=='string'||!message.content.trim()||message.refusal||choice.finish_reason==='content_filter')throw new InventoryReadError(502,'AI_TEST_INVALID_RESPONSE','AI did not return a valid text response');
  return {provider,verified:'ai-text',photoVerified:false,retrievalVerified:false,writeEnabled:false};
}

export async function handleConnectionTest(req,res,{url,store,requireSession,readJson,send,requestId}){
  const match=url.pathname.match(/^\/api\/v1\/admin\/connections\/(inventree|ai)\/test$/);
  if(!match)return false;
  const abort=new AbortController(),close=()=>{if(!res.writableEnded)abort.abort()};res.once('close',close);
  try{
    requireSession(req,store,true);
    if(req.method!=='POST'||url.search||url.hash){send(res,405,{code:'METHOD_NOT_ALLOWED',message:'Use POST without query',correlationId:requestId});return true}
    const body=await readJson(req);
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length){send(res,400,{code:'INVALID_QUERY',message:'Connection test uses only saved server configuration',correlationId:requestId});return true}
    const connection=store.connection(match[1]);
    if(!connection){send(res,503,{code:'UPSTREAM_NOT_CONFIGURED',message:'Connection not configured',correlationId:requestId});return true}
    const result=await testConnection(match[1],connection,abort.signal);
    if(!res.destroyed)send(res,200,result);
  }catch(e){
    const status=e instanceof InventoryReadError?e.status:['AUTH_REQUIRED','INVALID_CREDENTIALS'].includes(e?.code)?401:['ORIGIN_REJECTED','CSRF_REJECTED'].includes(e?.code)?403:e?.code==='UPSTREAM_TIMEOUT'?504:502;
    if(!res.destroyed&&!res.headersSent)send(res,status,{code:e instanceof InventoryReadError?e.code:status===401?'AUTH_REQUIRED':status===403?'REQUEST_REJECTED':'CONNECTION_TEST_FAILED',message:'Connection test failed',correlationId:requestId});
  }finally{res.off('close',close)}
  return true;
}
