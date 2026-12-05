import {createUpstreamClient} from './upstream-client.mjs';
import {InvenTreeReadAdapter} from '../../dist/inventory-provider.js';
import {InvenTreeCatalogReadAdapter} from '../../dist/inventree-catalog-read.js';
import {InvenTreeAssociationReader} from '../../dist/inventree-association-read.js';
import {InvenTreeLocationStockReader} from '../../dist/inventree-location-stock.js';
import {InvenTreeMetadataReadAdapter} from '../../dist/inventree-metadata-read.js';
import {nativeApiVersion} from '../../dist/native-api-version.js';
import {probeSchema} from '../../dist/provider-schema.js';

const MAX_REQUESTS=32,MAX_LIMIT=100,CACHE_TTL_MS=5*60*1000,MAX_SCHEMA_CACHE=16;
const root='/api/v1/';
const known=/^\/api\/v1\/(?:capabilities|parts(?:\/[1-9]\d{0,17})?|enrichment-baseline\/[1-9]\d{0,17}|categories|parameters|locations|stock|search|metadata)$/;
const routePrefix=/^\/api\/v1\/(?:parts)(?:\/|$)/;
export function createInventoryReadCache(){
  return {schemas:new Map(),inFlightSchemas:new Map(),versions:new Map(),inFlightVersions:new Map()};
}
function pruneMap(map,max){
  while(map.size>max){
    const oldest=map.keys().next().value;
    if(oldest===undefined)break;
    map.delete(oldest);
  }
}
export class InventoryReadError extends Error{
  constructor(status,code,message){super(message);this.status=status;this.code=code}
}
const invalid=()=>new InventoryReadError(400,'INVALID_QUERY','Invalid inventory read query');
const fail=()=>new InventoryReadError(502,'UPSTREAM_INVALID_RESPONSE','Inventory response could not be validated');
const unsupported=()=>new InventoryReadError(501,'UPSTREAM_UNSUPPORTED','Inventory capability is not supported');
const httpError=status=>status===401||status===403?new InventoryReadError(403,'UPSTREAM_PERMISSION_DENIED','Inventory credentials lack the required access'):status===404?new InventoryReadError(404,'UPSTREAM_NOT_FOUND','Inventory resource was not found'):status===429?new InventoryReadError(503,'UPSTREAM_RATE_LIMITED','Inventory service is rate limited'):new InventoryReadError(502,'UPSTREAM_HTTP_ERROR','Inventory request failed');
const validId=value=>typeof value==='string'&&/^[1-9]\d{0,17}$/.test(value);
export const isInventoryReadPath=path=>known.test(path)||routePrefix.test(path);

function parseQuery(params,allowed){
  if(!(params instanceof URLSearchParams))throw invalid();
  const values=Object.create(null);
  for(const [key,value] of params){
    if(!allowed.includes(key)||Object.hasOwn(values,key)||value.length>256)throw invalid();
    values[key]=value;
  }
  return values;
}
function page(query){
  const limit=query.limit??'50',offset=query.offset??'0';
  if(!/^[1-9]\d{0,2}$/.test(limit)||Number(limit)>MAX_LIMIT||!/^(?:0|[1-9]\d{0,5})$/.test(offset)||Number(offset)>100000)throw invalid();
  return {limit:Number(limit),offset:Number(offset)};
}
function paginate(items,{limit,offset}){
  if(!Array.isArray(items))throw fail();
  return {items:items.slice(offset,offset+limit),total:items.length,offset,limit,nextOffset:offset+limit<items.length?offset+limit:null};
}
function transportFailure(error,signal){
  if(signal.reason?.name==='TimeoutError'||error?.code==='UPSTREAM_TIMEOUT')return new InventoryReadError(504,'UPSTREAM_TIMEOUT','Inventory read did not complete before its deadline');
  if(signal.aborted||error?.code==='UPSTREAM_CANCELLED')return new InventoryReadError(408,'UPSTREAM_CANCELLED','Inventory read cancelled');
  return new InventoryReadError(502,'UPSTREAM_UNAVAILABLE','Inventory service is unavailable');
}

