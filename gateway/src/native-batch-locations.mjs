import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {validateCatalog} from '../../dist/catalog.js';
import {nativeApiVersion} from '../../dist/native-api-version.js';
import {authorizeProductionNativeTarget} from '../../dist/native-production-authorization.js';
import {createNativeOperationClient,normalizeUpstreamBase} from './upstream-client.mjs';

const MAX_RESPONSE=16*1024*1024,CACHE_TTL_MS=5*60*1000,MAX_SCHEMA_CACHE=16,BATCH_CONCURRENCY=5,CREATE_CONCURRENCY=2,DELETE_CONCURRENCY=1,MAX_BATCH_ITEMS=100;
const idPattern=/^[1-9]\d{0,17}$/;
const pendingRow=row=>['prepared','reviewed','sent','unknown'].includes(row.state)||row.state==='blocked'&&row.ackBinding!==undefined;
const isPlainObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const exactKeys=(value,allowed,required=[])=>isPlainObject(value)&&Object.keys(value).every(k=>allowed.includes(k))&&required.every(k=>Object.hasOwn(value,k));

function waitRetryMs(ms,signal){
  if(signal?.aborted)return Promise.resolve();
  return new Promise(resolve=>{
    const timer=setTimeout(()=>{signal?.removeEventListener('abort',onAbort);resolve()},ms);
    const onAbort=()=>{clearTimeout(timer);resolve()};
    signal?.addEventListener('abort',onAbort,{once:true});
  });
}

function routeFail(status,code,message){
  const err=new Error(message);
  err.status=status;err.code=code;err.isNativeRouteError=true;
  return err;
}
function pruneMap(map,max){
  while(map.size>max){
    const oldest=map.keys().next().value;
    if(oldest===undefined)break;
    map.delete(oldest);
  }
}
export async function runBounded(items,limit,fn){
  const results=new Array(items.length);
  let next=0;
  const count=Math.min(Math.max(1,limit),items.length);
  await Promise.all(Array.from({length:count},async()=>{
    while(next<items.length){
      const i=next++;
      results[i]=await fn(items[i],i);
    }
  }));
  return results;
}
async function fetchJson(transport,path,{method='GET',query,body,signal}={}){
  const res=await transport.request(path,{method,signal,...(query?{query}:{}),...(body!==undefined?{body}:{})});
  const text=res.status===204?'':await res.text();
  let data=null;
  if(text){
    try{data=JSON.parse(text)}catch{data=text}
  }
  return {ok:res.ok,status:res.status,data,text};
}
async function fetchAllPages(transport,path,baseQuery,signal){
  const out=[];
  let offset=0;
  for(let page=0;page<100;page++){
    const query={...baseQuery,...(page>0?{limit:'100',offset:String(offset)}:{})};
    const r=await fetchJson(transport,path,{method:'GET',query,signal});
    if(!r.ok)throw routeFail(502,'NATIVE_OPERATION_FAILED',`Upstream read ${path} failed (${r.status})`);
    if(Array.isArray(r.data))return r.data;
    if(!r.data||!Array.isArray(r.data.results))throw routeFail(502,'NATIVE_OPERATION_FAILED',`Invalid list response from ${path}`);
    out.push(...r.data.results);
    if(!r.data.next||r.data.results.length===0)break;
    offset+=r.data.results.length;
    if(out.length>=10000)break;
  }
  return out;
}
function normLoc(r){
  if(!r||typeof r!=='object'||Array.isArray(r))throw routeFail(502,'NATIVE_OPERATION_FAILED','Invalid upstream location record');
  const pk=r.pk;
  const id=typeof pk==='number'&&Number.isSafeInteger(pk)?String(pk):typeof pk==='string'?pk:'';
  if(!idPattern.test(id))throw routeFail(502,'NATIVE_OPERATION_FAILED','Invalid upstream location ID');
  const p=r.parent;
  const parentId=p===null||p===undefined?null:(typeof p==='number'&&Number.isSafeInteger(p)?String(p):typeof p==='string'?p:'');
  if(parentId!==null&&!idPattern.test(parentId))throw routeFail(502,'NATIVE_OPERATION_FAILED','Invalid upstream parent ID');
  return {id,name:String(r.name??''),parentId,structural:Boolean(r.structural)};
}
function sameLocationSet(a,b){
  if(a.length!==b.length)return false;
  const sortFn=(x,y)=>(x.id<y.id?-1:x.id>y.id?1:0);
  const sa=[...a].sort(sortFn),sb=[...b].sort(sortFn);
  for(let i=0;i<sa.length;i++){
    if(sa[i].id!==sb[i].id||sa[i].name!==sb[i].name||sa[i].parentId!==sb[i].parentId||sa[i].structural!==sb[i].structural)return false;
  }
  return true;
}
function extractUpstreamError(r,fallback){
  if(r.data&&typeof r.data==='object'){
    for(const k of ['detail','non_field_errors','name','parent']){
      const v=r.data[k];
      if(typeof v==='string'&&v.trim())return v.trim();
      if(Array.isArray(v)&&v.length&&typeof v[0]==='string')return v[0];
    }
  }
  return `${fallback} (HTTP ${r.status})`;
}

