import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {BrowserNativeWorkflow,browserPreparationHash,resolveNativeQueueItem} from '../dist/browser-native-workflow.js';
const catalog=JSON.parse(readFileSync(new URL('../catalog/electronic-parts.json',import.meta.url)));
const base='http://127.0.0.1:8123/';
const approval=async p=>({preparationSha256:await browserPreparationHash(p),disposableConfirmed:true,visibilityConfirmed:true,exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,sourceAndMappingConfirmed:true,writeAuthorized:true});
function memory(){
 const rows=new Map(),key=(s,i)=>s+'|'+i;
 return {async admit(r){const k=key(r.preparation.scope,r.preparation.id);if(rows.has(k)||[...rows.values()].some(x=>x.preparation.scope===r.preparation.scope&&['reviewed','sent','unknown'].includes(x.state)))throw Error('pending');rows.set(k,structuredClone(r))},async get(s,i){return structuredClone(rows.get(key(s,i)))},async list(s){return structuredClone([...rows.values()].filter(x=>x.preparation.scope===s))},async claim(s,i,b){const r=rows.get(key(s,i));if(r?.state!=='reviewed')return false;r.state='sent';r.ackBinding=b;return true},async acknowledge(s,i,b,ack){const r=rows.get(key(s,i));if(r.state!=='sent'||r.ackBinding!==b||r.ack!==undefined)throw Error('ack');r.ack=structuredClone(ack)},async finish(s,i,result){const r=rows.get(key(s,i));r.state=result.status;r.result=result},async abandonUnsent(s,i){const r=rows.get(key(s,i));if(r.state!=='reviewed')throw Error('already sent');r.state='blocked'}};
}
function fixture(legacy=false){
 const stock=[{pk:9,part:42,location:2,quantity:'10',batch:'B',serial:null,status:10}],writes=[];
 const schema={openapi:'3.0.3',paths:{'/api/part/{id}/':{get:{}},'/api/stock/location/':{get:{}},'/api/stock/':{get:{},post:{}},...(legacy?{'/api/stock/location/{id}/':{get:{}}}:{})}};
 const locations=[{pk:1,name:'root',parent:null,structural:true,external:false},{pk:2,name:'leaf',parent:1,structural:false,external:false}];
 let actor=1,lost=false;
 const request=async(u,i={})=>{const url=new URL(u),method=i.method??'GET';assert.equal(url.origin,'http://127.0.0.1:8123');assert.equal(new Headers(i.headers).get('Authorization'),'Token fixture');assert.equal(i.redirect,'error');
  if(url.pathname==='/api/')return Response.json({server:'InvenTree',version:legacy?'0.16.7':'1.7.4',apiVersion:legacy?232:570});
  if(url.pathname==='/api/user/me/')return Response.json({pk:actor});
  if(url.pathname==='/api/schema/')return Response.json(schema);
  if(url.pathname==='/api/part/42/')return Response.json({pk:42,name:'Part',IPN:'P42',category:11,active:true,trackable:false,virtual:false});
  if(url.pathname==='/api/stock/location/')return Response.json(locations);
  if(legacy&&/^\/api\/stock\/location\/[12]\/$/.test(url.pathname))return Response.json(locations.find(l=>String(l.pk)===url.pathname.split('/')[4]));
  assert.equal(url.pathname,'/api/stock/');if(method==='GET')return Response.json(stock);
  const body=JSON.parse(i.body);writes.push(body);const created={pk:10,...body,batch:null,serial:null,status:10};stock.push(created);if(lost)throw Error('lost');return Response.json(legacy?created:[created],{status:201});
 };
 return {request,stock,writes,changeActor(){actor=2},lose(){lost=true}};
}
const input={id:'receipt:1',kind:'receive-existing-part',payload:{partId:'42',locationId:'2',quantity:3}};
test('browser preparation binds actor, schema and exact approval; direct nonloopback write mode rejected',async()=>{
 const f=fixture(),runner=await BrowserNativeWorkflow.open(base,'fixture',catalog,f.request),store=memory(),p=await runner.prepare(input),a=await approval(p);
 assert.equal(p.executionAllowed,false);assert.equal(f.writes.length,0);
 await assert.rejects(BrowserNativeWorkflow.open('https://production.example.com','fixture',catalog,f.request));
 await assert.rejects(runner.execute(p,{...a,writeAuthorized:false},store));
 await assert.rejects(runner.execute({...p,input:{...input,payload:{...input.payload,quantity:9}}},a,store));
 f.changeActor();await assert.rejects(runner.execute(p,a,store));assert.equal(f.writes.length,0);
});
test('native browser receipt writes once, stores exact acknowledgement, blocks repeated operation',async()=>{
 const f=fixture(),runner=await BrowserNativeWorkflow.open(base,'fixture',catalog,f.request),store=memory(),p=await runner.prepare(input),a=await approval(p);
 assert.equal((await runner.execute(p,a,store)).status,'verified');assert.deepEqual(f.writes,[{part:42,location:2,quantity:3}]);
 assert.equal((await store.get(runner.scope,input.id)).state,'verified');await assert.rejects(runner.execute(p,a,store));assert.equal(f.writes.length,1);
});
test('loss remains unknown, reconnect observes without replay and unresolved operation blocks new admission',async()=>{
 const f=fixture(),runner=await BrowserNativeWorkflow.open(base,'fixture',catalog,f.request),store=memory(),p=await runner.prepare(input),a=await approval(p);f.lose();
 assert.equal((await runner.execute(p,a,store)).status,'unknown');
 const reopened=await BrowserNativeWorkflow.open(base,'fixture',catalog,f.request);
 assert.equal((await reopened.recover(input.id,store)).status,'unknown');const next=await reopened.prepare({...input,id:'other'});
 await assert.rejects(reopened.execute(next,await approval(next),store));assert.equal(f.writes.length,1);
});