/** Bridge only the core adapters' exact server-owned URL scope into the injected transport.
 * Never forward credentials, headers, arbitrary methods, or a request URL.
 * Record failures even if an optional core-adapter metadata path catches them.
 */
export function adapterBridge(baseUrl,transport,signal){
  const base=new URL(baseUrl.endsWith('/')?baseUrl:baseUrl+'/');
  if(!['http:','https:'].includes(base.protocol)||base.username||base.password||base.search||base.hash||typeof transport?.request!=='function')throw fail();
  let requests=0,firstFailure=null;
  const remember=error=>{firstFailure??=error;return error};
  const fetchAdapter=async(input,init={})=>{
    if(++requests>MAX_REQUESTS)throw remember(new InventoryReadError(502,'UPSTREAM_PAGINATION_LIMIT','Inventory read exceeded its request budget'));
    const url=new URL(input instanceof URL?input.href:input);
    if(url.origin!==base.origin||!url.pathname.startsWith(base.pathname)||url.username||url.password||url.hash||(init.method??'GET')!=='GET'||init.body!=null)throw remember(fail());
    const path=url.pathname.slice(base.pathname.length);
    if(!/^api\/[a-z0-9._/-]*$/.test(path)||path.includes('..')||path.includes('//'))throw remember(fail());
    const query=new URLSearchParams(url.search);
    if(new Set(query.keys()).size!==query.size)throw remember(fail());
    const combined=init.signal?AbortSignal.any([signal,init.signal]):signal;
    let response;
    try{combined.throwIfAborted();response=await transport.request(path,{method:'GET',query,signal:combined});combined.throwIfAborted()}
    catch(error){throw remember(transportFailure(error,combined))}
    if(!(response instanceof Response))throw remember(fail());
    if(!response.ok)throw remember(httpError(response.status));
    return response;
  };
  return {base:base.href,fetchAdapter,assertComplete(){if(firstFailure)throw firstFailure}};
}

const declarations=[
  ['parts','/api/part/'],['partDetail','/api/part/{id}/'],['categories','/api/part/category/'],
  ['categoryTemplates','/api/part/category/parameters/'],['modernParameters','/api/parameter/'],
  ['modernTemplates','/api/parameter/template/'],['legacyParameters','/api/part/parameter/'],
  ['legacyTemplates','/api/part/parameter/template/'],['locations','/api/stock/location/'],['stock','/api/stock/'],
  ['manufacturerParts','/api/company/part/manufacturer/'],['supplierParts','/api/company/part/'],['attachments','/api/attachment/'],
  ['modernMetadata','/api/metadata/{model}/{id}/'],['legacyMetadata','/api/stock/location/{id}/metadata/'],['legacyMetadataPk','/api/stock/location/{pk}/metadata/']
].map(([key,path])=>({key,path,method:'get'}));

/** Read-only DTO route dispatch. Authentication and the real transport factory are wired at
 * the server boundary after #171; this function is exercised with synthetic transport only.
 */