async function verifyBatchContext({connection,mode,contextValue,signal,readCache,catalogUrl}){
  const catalog=validateCatalog(JSON.parse(await readFile(catalogUrl,'utf8')));
  const options={timeoutMs:20000,maxResponseBytes:MAX_RESPONSE};
  let transport,scope,productionTarget;
  if(mode==='disposable'){
    const base=normalizeUpstreamBase(connection.baseUrl,connection.allowInsecureHttpOnPrivateNetwork??false);
    transport=createNativeOperationClient(connection,{disposableConfirmed:true},options);
    scope='disposable:'+base;
  }else if(mode==='production'){
    productionTarget=await authorizeProductionNativeTarget(connection.baseUrl,catalog,contextValue.productionEvidence,true);
    transport=createNativeOperationClient(connection,{productionTarget},options);
    scope='production:'+productionTarget.base;
  }else{
    throw routeFail(400,'INVALID_OPERATION_MODE','Unknown native operation mode');
  }
  const [rApi,rMe]=await Promise.all([
    fetchJson(transport,'api/',{signal}),
    fetchJson(transport,'api/user/me/',{signal}),
  ]);
  if(!rApi.ok||!rMe.ok)throw routeFail(502,'NATIVE_OPERATION_FAILED','Failed to verify InvenTree server version or actor');
  const apiVersion=nativeApiVersion(rApi.data);
  const actorId=String(rMe.data?.pk??rMe.data?.id??'');
  if(!(/^[1-9]\d{0,15}$/).test(actorId)||!Number.isSafeInteger(Number(actorId)))throw routeFail(502,'NATIVE_OPERATION_FAILED','Invalid InvenTree actor ID');
  const versionCacheKey=connection.baseUrl+'\0'+String(connection.updatedAt??0)+'\0'+String(apiVersion)+'\0'+String(rApi.data?.version??'');
  let schemaText=null;
  const cached=readCache?.schemas?.get(versionCacheKey);
  if(cached&&cached.expiresAt>Date.now())schemaText=cached.text;
  if(schemaText===null){
    const rSchema=await transport.request('api/schema/',{method:'GET',query:{format:'json'},signal});
    if(!rSchema.ok)throw routeFail(502,'NATIVE_OPERATION_FAILED',`Failed to fetch OpenAPI schema (HTTP ${rSchema.status})`);
    schemaText=await rSchema.text();
    if(readCache?.schemas){
      readCache.schemas.set(versionCacheKey,{text:schemaText,expiresAt:Date.now()+CACHE_TTL_MS});
      pruneMap(readCache.schemas,MAX_SCHEMA_CACHE);
    }
  }
  let schema;
  try{schema=JSON.parse(schemaText)}catch{throw routeFail(502,'NATIVE_OPERATION_FAILED','Invalid upstream OpenAPI schema JSON')}
  if(productionTarget){
    const schemaSha256=createHash('sha256').update(schemaText,'utf8').digest('hex');
    if(apiVersion!==productionTarget.apiVersion||actorId!==productionTarget.actorId||schemaSha256!==productionTarget.schemaSha256){
      throw routeFail(403,'PRODUCTION_EVIDENCE_MISMATCH','Upstream actor, API version, or OpenAPI schema changed');
    }
  }
  return {transport,scope,apiVersion,actorId,schema};
}

