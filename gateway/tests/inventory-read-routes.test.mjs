import test from 'node:test';
import assert from 'node:assert/strict';
import {readInventoryRoute,createInventoryReadCache} from '../src/inventory-read-routes.mjs';

const baseUrl='https://inventory.example/prefix/';
const common=['/api/part/','/api/part/{id}/','/api/part/category/','/api/part/category/parameters/','/api/stock/location/','/api/stock/','/api/company/part/manufacturer/','/api/company/part/','/api/attachment/'];
const json=value=>Response.json(value);
function fixture(api,override){
  const legacy=api===232,parameters=legacy?'api/part/parameter/':'api/parameter/';
  const paths=Object.fromEntries([...common,'/'+parameters,'/'+parameters+'template/',legacy?'/api/stock/location/{id}/metadata/':'/api/metadata/{model}/{id}/'].map(p=>[p,{get:{}}]));
  const calls=[];
  const transport={async request(path,{method,query,signal}){
    assert.equal(method,'GET');assert.ok(signal instanceof AbortSignal);
    calls.push({path,query:Object.fromEntries(query)});
    const alternate=await override?.(path,query);
    if(alternate!==undefined)return alternate;
    if(path==='api/')return json({server:'InvenTree',version:legacy?'0.16.7':'1.7.4',apiVersion:api});
    if(path==='api/schema/')return json({openapi:'3.0.0',paths});
    const part={pk:1,name:'Synthetic resistor',description:'fixture',IPN:'FIX-1',category:3,private_field:'do not expose'};
    const other={...part,pk:2,name:'Synthetic second',IPN:'FIX-2'};
    if(path==='api/part/')return query.has('offset')?json({count:2,next:null,results:[other]}):json({count:2,next:baseUrl+'api/part/?'+new URLSearchParams([...query,['offset','1']]),results:[part]});
    if(path==='api/part/1/')return json(part);
    if(path==='api/part/category/')return json([{pk:3,name:'Resistors',parent:null}]);
    if(path===parameters+'template/')return json([{pk:5,name:'Resistance',units:'Ω',...(legacy?{}:{model_type:'part.part',enabled:true})}]);
    if(path===parameters)return json([{pk:7,template:5,data:'10k',...(legacy?{part:1}:{model_type:'part.part',model_id:1,note:''})}]);
    if(path==='api/part/category/parameters/')return json([]);
    if(['api/company/part/manufacturer/','api/company/part/','api/attachment/'].includes(path))return json([]);
    if(path==='api/stock/location/')return json([{pk:8,name:'Cabinet',parent:null,structural:true},{pk:9,name:'Leaf',parent:8,structural:false}]);
    if(path==='api/stock/')return json([{pk:10,part:1,location:9,quantity:legacy?2.5:'2.5'}]);
    if(path===(legacy?'api/stock/location/8/metadata/':'api/metadata/stocklocation/8/'))return json({metadata:{private_unmanaged:'not exposed'}});
    throw Error('unexpected path '+path);
  }};
  return {calls,transport};
}
const route=(f,path,query='')=>readInventoryRoute({path:'/api/v1/'+path,searchParams:new URLSearchParams(query),baseUrl,transport:f.transport});
for(const api of [232,570])test('API '+api+' normalized read DTOs, version/schema and bounded pagination',async()=>{
  const f=fixture(api);
  const capabilities=await route(f,'capabilities');
  assert.equal(capabilities.read,true);assert.equal(capabilities.write,false);assert.equal(capabilities.metadata,true);assert.equal(capabilities.runtimeVerified,false);
  assert.equal(capabilities.apiVersion,undefined);
  const list=await route(f,'parts','q=Synthetic&limit=1');
  assert.deepEqual(list,{items:[{id:'1',name:'Synthetic resistor',ipn:'FIX-1',description:'fixture',categoryId:'3'}],total:2,offset:0,limit:1,nextOffset:1});
  assert.equal((await route(f,'search','offset=1&limit=1')).items[0].id,'2');
  const detail=await route(f,'parts/1');
  assert.equal(detail.private_field,undefined);assert.equal(detail.parameters[0].templateId,'5');assert.equal(detail.parameters[0].value,'10k');
  assert.deepEqual((await route(f,'categories')).items,[{id:'3',name:'Resistors',parentId:null}]);
  assert.equal((await route(f,'parameters')).items[0].id,'5');
  assert.equal((await route(f,'parameters','templateId=5')).items[0].value,'10k');
  assert.equal((await route(f,'parameters','partId=1')).items[0].value,'10k');
  assert.equal((await route(f,'locations')).items.length,2);
  assert.equal((await route(f,'stock','partId=1')).items[0].quantity,'2.5');
  assert.equal((await route(f,'stock','locationId=9')).items[0].quantity,'2.5');
  assert.deepEqual(await route(f,'metadata','locationId=8'),{locationId:'8',cabinet:null});
  assert.ok(f.calls.every(c=>!c.path.includes('https:')));
  const native=api===232?'api/part/parameter/':'api/parameter/';
  assert.ok(f.calls.some(c=>c.path===native));
});
test('permission, network, malformed and timeout errors never map to empty results',async()=>{
  for(const [override,code] of [
    [path=>path==='api/part/'?new Response('private response',{status:403}):undefined,'UPSTREAM_PERMISSION_DENIED'],
    [path=>{if(path==='api/part/')throw Error('private upstream address')},'UPSTREAM_UNAVAILABLE'],
    [path=>path==='api/part/'?json({results:'bad'}):undefined,'UPSTREAM_INVALID_RESPONSE'],
    [path=>{if(path==='api/part/')throw Object.assign(Error('private timeout'),{code:'UPSTREAM_TIMEOUT'})},'UPSTREAM_TIMEOUT']
  ]){
    const f=fixture(232,override);
    await assert.rejects(route(f,'parts'),e=>e.code===code&&!e.message.includes('private'));
  }
});
test('bad query and cross-origin pagination are rejected before exposing results',async()=>{
  const f=fixture(570,path=>path==='api/part/'?json({count:2,results:[{pk:1,name:'Fixture'}],next:'https://other.example/api/part/'}):undefined);
  for(const query of ['limit=101','limit=1&limit=2','offset=-1','url=https://other.example']){
    await assert.rejects(route(f,'parts',query),e=>e.code==='INVALID_QUERY');
  }
  assert.equal(f.calls.length,0);
  await assert.rejects(route(f,'parts'),e=>e.code==='UPSTREAM_INVALID_RESPONSE');
  assert.equal(f.calls.filter(c=>c.path==='api/part/').length,1);
});