export async function readInventoryRoute({path,searchParams,baseUrl,transport,signal,includeVersion=false,readCache,connectionKey}){
  if(!isInventoryReadPath(path))return null;
  if(!known.test(path))throw invalid();
  const operation=path.slice(root.length);
  const keys=operation==='parts'||operation==='search'?['q','limit','offset']:
    operation==='parameters'?['partId','categoryId','templateId','limit','offset']:
    operation==='stock'?['partId','locationId','cascade','limit','offset']:
    operation==='metadata'?['locationId']:['categories','locations'].includes(operation)?['limit','offset']:[];
  const query=parseQuery(searchParams,keys);
  const paged=keys.includes('limit')?page(query):null;
  if(query.q!==undefined&&query.q.length>200)throw invalid();
  for(const key of ['partId','categoryId','templateId','locationId'])if(query[key]!==undefined&&!validId(query[key]))throw invalid();
  if(query.cascade!==undefined&&(query.cascade!=='true'||!query.locationId||!!query.partId))throw invalid();
  if(operation==='stock'&&Number(!!query.partId)+Number(!!query.locationId)!==1||
    operation==='parameters'&&[query.partId,query.categoryId,query.templateId].filter(Boolean).length>1||
    operation==='metadata'&&!query.locationId)throw invalid();

  const deadline=AbortSignal.timeout(20000),active=signal?AbortSignal.any([signal,deadline]):deadline;
  const bridge=adapterBridge(baseUrl,transport,active);
  const baseFetch=bridge.fetchAdapter;
  const cacheScope=connectionKey??bridge.base;
  let versionCacheKey=null,localInFlightSchema=null;
  const schemaUrl=new URL('api/schema/',bridge.base);schemaUrl.searchParams.set('format','json');
  const readFreshSchema=()=>{
    const inFlightMap=readCache?.inFlightSchemas;
    if(inFlightMap&&versionCacheKey&&inFlightMap.has(versionCacheKey))return inFlightMap.get(versionCacheKey);
    if(!localInFlightSchema){
      localInFlightSchema=baseFetch(schemaUrl,{method:'GET'}).then(async response=>{
        const text=await response.text();
        if(readCache&&versionCacheKey){
          readCache.schemas.set(versionCacheKey,{text,expiresAt:Date.now()+CACHE_TTL_MS});
          pruneMap(readCache.schemas,MAX_SCHEMA_CACHE);
        }
        return text;
      }).catch(err=>{
        if(readCache&&versionCacheKey)readCache.schemas.delete(versionCacheKey);
        throw err;
      }).finally(()=>{
        if(inFlightMap&&versionCacheKey&&inFlightMap.get(versionCacheKey)===localInFlightSchema)inFlightMap.delete(versionCacheKey);
        localInFlightSchema=null;
      });
      if(inFlightMap&&versionCacheKey)inFlightMap.set(versionCacheKey,localInFlightSchema);
    }
    return localInFlightSchema;
  };
  const forceFreshSchema=includeVersion;
  const versionUrl=new URL('api/',bridge.base);
  const readFreshVersion=()=>{
    const inFlightMap=readCache?.inFlightVersions;
    if(inFlightMap&&inFlightMap.has(cacheScope))return inFlightMap.get(cacheScope);
    const pending=baseFetch(versionUrl,{method:'GET'}).then(async versionResponse=>{
      let raw;try{raw=await versionResponse.json()}catch{throw fail()}
      try{nativeApiVersion(raw)}catch{throw unsupported()}
      if(readCache){
        readCache.versions.set(cacheScope,{raw,expiresAt:Date.now()+CACHE_TTL_MS});
        pruneMap(readCache.versions,MAX_SCHEMA_CACHE);
      }
      return raw;
    }).catch(err=>{
      if(readCache)readCache.versions.delete(cacheScope);
      throw err;
    }).finally(()=>{
      if(inFlightMap&&inFlightMap.get(cacheScope)===pending)inFlightMap.delete(cacheScope);
    });
    if(inFlightMap)inFlightMap.set(cacheScope,pending);
    return pending;
  };
  const request=async(input,init={})=>{
    const u=new URL(input instanceof URL?input.href:input);
    if(u.pathname===schemaUrl.pathname&&u.searchParams.get('format')==='json'&&(init.method??'GET')==='GET'){
      const cached=!forceFreshSchema&&readCache&&versionCacheKey?readCache.schemas.get(versionCacheKey):null;
      const text=cached&&cached.expiresAt>Date.now()?cached.text:await readFreshSchema();
      return new Response(text,{status:200,headers:{'content-type':'application/json'}});
    }
    return baseFetch(input,init);
  };
  // Adapters require a nonempty token for their internal request contract. The real credential
  // is never placed in adapter headers; the server transport injects it itself.
  const token='server-owned';
  try{
    const cachedVersion=!forceFreshSchema&&readCache?readCache.versions.get(cacheScope):null;
    const raw=cachedVersion&&cachedVersion.expiresAt>Date.now()?cachedVersion.raw:await readFreshVersion();
    let version;try{version=nativeApiVersion(raw)}catch{throw unsupported()}
    versionCacheKey=cacheScope+'\0'+String(version)+'\0'+String(raw?.version??'');
    const schema=await probeSchema(bridge.base,token,declarations,request);
    const declared=key=>schema.operations.some(o=>o.key===key&&o.declared);
    const legacy=version===232;
    if(legacy?(!declared('legacyParameters')||!declared('legacyTemplates')||declared('modernParameters')):(!declared('modernParameters')||!declared('modernTemplates')))throw unsupported();
    const catalogKeys=['partDetail','categories','categoryTemplates','manufacturerParts','supplierParts','attachments'];
    const catalogAvailable=catalogKeys.every(declared);
    const caps={read:declared('parts'),partDetails:catalogAvailable,categories:catalogAvailable,
      parameterTemplates:true,locations:declared('locations'),stock:declared('stock')&&declared('locations'),
      metadata:declared('locations')&&(declared('modernMetadata')||legacy&&(declared('legacyMetadata')||declared('legacyMetadataPk'))),
      write:false,stockTransfer:false,runtimeVerified:false};
    const reader=new InvenTreeReadAdapter(bridge.base,token,request);
    let result;
    if(operation==='capabilities')result=caps;
    else if(operation==='parts'||operation==='search'){
      if(!caps.read)throw unsupported();
      result=paginate(await reader.searchParts(query.q??''),paged);
    }else if(operation.startsWith('parts/')){
      if(!caps.partDetails)throw unsupported();
      result=await (await InvenTreeCatalogReadAdapter.open(bridge.base,token,request)).getPart(operation.slice(6));
    }else if(operation.startsWith('enrichment-baseline/')){
      if(!catalogAvailable)throw unsupported();
      result=await (await InvenTreeCatalogReadAdapter.open(bridge.base,token,request)).readEnrichmentCandidate(operation.slice('enrichment-baseline/'.length));
    }else if(operation==='categories'){
      if(!caps.categories)throw unsupported();
      result=paginate(await (await InvenTreeCatalogReadAdapter.open(bridge.base,token,request)).getCategories(),paged);
    }else if(operation==='parameters'){
      if(query.partId||query.categoryId){
        if(!catalogAvailable)throw unsupported();
        const catalog=await InvenTreeCatalogReadAdapter.open(bridge.base,token,request);
        result=paginate(query.partId?(await catalog.getPart(query.partId)).parameters:await catalog.getParameterTemplates(query.categoryId),paged);
      }else{
        const templates=await reader.probe();
        if(query.templateId&&!templates.some(t=>t.id===query.templateId))throw new InventoryReadError(404,'UPSTREAM_NOT_FOUND','Parameter template was not found');
        result=paginate(query.templateId?await reader.values(query.templateId):templates,paged);
      }
    }else if(operation==='locations'){
      if(!caps.locations)throw unsupported();
      result=paginate(await reader.getLocations(),paged);
    }else if(operation==='stock'){
      if(!caps.stock)throw unsupported();
      if(query.partId)result=paginate(await reader.getStockByPart(query.partId),paged);
      else if(query.cascade==='true'){
        const stock=await InvenTreeLocationStockReader.open(bridge.base,token,request);
        const items=await stock.getStockUnderLocation(query.locationId);
        result={rootLocationId:query.locationId,...paginate(items,paged)};
      }else{
        const stock=await InvenTreeLocationStockReader.open(bridge.base,token,request);
        const readback=await stock.getLocationStock(query.locationId);
        result={locationId:readback.locationId,hasPositiveQuantity:readback.hasPositiveQuantity,...paginate(readback.items,paged)};
      }
    }else if(operation==='metadata'){
      if(!caps.metadata)throw unsupported();
      const metadata=await InvenTreeMetadataReadAdapter.open({base:bridge.base,token,locationModel:'stocklocation'},request);
      // Only the validated managed-cabinet DTO, never arbitrary upstream metadata JSON.
      result={locationId:query.locationId,cabinet:await metadata.getCabinet(query.locationId)};
    }else throw invalid();
    bridge.assertComplete();
    if(active.aborted)throw transportFailure(null,active);
    // Internal authenticated connection-test diagnostic only; public read DTOs stay unchanged.
    return includeVersion?{result,inventoryVersion:{apiVersion:version,softwareVersion:raw.version}}:result;
  }catch(error){
    bridge.assertComplete();
    if(error instanceof InventoryReadError)throw error;
    if(active.aborted)throw transportFailure(error,active);
    throw fail();
  }
}