export async function handleBatchCreateLocations({body,connection,mode,contextValue,work,signal,readCache,catalogUrl}){
  if(!exactKeys(body,['mode','disposableConfirmed','productionActivationConfirmed','productionEvidence','physicalConfirmed','items'],['mode','physicalConfirmed','items'])||body.physicalConfirmed!==true){
    throw routeFail(400,'INVALID_OPERATION_REQUEST','Explicit physical confirmation and items array are required');
  }
  if(!Array.isArray(body.items)||body.items.length===0||body.items.length>MAX_BATCH_ITEMS){
    throw routeFail(400,'INVALID_OPERATION_REQUEST',`Batch location create accepts 1 to ${MAX_BATCH_ITEMS} items`);
  }
  const normalizedItems=[];
  const seenKeys=new Set();
  for(let i=0;i<body.items.length;i++){
    const raw=body.items[i];
    if(!exactKeys(raw,['parentId','name','description','structural','allowNonStructuralParent'],['name'])){
      throw routeFail(400,'INVALID_OPERATION_REQUEST',`Invalid location item at index ${i}`);
    }
    if(raw.structural!==undefined&&raw.structural!==false){
      throw routeFail(400,'INVALID_OPERATION_REQUEST','Batch location create only supports non-structural storage compartments');
    }
    const parentId=raw.parentId===undefined||raw.parentId===null||raw.parentId===''?null:String(raw.parentId);
    if(parentId!==null&&!idPattern.test(parentId))throw routeFail(400,'INVALID_OPERATION_REQUEST',`Invalid parentId at index ${i}`);
    const name=typeof raw.name==='string'?raw.name.trim():'';
    if(!name||name.length>100)throw routeFail(400,'INVALID_OPERATION_REQUEST',`Invalid location name at index ${i}`);
    const description=typeof raw.description==='string'&&raw.description.trim()?raw.description.trim().slice(0,250):'Studio warehouse compartment';
    const allowNonStructuralParent=raw.allowNonStructuralParent===true;
    const dupKey=`${parentId??''}\0${name.toLowerCase()}`;
    if(seenKeys.has(dupKey))throw routeFail(400,'INVALID_OPERATION_REQUEST',`Duplicate location in batch: ${name}`);
    seenKeys.add(dupKey);
    normalizedItems.push({index:i,parentId,name,description,allowNonStructuralParent});
  }

  const ctx=await verifyBatchContext({connection,mode,contextValue,signal,readCache,catalogUrl});
  if(work.rows(ctx.scope).some(pendingRow)||work.getQueue(ctx.scope).length>0){
    throw routeFail(409,'NATIVE_OPERATION_CONFLICT','Another native operation is pending; resolve it before running batch create');
  }
  const locPathObj=ctx.schema?.paths?.['/api/stock/location/'];
  if(!locPathObj?.get||!locPathObj?.post)throw routeFail(501,'NATIVE_UNSUPPORTED','Upstream OpenAPI schema does not declare location create');

  // 1x pre-flight location tree snapshot
  const before=(await fetchAllPages(ctx.transport,'api/stock/location/',{},signal)).map(normLoc);
  const byId=new Map(before.map(l=>[l.id,l]));
  const existingKeys=new Set(before.map(l=>`${l.parentId??''}\0${l.name.toLowerCase()}`));

  const nonStructuralParents=new Set();
  const conflicts=[];
  for(const item of normalizedItems){
    if(item.parentId!==null){
      const parent=byId.get(item.parentId);
      if(!parent)throw routeFail(404,'PARENT_NOT_FOUND',`Parent location ${item.parentId} does not exist`);
      if(!parent.structural){
        if(!item.allowNonStructuralParent)throw routeFail(409,'NON_STRUCTURAL_PARENT',`Parent location ${parent.name} is non-structural`);
        nonStructuralParents.add(parent.id);
      }
    }
    if(existingKeys.has(`${item.parentId??''}\0${item.name.toLowerCase()}`))conflicts.push(item.name);
  }
  if(conflicts.length>0){
    throw routeFail(409,'LOCATION_ALREADY_EXISTS',`以下格位已存在，请刷新后再试：${conflicts.slice(0,8).join('、')}${conflicts.length>8?` 等 ${conflicts.length} 项`:''}`);
  }

  // 1x stock check per unique non-structural parent (typically 1 request)
  if(nonStructuralParents.size>0){
    const parentChecks=await runBounded([...nonStructuralParents],BATCH_CONCURRENCY,async pid=>{
      const stockRows=await fetchAllPages(ctx.transport,'api/stock/',{location:pid,cascade:'false'},signal);
      return {pid,count:stockRows.length};
    });
    const nonEmpty=parentChecks.filter(x=>x.count>0);
    if(nonEmpty.length>0){
      const pName=byId.get(nonEmpty[0].pid)?.name??nonEmpty[0].pid;
      throw routeFail(409,'PARENT_HAS_STOCK',`上级库位 ${pName} 直接存放有库存记录，不能在其下新建子格`);
    }
  }

  // Creation with bounded concurrency (<= 2) to avoid InvenTree MPTT tree lock contention
  const sendCreate=async item=>{
    const wireBody={
      name:item.name,
      description:item.description,
      parent:item.parentId!==null?Number(item.parentId):null,
      structural:false,
      external:false,
    };
    try{
      const r=await fetchJson(ctx.transport,'api/stock/location/',{method:'POST',body:JSON.stringify(wireBody),signal});
      const pk=r.data?.pk;
      const newId=typeof pk==='number'&&Number.isSafeInteger(pk)?String(pk):typeof pk==='string'?pk:'';
      if(r.ok&&idPattern.test(newId)){
        return {index:item.index,name:item.name,parentId:item.parentId,ok:true,id:newId,status:r.status};
      }
      return {index:item.index,name:item.name,parentId:item.parentId,ok:false,status:r.status,error:extractUpstreamError(r,'创建失败')};
    }catch(error){
      return {index:item.index,name:item.name,parentId:item.parentId,ok:false,status:0,error:String(error?.message??'请求异常')};
    }
  };
  const beforeIds=new Set(before.map(l=>l.id));
  const postResults=await runBounded(normalizedItems,CREATE_CONCURRENCY,sendCreate);

  // Unified readback snapshot + serial retry for confirmed-absent transient 5xx items
  let after=(await fetchAllPages(ctx.transport,'api/stock/location/',{},signal)).map(normLoc);
  const reconcileCreates=(results,snapshot)=>{
    const bySnapId=new Map(snapshot.map(l=>[l.id,l]));
    const newByKey=new Map(snapshot.filter(l=>!beforeIds.has(l.id)).map(l=>[`${l.parentId??''}\0${l.name.toLowerCase()}`,l]));
    const verified=[],unresolved=[];
    for(const res of results){
      const row=res.ok?bySnapId.get(res.id):newByKey.get(`${res.parentId??''}\0${res.name.toLowerCase()}`);
      if(row&&row.name===res.name&&row.parentId===res.parentId&&row.structural===false){
        verified.push({index:res.index,id:row.id,name:res.name,parentId:res.parentId});
      }else{
        unresolved.push(res);
      }
    }
    return {verified,unresolved};
  };
  let rec=reconcileCreates(postResults,after);
  const transientUnresolved=rec.unresolved.filter(r=>r.status>=500||r.status===0);
  if(transientUnresolved.length>0&&!signal?.aborted){
    await waitRetryMs(250,signal);
    const retryItems=transientUnresolved.map(r=>normalizedItems[r.index]);
    const retryResults=await runBounded(retryItems,1,sendCreate);
    const retryByIndex=new Map(retryResults.map(r=>[r.index,r]));
    const mergedResults=postResults.map(r=>retryByIndex.get(r.index)??r);
    after=(await fetchAllPages(ctx.transport,'api/stock/location/',{},signal)).map(normLoc);
    rec=reconcileCreates(mergedResults,after);
  }
  const created=rec.verified.sort((a,b)=>a.index-b.index);
  const verifiedIds=new Set(created.map(c=>c.id));
  const failed=rec.unresolved.map(res=>({
    index:res.index,
    name:res.name,
    parentId:res.parentId,
    status:res.status,
    error:res.ok?'读回校验未匹配到新建记录':res.error,
  }));
  const treeConsistent=sameLocationSet(before,after.filter(l=>!verifiedIds.has(l.id)));
  const status=failed.length===0&&treeConsistent?'verified':created.length>0?'partial':'failed';
  return {status,requested:normalizedItems.length,created,failed,treeConsistent};
}

