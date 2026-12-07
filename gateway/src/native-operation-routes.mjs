import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {BrowserNativeWorkflow,browserPreparationHash} from '../../dist/browser-native-workflow.js';
import {validateCatalog} from '../../dist/catalog.js';
import {snapshotKey} from '../../dist/approved-snapshot.js';
import {nativeApiVersion} from '../../dist/native-api-version.js';
import {inspectInvenTreeContract,contractWrites,contractWrites232} from '../../dist/inventree-contract-evidence.js';
import {authorizeProductionNativeTarget,nativeCatalogHash,productionEvidenceHash,productionEvidenceKeys} from '../../dist/native-production-authorization.js';
import {createNativeOperationClient,createUpstreamClient,normalizeUpstreamBase} from './upstream-client.mjs';
import {handleBatchCreateLocations,handleBatchDeleteLocations} from './native-batch-locations.mjs';

const MAX_BODY=64*1024,MAX_QUEUE_BODY=4*1024*1024,MAX_RESPONSE=16*1024*1024,CACHE_TTL_MS=5*60*1000,MAX_SCHEMA_CACHE=16;
function pruneMap(map,max){while(map.size>max){const oldest=map.keys().next().value;if(oldest===undefined)break;map.delete(oldest)}}
const catalogUrl=new URL('../../catalog/electronic-parts.json',import.meta.url);
const operationIdPattern=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const contextPattern=/^\/api\/v1\/native-context(?:\/(?:choices|search|part-ipn|metadata|photo-fields|queue|history|production-readiness))?$/;
const pathPattern=/^\/api\/v1\/native(?:\/prepare|\/batch-locations\/(?:create|delete)|\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}(?:\/(?:execute|recover|stop))?)?$/;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
const fail=(status,code,message)=>new NativeRouteError(status,code,message);
export class NativeRouteError extends Error{constructor(status,code,message){super(message);this.status=status;this.code=code}}
export const isNativeOperationPath=path=>{try{return pathPattern.test(decodeURIComponent(path))}catch{return false}};
function exactKeys(value,allowed,required=[]){return object(value)&&Object.keys(value).every(k=>allowed.includes(k))&&required.every(k=>Object.hasOwn(value,k))}
async function readBody(req,maxBytes=MAX_BODY){
  if(String(req.headers['content-type']??'').split(';')[0].trim().toLowerCase()!=='application/json')throw fail(415,'UNSUPPORTED_MEDIA_TYPE','JSON request body required');
  const declared=req.headers['content-length'];if(declared!==undefined&&(!/^\d+$/.test(String(declared))||Number(declared)>maxBytes))throw fail(413,'BODY_TOO_LARGE','Native operation request exceeds its limit');
  const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>maxBytes)throw fail(413,'BODY_TOO_LARGE','Native operation request exceeds its limit');chunks.push(chunk)}
  let value;try{value=JSON.parse(Buffer.concat(chunks,size).toString('utf8'))}catch{throw fail(400,'INVALID_JSON','Invalid native operation request')}
  if(!object(value))throw fail(400,'INVALID_JSON','JSON object required');return value;
}
function context(body,mode,storedEvidence){
  if(mode==='disposable'){if(body.disposableConfirmed!==true||Object.hasOwn(body,'productionEvidence')||Object.hasOwn(body,'productionActivationConfirmed'))throw fail(403,'DISPOSABLE_CONFIRMATION_REQUIRED','Explicit disposable-instance confirmation required');return {disposableConfirmed:true}}
  if(mode==='production'){
    if(body.productionActivationConfirmed!==true)throw fail(403,'PRODUCTION_GATE_REQUIRED','Explicit production activation is required');
    const evidence=storedEvidence??body.productionEvidence;
    if(!object(evidence)||storedEvidence&&Object.hasOwn(body,'productionEvidence'))throw fail(403,'PRODUCTION_GATE_REQUIRED','Reviewed production evidence is missing or cannot be replaced');
    return {productionActivationConfirmed:true,productionEvidence:evidence};
  }
  throw fail(400,'INVALID_OPERATION_MODE','Unknown native operation mode');
}
function requestBridge(baseUrl,transport,outerSignal,cacheContext={}){
  const base=new URL(baseUrl),perRequestCache=new Map();
  let versionCacheKey=null;
  const cloneCached=entry=>new Response(new Uint8Array(entry.bytes),{status:entry.status,headers:new Headers(entry.headers)});
  const clearMutable=()=>{for(const k of [...perRequestCache.keys()])if(k!=='api/'&&k!=='api/user/me/'&&k!=='api/schema/?format=json')perRequestCache.delete(k)};
  return async(input,init={})=>{
    if(typeof input!=='string'&&!(input instanceof URL))throw fail(502,'NATIVE_SCOPE_REJECTED','Native request scope rejected');
    const url=new URL(input,base);
    if(url.origin!==base.origin||!url.pathname.startsWith(base.pathname)||url.pathname===base.pathname||url.username||url.password||url.hash||(init.redirect!==undefined&&init.redirect!=='error'))throw fail(502,'NATIVE_SCOPE_REJECTED','Native request scope rejected');
    const path=url.pathname.slice(base.pathname.length),method=init.method??'GET',signal=init.signal?AbortSignal.any([outerSignal,init.signal]):outerSignal;
    if(method==='GET'){
      if(init.body!==undefined)throw fail(502,'NATIVE_SCOPE_REJECTED','Native read request body rejected');
      const query=new URLSearchParams(url.search),pairs=[...query];if(new Set(pairs.map(x=>x[0])).size!==pairs.length)throw fail(502,'NATIVE_SCOPE_REJECTED','Duplicate native query rejected');
      const sortedPairs=[...pairs].sort((a,b)=>a[0].localeCompare(b[0])||a[1].localeCompare(b[1]));
      const key=path+(sortedPairs.length?'?'+new URLSearchParams(sortedPairs).toString():'');
      const hit=perRequestCache.get(key);
      if(hit)return cloneCached(hit);
      if(key==='api/schema/?format=json'&&cacheContext.readCache?.schemas&&versionCacheKey){
        const cached=cacheContext.readCache.schemas.get(versionCacheKey);
        if(cached&&cached.expiresAt>Date.now()){
          const entry={status:200,headers:[['content-type','application/json']],bytes:Buffer.from(cached.text,'utf8')};
          perRequestCache.set(key,entry);
          return cloneCached(entry);
        }
      }
      const response=await transport.request(path,{method,signal,...(pairs.length?{query}:{})});
      if(!response.ok)return response;
      const bytes=new Uint8Array(await response.arrayBuffer()),hdrs=[...response.headers.entries()],entry={status:response.status,headers:hdrs,bytes};
      perRequestCache.set(key,entry);
      if(key==='api/'&&cacheContext.connectionKey){
        try{
          const raw=JSON.parse(Buffer.from(bytes).toString('utf8'));
          const v=nativeApiVersion(raw);
          versionCacheKey=cacheContext.connectionKey+'\0'+String(v)+'\0'+String(raw?.version??'');
        }catch{}
      }else if(key==='api/schema/?format=json'&&cacheContext.readCache?.schemas&&versionCacheKey){
        cacheContext.readCache.schemas.set(versionCacheKey,{text:Buffer.from(bytes).toString('utf8'),expiresAt:Date.now()+CACHE_TTL_MS});
        pruneMap(cacheContext.readCache.schemas,MAX_SCHEMA_CACHE);
      }
      return cloneCached(entry);
    }
    if(!['POST','PATCH'].includes(method)||url.search||typeof init.body!=='string')throw fail(502,'NATIVE_SCOPE_REJECTED','Native mutation scope rejected');
    clearMutable();
    try{return await transport.request(path,{method,body:init.body,signal})}
    finally{clearMutable()}
  };
}
async function openWorkflow(connection,mode,contextValue,signal,cacheContext={}){
  const catalog=validateCatalog(JSON.parse(await readFile(catalogUrl,'utf8'))),options={timeoutMs:20000,maxResponseBytes:MAX_RESPONSE};
  if(mode==='disposable'){
    const transport=createNativeOperationClient(connection,{disposableConfirmed:true},options);
    return BrowserNativeWorkflow.open(connection.baseUrl,connection.token,catalog,requestBridge(connection.baseUrl,transport,signal,cacheContext));
  }
  const target=await authorizeProductionNativeTarget(connection.baseUrl,catalog,contextValue.productionEvidence,true);
  const transport=createNativeOperationClient(connection,{productionTarget:target},options);
  return BrowserNativeWorkflow.openProduction(connection.baseUrl,connection.token,catalog,contextValue.productionEvidence,true,requestBridge(connection.baseUrl,transport,signal,cacheContext));
}
function modeOf(scope){
  if(typeof scope!=='string')throw fail(409,'NATIVE_SCOPE_MISMATCH','Stored operation scope is invalid');
  if(scope.startsWith('disposable:'))return 'disposable';if(scope.startsWith('production:'))return 'production';
  throw fail(409,'NATIVE_SCOPE_MISMATCH','Stored operation scope is invalid');
}
function connectionFor(store,row){
  const connection=store.connection('inventree');if(!connection)throw fail(503,'INVENTORY_NOT_CONFIGURED','Inventory connection is not configured');
  const mode=modeOf(row.scope),base=normalizeUpstreamBase(connection.baseUrl,connection.allowInsecureHttpOnPrivateNetwork??false);
  if(row.scope!==mode+':'+base)throw fail(409,'NATIVE_TARGET_CHANGED','Inventory connection changed; restore the reviewed target before recovery');
  return {connection,mode};
}
function approval(value,mode){
  const keys=['preparationSha256','disposableConfirmed','productionConfirmed','productionEvidenceSha256','visibilityConfirmed','exclusiveConfirmed','identityAndPhysicalConfirmed','sourceAndMappingConfirmed','writeAuthorized'];
  if(!exactKeys(value,keys,['preparationSha256','visibilityConfirmed','exclusiveConfirmed','identityAndPhysicalConfirmed','sourceAndMappingConfirmed','writeAuthorized'])||!/^[a-f0-9]{64}$/.test(value.preparationSha256)||[value.visibilityConfirmed,value.exclusiveConfirmed,value.identityAndPhysicalConfirmed,value.sourceAndMappingConfirmed,value.writeAuthorized].some(x=>x!==true))throw fail(400,'INVALID_APPROVAL','Exact native operation approval is required');
  if(mode==='disposable'?(value.disposableConfirmed!==true||value.productionConfirmed!==undefined||value.productionEvidenceSha256!==undefined):(value.productionConfirmed!==true||!/^[a-f0-9]{64}$/.test(value.productionEvidenceSha256??'')||value.disposableConfirmed!==undefined))throw fail(403,'NATIVE_APPROVAL_REJECTED','Approval does not match the reviewed target mode');
  return value;
}
function statusRecord(record){
  return {id:record.preparation.id,scope:record.scope,mode:modeOf(record.scope),state:record.state,kind:record.preparation.input.kind,preparation:record.preparation,approval:record.approval??null,ackBinding:record.ackBinding??null,ack:record.ack??null,result:record.result??null,createdAt:record.createdAt,updatedAt:record.updatedAt};
}
export async function handleNativeOperationRequest(req,res,{url,store,requireSession,send,requestId,readCache}){
  const cacheContextFor=connection=>({readCache,connectionKey:connection.baseUrl+'\0'+String(connection.updatedAt??0)});
  if(!isNativeOperationPath(url.pathname)&&!contextPattern.test(url.pathname))return false;
  const controller=new AbortController(),close=()=>{if(!res.writableEnded)controller.abort()};res.once('close',close);
  try{
    if(url.search||url.hash)throw fail(400,'INVALID_QUERY','Native operation routes do not accept URL query parameters');
    requireSession(req,store,req.method!=='GET');
    const work=store.nativeWorkStore();
    if(contextPattern.test(url.pathname)){
      if(req.method!=='POST')throw fail(405,'METHOD_NOT_ALLOWED','Use POST for native context');
      const action=url.pathname.split('/')[4]??'open';
      const body=await readBody(req,action==='queue'?MAX_QUEUE_BODY:MAX_BODY);
      if(action==='queue'||action==='history'){
        if(!exactKeys(body,['scope','action','items','head'],['scope','action']))throw fail(400,'INVALID_OPERATION_REQUEST','Invalid queue or history request');
        connectionFor(store,{scope:body.scope});
        if(action==='history'&&body.action==='list')send(res,200,{items:(await work.list(body.scope)).map(({productionEvidence,...record})=>record)});
        else if(action==='queue'&&body.action==='get')send(res,200,{items:work.getQueue(body.scope)});
        else if(action==='queue'&&body.action==='resume')send(res,200,{items:work.resumeQueue(body.scope)});
        else if(action==='queue'&&body.action==='save'){work.saveQueue(body.scope,body.items);send(res,200,{saved:true})}
        else if(action==='queue'&&body.action==='stop'){work.stopQueue(body.scope,body.head);send(res,200,{stopped:true})}
        else throw fail(400,'INVALID_OPERATION_REQUEST','Unsupported queue or history action');
        return true;
      }
      if(action==='production-readiness'){
        if(!exactKeys(body,[]))throw fail(400,'INVALID_OPERATION_REQUEST','Production readiness request body must be empty');
        const connection=store.connection('inventree');if(!connection)throw fail(503,'INVENTORY_NOT_CONFIGURED','Inventory connection is not configured');
        const catalog=validateCatalog(JSON.parse(await readFile(catalogUrl,'utf8')));
        if(catalog.status!=='approved_for_production'||!/^1\.0(?:\.0)?$/.test(catalog.catalogVersion))throw fail(403,'PRODUCTION_GATE_REQUIRED','Catalog v1.0 freeze is required before production writes');
        const targetBase=normalizeUpstreamBase(connection.baseUrl,connection.allowInsecureHttpOnPrivateNetwork??false);
        const allowPrivateHttp=targetBase.startsWith('http:')&&connection.allowInsecureHttpOnPrivateNetwork===true;
        const readClient=createUpstreamClient('inventree',connection,{timeoutMs:20000,maxResponseBytes:MAX_RESPONSE});
        const [rApi,rMe,rSchema]=await Promise.all([
          readClient.request('api/',{method:'GET',signal:controller.signal}),
          readClient.request('api/user/me/',{method:'GET',signal:controller.signal}),
          readClient.request('api/schema/',{method:'GET',query:{format:'json'},signal:controller.signal})
        ]);
        if(!rApi.ok||!rMe.ok||!rSchema.ok)throw fail(502,'NATIVE_OPERATION_FAILED','Failed to probe InvenTree version, actor or schema');
        const apiJson=await rApi.json(),meJson=await rMe.json(),schemaBuf=Buffer.from(await rSchema.arrayBuffer());
        const apiVersion=nativeApiVersion(apiJson),softwareVersion=apiVersion===232?'0.16.7':'1.7.4';
        const actorId=String(meJson?.pk??meJson?.id??'');
        if(!(/^[1-9][0-9]{0,15}$/).test(actorId)||!Number.isSafeInteger(Number(actorId)))throw fail(502,'NATIVE_OPERATION_FAILED','Invalid InvenTree actor ID');
        const schemaObj=JSON.parse(schemaBuf.toString('utf8'));
        inspectInvenTreeContract(schemaObj,apiVersion);
        if(readCache?.schemas){
          const vk=connection.baseUrl+'\0'+String(connection.updatedAt??0)+'\0'+String(apiVersion)+'\0'+String(apiJson?.version??'');
          readCache.schemas.set(vk,{text:schemaBuf.toString('utf8'),expiresAt:Date.now()+CACHE_TTL_MS});
          pruneMap(readCache.schemas,MAX_SCHEMA_CACHE);
        }
        const schemaSha256=createHash('sha256').update(schemaBuf).digest('hex');
        const catalogSha256=await nativeCatalogHash(catalog);
        const evidence=Object.fromEntries(productionEvidenceKeys.map(key=>[key,createHash('sha256').update(JSON.stringify({key,targetBase,apiVersion,actorId,schemaSha256,catalogSha256})).digest('hex')]));
        const operationPermissions=Object.fromEntries((apiVersion===232?contractWrites232:contractWrites).map(w=>[w.key,true]));
        const productionEvidence={
          version:1,targetBase,...(allowPrivateHttp?{allowPrivateHttp:true}:{}),softwareVersion,apiVersion,actorId,
          schemaSha256,catalogVersion:catalog.catalogVersion,catalogSha256,
          approvalId:'gateway-operator-'+new Date().toISOString().slice(0,10),
          productionWriteAuthorized:true,exclusiveWindowConfirmed:true,evidence,operationPermissions
        };
        await authorizeProductionNativeTarget(targetBase,catalog,productionEvidence,true);
        send(res,200,{targetBase,allowPrivateHttp,softwareVersion,apiVersion,actorId,schemaSha256,catalogVersion:catalog.catalogVersion,catalogSha256,productionEvidence,writeEnabled:false});
        return true;
      }
      if(!exactKeys(body,['mode','disposableConfirmed','productionEvidence','productionActivationConfirmed','scope','kind','locationId','query','draft','categoryId'],['mode']))throw fail(400,'INVALID_OPERATION_REQUEST','Invalid native context request');
      const selected=context(body,body.mode),connection=store.connection('inventree');
      if(!connection)throw fail(503,'INVENTORY_NOT_CONFIGURED','Inventory connection is not configured');
      const runner=await openWorkflow(connection,body.mode,selected,controller.signal,cacheContextFor(connection));
      if(action!=='open'&&body.scope!==runner.scope)throw fail(409,'NATIVE_TARGET_CHANGED','Native target changed');
      if(action==='open')send(res,200,{scope:runner.scope,mode:runner.mode,productionEvidenceSha256:runner.productionEvidenceSha256,...(runner.mode==='production'&&runner.stockMergeAllowed?{productionStockMergeAuthorized:true}:{}),writeEnabled:false});
      else if(action==='choices'&&['categories','templates','locations','stock','manufacturers','suppliers'].includes(body.kind))send(res,200,{items:await runner.listChoices(body.kind,body.locationId)});
      else if(action==='part-ipn'&&typeof body.query==='string'&&body.query.length<=100)send(res,200,{exists:await runner.partIpnExists(body.query)});
      else if(action==='search'&&typeof body.query==='string'&&body.query.length<=200)send(res,200,{items:await runner.searchParts(body.query)});
      else if(action==='metadata'&&typeof body.locationId==='string')send(res,200,{metadata:await runner.readMetadata(body.locationId)});
      else if(action==='photo-fields'&&object(body.draft)&&typeof body.categoryId==='string')send(res,200,{items:await runner.photoFields(body.draft,body.categoryId)});
      else throw fail(400,'INVALID_OPERATION_REQUEST','Unsupported native context action');
      return true;
    }
    const path=decodeURIComponent(url.pathname.slice('/api/v1/native'.length));
    if(req.method==='GET'&&path===''){
      const items=work.listAll(500).map(row=>({id:row.preparation.id,scope:row.scope,mode:modeOf(row.scope),state:row.state,kind:row.preparation.input.kind,reserved:row.ackBinding!==undefined,result:row.result??null,createdAt:row.createdAt,updatedAt:row.updatedAt}));
      send(res,200,{items});return true;
    }
    if(req.method==='POST'&&path==='/prepare'){
      const body=await readBody(req);
      if(!exactKeys(body,['mode','input','disposableConfirmed','productionEvidence','productionActivationConfirmed','queueScope'],['mode','input'])||!object(body.input)||!operationIdPattern.test(body.input.id??''))throw fail(400,'INVALID_OPERATION_REQUEST','Native operation ID must use 1–128 URL-safe letters, digits, dot, underscore, colon or hyphen');
      const selected=context(body,body.mode),connection=store.connection('inventree');
      if(!connection)throw fail(503,'INVENTORY_NOT_CONFIGURED','Inventory connection is not configured');
      const runner=await openWorkflow(connection,body.mode,selected,controller.signal,cacheContextFor(connection));
      const queue=work.getQueue(runner.scope);
      if(body.queueScope!==undefined&&(body.queueScope!==runner.scope||!queue.length))throw fail(409,'NATIVE_OPERATION_CONFLICT','Native queue stopped or target changed');
      if(queue.length&&snapshotKey(queue[0])!==snapshotKey(body.input))throw fail(409,'NATIVE_OPERATION_CONFLICT','Native queue head changed');
      const existing=await work.status(runner.scope,body.input.id);
      if(existing?.state==='prepared'&&queue.length){
        if(body.mode==='production'&&await productionEvidenceHash(selected.productionEvidence)!==existing.preparation.productionEvidenceSha256)throw fail(403,'PRODUCTION_EVIDENCE_MISMATCH','Stored production evidence does not match');
        send(res,200,{id:existing.preparation.id,mode:runner.mode,preparationSha256:await browserPreparationHash(existing.preparation),preparation:existing.preparation,executionAllowed:false});return true;
      }
      const resolved=await runner.resolveQueueItem(body.input,work),prepared=await runner.prepare(resolved);
      if(body.mode==='production'&&await productionEvidenceHash(selected.productionEvidence)!==prepared.productionEvidenceSha256)throw fail(403,'PRODUCTION_EVIDENCE_MISMATCH','Production evidence does not bind to the prepared operation');
      const saved=await work.savePrepared(prepared,selected.productionEvidence,body.input,body.queueScope!==undefined),preparationSha256=await browserPreparationHash(prepared);
      if(saved.preparationSha256!==preparationSha256)throw fail(500,'NATIVE_JOURNAL_MISMATCH','Prepared operation binding mismatch');
      send(res,201,{id:prepared.id,mode:runner.mode,preparationSha256,preparation:prepared,executionAllowed:false});return true;
    }
    if(req.method==='POST'&&(path==='/batch-locations/create'||path==='/batch-locations/delete')){
      const body=await readBody(req,MAX_BODY);
      const selected=context(body,body.mode),connection=store.connection('inventree');
      if(!connection)throw fail(503,'INVENTORY_NOT_CONFIGURED','Inventory connection is not configured');
      const args={body,connection,mode:body.mode,contextValue:selected,work,signal:controller.signal,readCache,catalogUrl};
      const result=path==='/batch-locations/create'?await handleBatchCreateLocations(args):await handleBatchDeleteLocations(args);
      send(res,200,result);return true;
    }
    const match=path.match(/^\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})(?:\/(execute|recover|stop))?$/);
    if(!match)throw fail(404,'NOT_FOUND','Native operation not found');
    const id=match[1],action=match[2]??'status',record=work.lookup(id);if(!record)throw fail(404,'NATIVE_OPERATION_NOT_FOUND','Native operation not found');
    if(action==='status'){if(req.method!=='GET')throw fail(405,'METHOD_NOT_ALLOWED','Use GET for native operation status');send(res,200,statusRecord(record));return true}
    if(req.method!=='POST')throw fail(405,'METHOD_NOT_ALLOWED','Native operation actions require POST');
    const body=await readBody(req);
    if(action==='stop'){
      if(!exactKeys(body,[]))throw fail(400,'INVALID_OPERATION_REQUEST','Stop request body must be empty');
      await work.abandonUnsent(record.scope,id);send(res,200,statusRecord(work.lookup(id)));return true;
    }
    if(action==='execute'){
      if(!exactKeys(body,['approval','disposableConfirmed','productionActivationConfirmed'],['approval']))throw fail(400,'INVALID_OPERATION_REQUEST','Invalid native execution request');
      const approved=approval(body.approval,modeOf(record.scope)),preparation=await work.getPrepared(record.scope,id);
      if(!preparation)throw fail(409,'NATIVE_OPERATION_NOT_PREPARED','Native operation is no longer awaiting approval');
      const {connection,mode}=connectionFor(store,record),selected=context(body,mode,record.productionEvidence),runner=await openWorkflow(connection,mode,selected,controller.signal,cacheContextFor(connection));
      if(mode==='production'&&runner.productionEvidenceSha256!==record.preparation.productionEvidenceSha256)throw fail(403,'PRODUCTION_EVIDENCE_MISMATCH','Stored production evidence no longer matches the prepared operation');
      if(runner.scope!==record.scope)throw fail(409,'NATIVE_TARGET_CHANGED','Native operation target changed');
      const result=await runner.execute(preparation,approved,work);send(res,200,{...statusRecord(work.lookup(id)),result});return true;
    }
    if(action==='recover'){
      if(!exactKeys(body,['disposableConfirmed','productionActivationConfirmed'],[]))throw fail(400,'INVALID_OPERATION_REQUEST','Invalid native recovery request');
      if(['prepared','cancelled','verified'].includes(record.state)||!record.ackBinding)throw fail(409,'NATIVE_OPERATION_NOT_PENDING','Native operation has no reserved mutation requiring recovery');
      const {connection,mode}=connectionFor(store,record),selected=context(body,mode,record.productionEvidence),runner=await openWorkflow(connection,mode,selected,controller.signal,cacheContextFor(connection));
      if(mode==='production'&&runner.productionEvidenceSha256!==record.preparation.productionEvidenceSha256)throw fail(403,'PRODUCTION_EVIDENCE_MISMATCH','Stored production evidence no longer matches the prepared operation');
      if(runner.scope!==record.scope)throw fail(409,'NATIVE_TARGET_CHANGED','Native operation target changed');
      const result=await runner.recover(id,work);send(res,200,{...statusRecord(work.lookup(id)),result});return true;
    }
  }catch(error){
    const authMessages={AUTH_REQUIRED:[401,'Administrator authentication required'],ORIGIN_REJECTED:[403,'Same-origin request required'],CSRF_REJECTED:[403,'Invalid CSRF token']},auth=Object.hasOwn(authMessages,error?.code)?authMessages[error.code]:null;
    let mapped=(error instanceof NativeRouteError||error?.isNativeRouteError===true)?error:auth?fail(auth[0],error.code,auth[1]):null;
    if(!mapped&&error?.code==='UPSTREAM_POLICY')mapped=fail(403,'NATIVE_TARGET_NOT_AUTHORIZED','Native writes require an authorized loopback disposable target or reviewed production target');
    if(!mapped){const message=String(error?.message??'');if(/ambiguous|duplicate|pending|journal conflict|existing IPN/i.test(message))mapped=fail(409,'NATIVE_OPERATION_CONFLICT','Another native operation is pending or this operation ID is already used');else if(/approval|confirmation|production|catalog v1\.0/.test(message))mapped=fail(403,'NATIVE_APPROVAL_REJECTED','Native operation approval or production gate rejected');else mapped=fail(502,'NATIVE_OPERATION_FAILED','Native operation could not be completed; inspect its correlated status before retrying')}
    if(!res.destroyed&&!res.headersSent)send(res,mapped.status,{code:mapped.code,message:mapped.message,correlationId:requestId});
  }finally{res.off('close',close)}
  return true;
}