export async function handleInventoryReadRequest(req,res,{url,store,requireSession,send,requestId,readCache}){
  if(!isInventoryReadPath(url.pathname))return false;
  const controller=new AbortController();
  const close=()=>{if(!res.writableEnded)controller.abort()};
  res.once('close',close);
  try{
    requireSession(req,store);
    if(req.method!=='GET')throw new InventoryReadError(405,'METHOD_NOT_ALLOWED','Inventory routes are read-only');
    if(url.hash)throw invalid();
    const connection=store.connection('inventree');
    if(!connection)throw new InventoryReadError(503,'UPSTREAM_NOT_CONFIGURED','Inventory connection is not configured');
    const transport=createUpstreamClient('inventree',connection);
    const connectionKey=connection.baseUrl+'\0'+String(connection.updatedAt??0);
    const result=await readInventoryRoute({path:url.pathname,searchParams:url.searchParams,baseUrl:connection.baseUrl,transport,signal:controller.signal,readCache,connectionKey});
    if(!res.destroyed)send(res,200,result);
  }catch(error){
    const mapped=error instanceof InventoryReadError?error:error?.code==='AUTH_REQUIRED'?new InventoryReadError(401,'AUTH_REQUIRED','Administrator authentication required'):new InventoryReadError(502,'UPSTREAM_UNAVAILABLE','Inventory service is unavailable');
    if(!res.destroyed&&!res.headersSent)send(res,mapped.status,{code:mapped.code,message:mapped.message,correlationId:requestId});
  }finally{res.off('close',close)}
  return true;
}


