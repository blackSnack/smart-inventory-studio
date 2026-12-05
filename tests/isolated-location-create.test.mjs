import {test} from 'node:test';import assert from 'node:assert/strict';import {IsolatedLocationCreateTransport} from '../dist/isolated-location-create.js';import {createJournal,executeNext,reconcile} from '../dist/operation-journal.js';
const cfg={base:'https://inventory.test',token:'fixture',fixtureOnly:true},op={id:'p:0',kind:'create-location',payload:{expectedAbsent:true,physicalConfirmed:true,parentId:'1',parentName:'Cabinet',name:'A-01',description:'Fixture drawer',structural:false}};
const schema={openapi:'3.0.3',paths:{'/api/stock/location/':{get:{},post:{}},'/api/stock/location/{id}/':{get:{}},'/api/stock/':{get:{}}}};
function fixture(){const rows=[{pk:1,name:'Cabinet',parent:null,structural:true}],writes=[],stock=[];let lost=false;const request=async(u,i)=>{const url=new URL(u),method=i.method??'GET';assert.equal(url.origin,'https://inventory.test');assert.equal(i.redirect,'error');if(url.pathname==='/api/schema/')return Response.json(schema);if(url.pathname==='/api/stock/'){assert.equal(url.searchParams.get('location'),'2');assert.equal(url.searchParams.get('cascade'),'false');return Response.json(stock)}if(url.pathname==='/api/stock/location/2/')return Response.json(rows.find(r=>r.pk===2));assert.equal(url.pathname,'/api/stock/location/');if(method==='GET')return Response.json(rows);assert.equal(method,'POST');const body=JSON.parse(i.body);writes.push(body);const created={pk:2,...body};rows.push(created);if(lost)throw Error('lost response');return Response.json(created,{status:201})};return {request,rows,writes,stock,lose:()=>{lost=true}}}
function store(){let j=createJournal({id:'p',instanceId:'fixture',catalogHash:'c',snapshotHash:'s',approvalId:'a',operations:[op]});return {read:async()=>structuredClone(j),compareAndSet:async(id,rev,next)=>{if(id!==j.plan.id||rev!==j.revision)return false;j=structuredClone(next);return true}}}
test('create approved location and verify ID, tree and stock; no replay',async()=>{const f=fixture(),t=await IsolatedLocationCreateTransport.open(cfg,f.request);assert.equal((await executeNext(store(),t,'p','fixture')).steps[0].state,'verified');assert.deepEqual(f.writes,[{name:'A-01',description:'Fixture drawer',parent:1,structural:false,external:false}]);await assert.rejects(t.send(op));f.stock.push({pk:1,location:2,quantity:'1'});assert.equal((await t.observe(op)).status,'blocked');assert.equal(f.writes.length,1)});
test('sibling collision, wrong parent, missing physical approval and nonfixture origin block creation',async()=>{const f=fixture(),t=await IsolatedLocationCreateTransport.open(cfg,f.request);f.rows.push({pk:3,name:'a-01',parent:1,structural:false});await assert.rejects(t.send(op),/sibling/);f.rows.pop();f.rows[0].structural=false;await assert.rejects(t.send({...op,id:'x'}),/parent/);await assert.rejects(t.send({...op,id:'y',payload:{...op.payload,physicalConfirmed:false}}));assert.equal(f.writes.length,0);await assert.rejects(IsolatedLocationCreateTransport.open({...cfg,base:'https://production.example.com'},f.request))});
test('lost response remains unknown and never retries a create',async()=>{const f=fixture(),t=await IsolatedLocationCreateTransport.open(cfg,f.request),s=store();f.lose();assert.equal((await executeNext(s,t,'p','fixture')).steps[0].state,'unknown');assert.equal((await reconcile(s,t,'p','fixture')).steps[0].state,'unknown');await assert.rejects(executeNext(s,t,'p','fixture'));assert.equal(f.writes.length,1)});

test('official location responses need no invented exclusion field; contradictory extension fails readback',async()=>{const f=fixture(),t=await IsolatedLocationCreateTransport.open(cfg,f.request);assert.equal((await executeNext(store(),t,'p','fixture')).steps[0].state,'verified');assert.equal(Object.hasOwn(f.writes[0],'exclude_from_stock'),false);f.rows.find(r=>r.pk===2).exclude_from_stock=true;assert.equal((await t.observe(op)).status,'blocked');assert.equal(f.writes.length,1)});

test('allowNonStructuralParent permits creating leaf under empty non-structural container and rejects stocked parent',async()=>{
 const rows=[{pk:1,name:'Box L1',parent:null,structural:false}],writes=[],parentStock=[];
 const request=async(u,i)=>{
  const url=new URL(u),method=i.method??'GET';
  if(url.pathname==='/api/schema/')return Response.json(schema);
  if(url.pathname==='/api/stock/')return Response.json(url.searchParams.get('location')==='1'?parentStock:[]);
  if(url.pathname==='/api/stock/location/2/')return Response.json(rows.find(r=>r.pk===2));
  assert.equal(url.pathname,'/api/stock/location/');
  if(method==='GET')return Response.json(rows);
  const body=JSON.parse(i.body);writes.push(body);const created={pk:2,...body};rows.push(created);return Response.json(created,{status:201});
 };
 const t=await IsolatedLocationCreateTransport.open(cfg,request);
 const allowedOp={id:'p:ns',kind:'create-location',payload:{expectedAbsent:true,physicalConfirmed:true,parentId:'1',parentName:'Box L1',name:'6-1',description:'Drawer',structural:false,allowNonStructuralParent:true}};
 let j=createJournal({id:'p2',instanceId:'fixture',catalogHash:'c',snapshotHash:'s',approvalId:'a',operations:[allowedOp]});
 const st={read:async()=>structuredClone(j),compareAndSet:async(id,rev,next)=>{if(id!==j.plan.id||rev!==j.revision)return false;j=structuredClone(next);return true}};
 assert.equal((await executeNext(st,t,'p2','fixture')).steps[0].state,'verified');
 assert.equal(writes.length,1);
 parentStock.push({pk:9,location:1,quantity:'5'});
 await assert.rejects(t.send({...allowedOp,id:'p:ns2',payload:{...allowedOp.payload,name:'6-2'}}),/holds stock/);
 assert.equal((await t.observe(allowedOp)).status,'blocked');
 await assert.rejects(t.send({...allowedOp,id:'p:ns3',payload:{...allowedOp.payload,structural:true,name:'6-3'}}),/invalid location approval/);
});