export async function handleBatchDeleteLocations({body,connection,mode,contextValue,work,signal,readCache,catalogUrl}){
  if(!exactKeys(body,['mode','disposableConfirmed','productionActivationConfirmed','productionEvidence','physicalConfirmed','locationIds'],['mode','physicalConfirmed','locationIds'])||body.physicalConfirmed!==true){
    throw routeFail(400,'INVALID_OPERATION_REQUEST','Explicit physical confirmation and locationIds array are required');
  }
  if(!Array.isArray(body.locationIds)||body.locationIds.length===0||body.locationIds.length>MAX_BATCH_ITEMS){
    throw routeFail(400,'INVALID_OPERATION_REQUEST',`Batch location delete accepts 1 to ${MAX_BATCH_ITEMS} locationIds`);
  }
  const uniqueIds=[];
  const seen=new Set();
  for(const raw of body.locationIds){
    if(typeof raw!=='string'||!idPattern.test(raw))throw routeFail(400,'INVALID_OPERATION_REQUEST','Invalid location ID in batch delete');
    if(seen.has(raw))throw routeFail(400,'INVALID_OPERATION_REQUEST',`Duplicate location ID: ${raw}`);
    seen.add(raw);
    uniqueIds.push(raw);
  }

  const ctx=await verifyBatchContext({connection,mode,contextValue,signal,readCache,catalogUrl});
  if(work.rows(ctx.scope).some(pendingRow)||work.getQueue(ctx.scope).length>0){
    throw routeFail(409,'NATIVE_OPERATION_CONFLICT','Another native operation is pending; resolve it before deleting locations');
  }
  const paths=ctx.schema?.paths??{};
  const deleteDeclared=Object.keys(paths).some(p=>/^\/api\/stock\/location\/\{[^/]+\}\/$/.test(p)&&isPlainObject(paths[p]?.delete));
  if(!deleteDeclared)throw routeFail(501,'UNSUPPORTED_DELETE_LOCATION','当前库存服务接口不支持删除库位');

  // 1x pre-flight location tree snapshot
  const before=(await fetchAllPages(ctx.transport,'api/stock/location/',{},signal)).map(normLoc);
  const byId=new Map(before.map(l=>[l.id,l]));
  const childCount=new Map();
  for(const l of before){
    if(l.parentId!==null)childCount.set(l.parentId,(childCount.get(l.parentId)??0)+1);
  }

  const blocked=[],treeEligible=[];
  for(const id of uniqueIds){
    const loc=byId.get(id);
    if(!loc){
      blocked.push({id,code:'NOT_FOUND',message:'库位不存在或已被删除'});
      continue;
    }
    if(loc.structural){
      blocked.push({id,name:loc.name,code:'STRUCTURAL_LOCATION',message:'结构库位不可直接删除'});
      continue;
    }
    if((childCount.get(id)??0)>0){
      blocked.push({id,name:loc.name,code:'HAS_SUBLOCATIONS',message:'包含子库位，不可直接删除'});
      continue;
    }
    treeEligible.push(loc);
  }

  // Stock emptiness hard guard (no in_stock filter so historical quantity=0 records are also caught)
  if(treeEligible.length>0){
    const parentGroups=new Set();
    const rootIds=[];
    for(const loc of treeEligible){
      if(loc.parentId!==null)parentGroups.add(loc.parentId);
      else rootIds.push(loc.id);
    }
    const queryTargets=[
      ...[...parentGroups].map(pid=>({location:pid,cascade:'true'})),
      ...rootIds.map(id=>({location:id,cascade:'true'})),
    ];
    const stockPages=await runBounded(queryTargets,BATCH_CONCURRENCY,q=>fetchAllPages(ctx.transport,'api/stock/',q,signal));
    const seenStockIds=new Set();
    const countsByLocation=new Map();
    for(const rows of stockPages){
      for(const row of rows){
        const sid=String(row?.pk??'');
        if(sid&&seenStockIds.has(sid))continue;
        if(sid)seenStockIds.add(sid);
        const locId=row?.location===null||row?.location===undefined?'':String(row.location);
        if(!locId)continue;
        const entry=countsByLocation.get(locId)??{total:0,positive:0};
        entry.total++;
        if(Number(row.quantity)>0)entry.positive++;
        countsByLocation.set(locId,entry);
      }
    }
    for(const loc of treeEligible){
      const c=countsByLocation.get(loc.id)??{total:0,positive:0};
      if(c.positive>0){
        blocked.push({id:loc.id,name:loc.name,code:'HAS_STOCK',message:`存在 ${c.positive} 条在库库存，请先移库清空后再删除`});
      }else if(c.total>0){
        blocked.push({id:loc.id,name:loc.name,code:'HAS_HISTORICAL_STOCK',message:`存在 ${c.total} 条历史归零库存记录，暂不允许删除`});
      }
    }
  }

  // All-or-nothing pre-flight gate before sending any DELETE
  if(blocked.length>0){
    return {status:'blocked',requested:uniqueIds.length,deleted:[],blocked,failed:[],treeConsistent:true};
  }

  // Serial DELETE (concurrency 1) to avoid InvenTree MPTT tree lock deadlocks, with 1 retry on 5xx
  const delResults=await runBounded(treeEligible,DELETE_CONCURRENCY,async loc=>{
    try{
      let r=await fetchJson(ctx.transport,`api/stock/location/${loc.id}/`,{method:'DELETE',signal});
      if(r.status===200||r.status===204){
        return {id:loc.id,name:loc.name,parentId:loc.parentId,ok:true,status:r.status};
      }
      if(r.status>=500&&!signal?.aborted){
        await waitRetryMs(250,signal);
        r=await fetchJson(ctx.transport,`api/stock/location/${loc.id}/`,{method:'DELETE',signal});
        if(r.status===200||r.status===204||r.status===404){
          return {id:loc.id,name:loc.name,parentId:loc.parentId,ok:true,status:r.status};
        }
      }
      return {id:loc.id,name:loc.name,parentId:loc.parentId,ok:false,status:r.status,error:extractUpstreamError(r,'删除失败')};
    }catch(error){
      return {id:loc.id,name:loc.name,parentId:loc.parentId,ok:false,status:0,error:String(error?.message??'请求异常')};
    }
  });

  // 1x authoritative unified readback snapshot: any ID gone from afterIds is verified deleted
  const after=(await fetchAllPages(ctx.transport,'api/stock/location/',{},signal)).map(normLoc);
  const afterIds=new Set(after.map(l=>l.id));
  const deleted=[],failed=[],deletedIds=new Set();
  for(const res of delResults){
    if(!afterIds.has(res.id)){
      deletedIds.add(res.id);
      deleted.push({id:res.id,name:res.name,parentId:res.parentId});
    }else if(res.ok){
      failed.push({id:res.id,name:res.name,parentId:res.parentId,status:res.status,error:'读回校验显示库位仍然存在'});
    }else{
      failed.push({id:res.id,name:res.name,parentId:res.parentId,status:res.status,error:res.error});
    }
  }
  const treeConsistent=sameLocationSet(before.filter(l=>!deletedIds.has(l.id)),after);
  const status=failed.length===0&&treeConsistent?'verified':deleted.length>0?'partial':'failed';
  return {status,requested:uniqueIds.length,deleted,blocked:[],failed,treeConsistent};
}