export async function readAssociationBaseline({baseUrl,transport,signal,instanceId,reviews}){
  if(typeof instanceId!=='string'||!instanceId.trim()||instanceId.length>256||!Array.isArray(reviews)||reviews.length>150||reviews.some(r=>!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).some(k=>!['templateId','name','unit','type','confirmed'].includes(k))))throw invalid();
  const active=AbortSignal.any([signal,AbortSignal.timeout(20000)]),bridge=adapterBridge(baseUrl,transport,active);
  try{
    const reader=await InvenTreeAssociationReader.open(bridge.base,'server-owned',bridge.fetchAdapter);
    const result=await reader.readCandidate(instanceId,reviews);bridge.assertComplete();return result;
  }catch(e){bridge.assertComplete();if(e instanceof InventoryReadError)throw e;throw fail()}
}
export async function handleAssociationBaseline(req,res,{url,store,requireSession,readJson,send,requestId}){
  if(url.pathname!=='/api/v1/association-baseline')return false;
  const controller=new AbortController(),close=()=>{if(!res.writableEnded)controller.abort()};res.once('close',close);
  try{
    requireSession(req,store,true);
    if(req.method!=='POST'||url.search||url.hash)throw invalid();
    const body=await readJson(req);
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['instanceId','reviews'].includes(k)))throw invalid();
    const connection=store.connection('inventree');if(!connection)throw new InventoryReadError(503,'UPSTREAM_NOT_CONFIGURED','Inventory connection is not configured');
    const result=await readAssociationBaseline({baseUrl:connection.baseUrl,transport:createUpstreamClient('inventree',connection),signal:controller.signal,instanceId:body.instanceId,reviews:body.reviews});
    if(!res.destroyed)send(res,200,result);
  }catch(e){
    const status=e instanceof InventoryReadError?e.status:e?.code==='AUTH_REQUIRED'?401:['ORIGIN_REJECTED','CSRF_REJECTED'].includes(e?.code)?403:502;
    if(!res.destroyed&&!res.headersSent)send(res,status,{code:e instanceof InventoryReadError?e.code:status===401?'AUTH_REQUIRED':status===403?'REQUEST_REJECTED':'UPSTREAM_UNAVAILABLE',message:'Association baseline could not be verified',correlationId:requestId});
  }finally{res.off('close',close)}
  return true;
}