test('read cache reuses version and schema for data and capability reads, and stays fresh when includeVersion is set',async()=>{
  const f=fixture(232);
  const readCache=createInventoryReadCache();
  await readInventoryRoute({path:'/api/v1/parts',searchParams:new URLSearchParams('q=Synthetic'),baseUrl,transport:f.transport,readCache,connectionKey:'conn-1'});
  await readInventoryRoute({path:'/api/v1/parameters',searchParams:new URLSearchParams(),baseUrl,transport:f.transport,readCache,connectionKey:'conn-1'});
  await readInventoryRoute({path:'/api/v1/capabilities',searchParams:new URLSearchParams(),baseUrl,transport:f.transport,readCache,connectionKey:'conn-1'});
  const locStock=await readInventoryRoute({path:'/api/v1/stock',searchParams:new URLSearchParams('locationId=9'),baseUrl,transport:f.transport,readCache,connectionKey:'conn-1'});
  assert.deepEqual(locStock.items,[{id:'10',partId:'1',locationId:'9',quantity:'2.5'}]);
  assert.equal(f.calls.filter(c=>c.path==='api/').length,1);
  assert.equal(f.calls.filter(c=>c.path==='api/schema/').length,1);
  await readInventoryRoute({path:'/api/v1/capabilities',searchParams:new URLSearchParams(),baseUrl,transport:f.transport,readCache,connectionKey:'conn-1',includeVersion:true});
  assert.equal(f.calls.filter(c=>c.path==='api/').length,2);
  assert.equal(f.calls.filter(c=>c.path==='api/schema/').length,2);
});

test('cascaded cabinet stock route returns rootLocationId with normalized items and validates cascade param',async()=>{
  const f=fixture(570);
  const res=await route(f,'stock','locationId=8&cascade=true');
  assert.equal(res.rootLocationId,'8');
  assert.deepEqual(res.items,[{id:'10',partId:'1',locationId:'9',quantity:'2.5'}]);
  const stockCall=f.calls.find(c=>c.path==='api/stock/');
  assert.equal(stockCall.query.location,'8');
  assert.equal(stockCall.query.cascade,'true');
  assert.equal(stockCall.query.in_stock,'true');
  for(const bad of ['locationId=8&cascade=false','partId=1&cascade=true']){
    await assert.rejects(route(f,'stock',bad),e=>e.code==='INVALID_QUERY');
  }
});
