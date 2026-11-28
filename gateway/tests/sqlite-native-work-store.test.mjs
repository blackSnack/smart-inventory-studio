import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {BrowserNativeWorkflow,browserPreparationHash} from '../../dist/browser-native-workflow.js';
import {GatewayStore} from '../src/gateway-store.mjs';
const catalog=JSON.parse(readFileSync(new URL('../../catalog/electronic-parts.json',import.meta.url)));
const base='http://127.0.0.1:8123/';
const approval=async p=>({preparationSha256:await browserPreparationHash(p),disposableConfirmed:true,visibilityConfirmed:true,exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,sourceAndMappingConfirmed:true,writeAuthorized:true});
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

async function database(t){
  const dir=await mkdtemp(join(tmpdir(),'native-work-'));
  let db=await GatewayStore.open(dir);
  t.after(async()=>{db?.close();await rm(dir,{recursive:true,force:true})});
  return {store:()=>db.nativeWorkStore(),async restart(){db.close();db=await GatewayStore.open(dir)},async downgrade(){db.close();db=null;const raw=new DatabaseSync(join(dir,'gateway.sqlite'));raw.exec('DROP TABLE gateway_native_queues; DROP TABLE gateway_native_work; PRAGMA user_version=2');raw.close();db=await GatewayStore.open(dir)}};
}
for(const legacy of [false,true])test('server-owned immutable preparation and durable native receipt API '+(legacy?232:570),async t=>{
  const db=await database(t);
  const f=fixture(legacy),runner=await BrowserNativeWorkflow.open(base,'fixture',catalog,f.request);
  const p=await runner.prepare(input),a=await approval(p);
  await assert.rejects(runner.execute(p,a,db.store()),/not found/);
  const saved=await db.store().savePrepared(p);assert.equal(saved.preparationSha256,a.preparationSha256);
  assert.equal(db.store().lookup(input.id).state,'prepared');assert.equal(db.store().listAll().length,1);
  const otherScope={...p,scope:'disposable:http://127.0.0.1:8124/',prepared:{...p.prepared,value:{...p.prepared.value,base:'http://127.0.0.1:8124/'}}};
  await assert.rejects(db.store().savePrepared(otherScope),/duplicate ID/);
  assert.equal(f.writes.length,0);
  await db.restart();
  const restored=await db.store().getPrepared(runner.scope,input.id);
  // The existing journal codec normalizes null-prototype maps; exact canonical approval hash is the contract.
  assert.equal(await browserPreparationHash(restored),a.preparationSha256);
  await assert.rejects(runner.execute({...p,input:{...p.input,payload:{...p.input.payload,quantity:9}}},a,db.store()));
  assert.equal(f.writes.length,0);
  assert.equal((await runner.execute(restored,a,db.store())).status,'verified');
  const productionEvidence={approvalId:'synthetic-review',schemaSha256:'a'.repeat(64),actorId:'1'};
  const production={...p,id:'production-fixture',scope:'production:https://inventory.example/',productionEvidenceSha256:'b'.repeat(64),
    input:{...p.input,id:'production-fixture'},prepared:{...p.prepared,value:{...p.prepared.value,base:'https://inventory.example/'}}};
  await db.store().savePrepared(production,productionEvidence);
  assert.deepEqual(db.store().lookup('production-fixture').productionEvidence,productionEvidence);
  assert.throws(()=>db.store().change(production.scope,production.id,row=>({next:{...row,productionEvidence:{approvalId:'changed'}}})),/production evidence/);
  await db.restart();
  assert.equal((await db.store().get(runner.scope,input.id)).state,'verified');
  await assert.rejects(runner.execute(p,a,db.store()));
  assert.equal(f.writes.length,1);
});
test('concurrent reservation, lost acknowledgement, restart and readback never replay',async t=>{
  const db=await database(t),f=fixture(),runner=await BrowserNativeWorkflow.open(base,'fixture',catalog,f.request);
  const p=await runner.prepare(input),a=await approval(p);
  await db.store().savePrepared(p);
  f.lose();
  const outcomes=await Promise.allSettled([runner.execute(p,a,db.store()),runner.execute(p,a,db.store())]);
  assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(f.writes.length,1);assert.equal((await db.store().get(runner.scope,input.id)).state,'unknown');
  await db.restart();
  const reopened=await BrowserNativeWorkflow.open(base,'fixture',catalog,f.request);
  assert.equal((await reopened.recover(input.id,db.store())).status,'unknown');
  await assert.rejects(db.store().abandonUnsent(runner.scope,input.id));
  const next=await reopened.prepare({...input,id:'other'});
  await assert.rejects(db.store().savePrepared(next));
  assert.equal(f.writes.length,1);
});
test('migration v2, unapproved stop, immutable history and correlated acknowledgement',async t=>{
  const db=await database(t);await db.downgrade();
  const f=fixture(),runner=await BrowserNativeWorkflow.open(base,'fixture',catalog,f.request),p=await runner.prepare(input);
  await db.store().savePrepared(p);
  await db.store().abandonUnsent(runner.scope,input.id);
  assert.equal((await db.store().status(runner.scope,input.id)).state,'cancelled');
  await assert.rejects(db.store().savePrepared(p));
  const next=await runner.prepare({...input,id:'other'});
  await db.store().savePrepared(next);
  await db.store().admit({preparation:next,approval:await approval(next),state:'reviewed'});
  assert.equal(await db.store().claim(runner.scope,next.id,'a'.repeat(64)),true);
  assert.equal(await db.store().claim(runner.scope,next.id,'a'.repeat(64)),false);
  await assert.rejects(db.store().acknowledge(runner.scope,next.id,'b'.repeat(64),{stockId:'10'}));
  await assert.rejects(db.store().finish(runner.scope,next.id,{status:'verified',reason:'fixture',serverAuditRequired:true,productionWriteAllowed:false}));
  await db.store().acknowledge(runner.scope,next.id,'a'.repeat(64),{stockId:'10'});
  await assert.rejects(db.store().acknowledge(runner.scope,next.id,'a'.repeat(64),{stockId:'11'}));
  await db.store().finish(runner.scope,next.id,{status:'verified',reason:'fixture',serverAuditRequired:true,productionWriteAllowed:false});
  assert.equal((await db.store().get(runner.scope,next.id)).ack.stockId,'10');
  assert.equal(f.writes.length,0);
});