test('dependent receipt accepts only the verified exact creation acknowledgement',async()=>{const store=memory(),scope='disposable:'+base,item={id:'receipt:new',kind:'after-part-create',createId:'part:new',ipn:'NEW',locationId:'2',quantity:4};await assert.rejects(resolveNativeQueueItem(item,scope,store));await store.admit({state:'reviewed',preparation:{scope,id:'part:new',input:{id:'part:new',kind:'create-part',payload:{ipn:'NEW'}}}});await store.claim(scope,'part:new','a'.repeat(64));await store.acknowledge(scope,'part:new','a'.repeat(64),{stockId:'99'});await assert.rejects(resolveNativeQueueItem(item,scope,store));await store.finish(scope,'part:new',{status:'verified'});assert.deepEqual(await resolveNativeQueueItem(item,scope,store),{id:'receipt:new',kind:'receive-existing-part',payload:{partId:'99',locationId:'2',quantity:4,expectedIpn:'NEW'}});await assert.rejects(resolveNativeQueueItem({...item,ipn:'WRONG'},scope,store))});

test('232 disposable browser connects, binds API version and executes reviewed receipt without production activation',async()=>{
 const f=fixture(true),runner=await BrowserNativeWorkflow.open(base,'fixture',catalog,f.request),store=memory();
 const info=await runner.probe();assert.equal(info.apiVersion,232);assert.equal(info.version,'0.16.7');assert.equal(info.writeEnabled,false);
 const p=await runner.prepare(input),a=await approval(p);assert.equal(p.target.apiVersion,232);assert.equal(p.prepared.value.apiVersion,232);
 assert.equal((await runner.execute(p,a,store)).status,'verified');
 assert.deepEqual(f.writes,[{part:42,location:2,quantity:3}]);
 await assert.rejects(runner.execute(p,a,store));assert.equal(f.writes.length,1);
});

test('dependent transfer and receipt after location creation accept only verified exact create-location ack',async()=>{
 const store=memory(),scope='disposable:'+base;
 const locInput={id:'loc:new',kind:'operation',payload:{id:'loc:new',kind:'create-location',payload:{expectedAbsent:true,physicalConfirmed:true,parentId:'1',parentName:'Box',name:'6-1',description:'Drawer',structural:false,allowNonStructuralParent:true}}};
 const txItem={id:'tx:1',kind:'after-location-transfer',createId:'loc:new',parentId:'1',locationName:'6-1',sourceId:'2',stockItemId:'9',partId:'42',quantity:'5',splitConfirmed:true};
 const rcItem={id:'rc:1',kind:'after-location-receipt',createId:'loc:new',parentId:'1',locationName:'6-1',partId:'42',quantity:4};
 await assert.rejects(resolveNativeQueueItem(txItem,scope,store),/location/);
 await assert.rejects(resolveNativeQueueItem(rcItem,scope,store),/location/);
 await store.admit({state:'reviewed',preparation:{scope,id:'loc:new',input:locInput}});
 await store.claim(scope,'loc:new','b'.repeat(64));
 await store.acknowledge(scope,'loc:new','b'.repeat(64),{id:'88'});
 await assert.rejects(resolveNativeQueueItem(txItem,scope,store),/location/);
 await store.finish(scope,'loc:new',{status:'verified'});
 assert.deepEqual(await resolveNativeQueueItem(txItem,scope,store),{id:'tx:1',kind:'operation',payload:{id:'tx:1',kind:'transfer-stock',payload:{physicalConfirmed:true,sourceId:'2',targetId:'88',stockItemId:'9',partId:'42',quantity:'5',splitConfirmed:true}}});
 assert.deepEqual(await resolveNativeQueueItem(rcItem,scope,store),{id:'rc:1',kind:'receive-existing-part',payload:{partId:'42',locationId:'88',quantity:4}});
 await assert.rejects(resolveNativeQueueItem({...txItem,locationName:'6-2'},scope,store),/mismatch/);
 // Also test after-part-and-location-receipt
 const bothItem={id:'rc:both',kind:'after-part-and-location-receipt',createPartId:'part:new',ipn:'NEW-1',createLocationId:'loc:new',parentId:'1',locationName:'6-1',quantity:10};
 await assert.rejects(resolveNativeQueueItem(bothItem,scope,store),/Part/);
 await store.admit({state:'reviewed',preparation:{scope,id:'part:new',input:{id:'part:new',kind:'create-part',payload:{ipn:'NEW-1'}}}});
 await store.claim(scope,'part:new','c'.repeat(64));
 await store.acknowledge(scope,'part:new','c'.repeat(64),{stockId:'77'});
 await store.finish(scope,'part:new',{status:'verified'});
 assert.deepEqual(await resolveNativeQueueItem(bothItem,scope,store),{id:'rc:both',kind:'receive-existing-part',payload:{partId:'77',locationId:'88',quantity:10,expectedIpn:'NEW-1'}});
});