test('native queues survive restart, require exact head and only advance after verified writes',async t=>{
  const db=await database(t),f=fixture(),runner=await BrowserNativeWorkflow.open(base,'fixture',catalog,f.request),scope=runner.scope;
  const second={...input,id:'receipt:2'};
  db.store().saveQueue(scope,[input,second]);await db.restart();
  assert.equal(db.store().getQueue(scope).length,2);
  const p=await runner.prepare(input),other=await runner.prepare(second);
  await assert.rejects(db.store().savePrepared(other,undefined,second),/queue head/);
  await db.store().savePrepared(p,undefined,input);assert.equal(db.store().resumeQueue(scope).length,2);
  await assert.rejects(db.store().savePrepared(other,undefined,second),/queue head/);
  assert.equal((await runner.execute(p,await approval(p),db.store())).status,'verified');
  assert.equal(db.store().resumeQueue(scope)[0].id,second.id);
  const p2=await runner.prepare(second);await db.store().savePrepared(p2,undefined,second);
  db.store().stopQueue(scope,second.id);assert.equal(db.store().getQueue(scope).length,0);
  await assert.rejects(db.store().savePrepared(await runner.prepare({...second,id:'stale'}),undefined,{...second,id:'stale'},true),/queue head/);
  assert.equal((await db.store().status(scope,second.id)).state,'cancelled');assert.equal(f.writes.length,1);
});
