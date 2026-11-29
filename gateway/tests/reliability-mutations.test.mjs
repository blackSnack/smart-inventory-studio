// Separate from the normal-path acceptance suite. Every test starts with fresh state.
import assert from 'node:assert/strict';
import {newCabinet,replaceDrawer} from '../../dist/cabinet-layout.js';
import {splitByRatio} from '../../dist/storage-layout.js';
import {nativeLayoutMigration} from '../../dist/native-layout-migration.js';
import {initialStock,lifecycle,holdAfterApply} from './reliability-fixture.mjs';
import {scenario} from './reliability-case.mjs';

const native='/api/v1/native';
const post=(g,path,body,auth)=>g.call(path,{method:'POST',body,auth});
const prepare=(g,input,scope)=>post(g,native+'/prepare',{mode:'disposable',disposableConfirmed:true,input,...(scope?{queueScope:scope}:{})});
const approval=p=>({preparationSha256:p.body.preparationSha256,disposableConfirmed:true,visibilityConfirmed:true,exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,sourceAndMappingConfirmed:true,writeAuthorized:true});
const execute=(g,p,auth)=>post(g,native+'/'+p.body.id+'/execute',{approval:approval(p),disposableConfirmed:true},auth);
const journal=(g,id)=>g.call(native+'/'+id);
const receipt=id=>({id,kind:'receive-existing-part',payload:{partId:'42',locationId:'2',quantity:3}});
const op=(id,kind,payload)=>({id,kind:'operation',payload:{id,kind,payload}});
const move=(id,quantity,extra={})=>op(id,'transfer-stock',{physicalConfirmed:true,sourceId:'2',targetId:'3',stockItemId:'9',partId:'42',quantity,splitConfirmed:true,...extra});
const seed={...initialStock,...lifecycle},two={...seed,pk:10,location:3,quantity:'4'};
const cabinetLayout=newCabinet('cabinet-12345678-1234-1234-1234-123456789abc','Fixture cabinet',{layers:1,rows:1,cols:1},'FIX');
const compartmentId=cabinetLayout.cells[0].drawer.compartments[0].id;
const cabinetBefore={unrelated:'preserve',smart_inventory:{cabinet:{schemaVersion:1,revision:0,layout:{...cabinetLayout,cells:cabinetLayout.cells.map(x=>({...x,locationId:'2'}))},leafBindings:[{compartmentId,locationId:'2'}]}}};
const total=rows=>rows.reduce((n,r)=>n+Number(r.quantity),0);
const unknown=r=>{assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.state,'unknown');assert.match(r.body.ackBinding,/^[a-f0-9]{64}$/)};
async function noReplay(g,p,inventory,writes){
  assert.equal((await execute(g,p)).status,409);
  const observed=await post(g,native+'/'+p.body.id+'/recover',{disposableConfirmed:true});unknown(observed);
  assert.equal(inventory.writes().length,writes);
}
for(const api of [232,570]){
  scenario(api,'STOCK-08-reviewed-baseline-conflict',async({inventory,g})=>{
    const p=await prepare(g,receipt('changed-receipt'));assert.equal(p.status,201);
    const second=await g.secondClient();
    inventory.changeStock(9,{quantity:'11'});
    const changed=inventory.state(),r=await execute(g,p,second);
    assert.equal(r.status,200);assert.equal(r.body.state,'blocked');assert.equal(r.body.ackBinding,null);
    assert.equal(inventory.writes().length,0);assert.deepEqual(inventory.state(),changed);
    assert.equal((await execute(g,p)).status,409);
    // A blocked record with no reservation is terminal, not a pending write to stop.
    assert.equal((await journal(g,p.body.id)).body.state,'blocked');
    const fresh=await prepare(g,receipt('fresh-review'));assert.equal(fresh.status,201);
    assert.equal((await execute(g,fresh)).body.state,'verified');
    assert.equal(total(inventory.stock),14);assert.deepEqual(inventory.stock[0],{...initialStock,quantity:'11'});
    assert.equal((await journal(g,p.body.id)).body.state,'blocked');assert.equal(inventory.writes().length,1);
  });
  scenario(api,'ERR-02-crash-after-apply-before-ack',async({inventory,g})=>{
    const p=await prepare(g,receipt('crash-receipt'));assert.equal(p.status,201);
    const gate=holdAfterApply();inventory.arm('POST','/api/stock/',gate);
    const interrupted=assert.rejects(execute(g,p));
    try{
      await gate.committed;
      const sent=await journal(g,p.body.id);assert.equal(sent.body.state,'sent');assert.match(sent.body.ackBinding,/^[a-f0-9]{64}$/);
      assert.equal(total(inventory.stock),13);
      await g.restart(true);await interrupted;
      const restored=await journal(g,p.body.id);assert.equal(restored.body.state,'sent');assert.equal(restored.body.ackBinding,sent.body.ackBinding);
      await noReplay(g,p,inventory,1);
      assert.equal(total(inventory.stock),13);assert.deepEqual(inventory.stock[0],initialStock);
    }finally{gate.release()}
  });
  scenario(api,'GW-02-unauthenticated-and-unapproved',async({inventory,g})=>{
    const input=receipt('permissions'),body={mode:'disposable',disposableConfirmed:true,input};
    assert.equal((await post(g,native+'/prepare',body,{})).status,401);
    assert.equal((await post(g,native+'/prepare',body,{Cookie:g.headers.Cookie,Origin:g.headers.Origin})).status,403);
    assert.equal((await post(g,native+'/prepare',body,{...g.headers,Origin:'https://synthetic.invalid'})).status,403);
    assert.equal(inventory.events.length,0);
    const p=await prepare(g,input);assert.equal(p.status,201);
    assert.equal((await post(g,native+'/'+p.body.id+'/stop',{})).body.state,'cancelled');
    assert.equal((await execute(g,p)).status,409);
    assert.equal(inventory.writes().length,0);assert.deepEqual(inventory.snapshot(),[initialStock]);
  });
  scenario(api,'READ-03-partial-stock-metadata-failure',async({inventory,g})=>{
    const route='/api/v1/stock?locationId=2';
    const a=inventory.arm('GET','/api/stock/',{type:'status',status:503});
    const failed=await g.call(route);await a;assert.equal(failed.status,502);assert.ok(!Object.hasOwn(failed.body,'items'));assert.ok(!Object.hasOwn(failed.body,'hasPositiveQuantity'));
    const restored=await g.call(route);assert.equal(restored.status,200,JSON.stringify(restored.body));assert.equal(restored.body.hasPositiveQuantity,true);assert.equal(restored.body.items[0].id,'9');
    const metadataPath=api===232?'/api/stock/location/1/metadata/':'/api/metadata/stocklocation/1/';
    const b=inventory.arm('GET',metadataPath,{type:'status',status:403});
    const meta=await g.call('/api/v1/metadata?locationId=1');await b;assert.equal(meta.status,403);assert.ok(!Object.hasOwn(meta.body,'cabinet'));
    const good=await g.call('/api/v1/metadata?locationId=1');assert.equal(good.status,200);assert.equal(good.body.cabinet,null);
    assert.equal(inventory.writes().length,0);assert.deepEqual(inventory.snapshot(),[seed]);
  },{lifecycle:true,stock:[seed]});
  scenario(api,'STOCK-07-invalid-transfer-and-merge',async({inventory,g})=>{
    const before=inventory.state();
    for(const input of [move('zero','0'),move('negative','-1'),move('excess','11'),move('same','10',{targetId:'2'}),op('duplicate','merge-stock',{physicalConfirmed:true,historyLossConfirmed:true,partId:'42',targetId:'2',items:[{stockItemId:'9',locationId:'2',quantity:'10'},{stockItemId:'9',locationId:'2',quantity:'10'}]})]){
      assert.ok((await prepare(g,input)).status>=400,input.id);assert.equal(inventory.writes().length,0);assert.deepEqual(inventory.state(),before);
    }
  },{lifecycle:true,stock:[seed]});
  for(const qty of ['10','3'])scenario(api,'STOCK-08-'+(qty==='10'?'whole-transfer':'split')+'-ack-loss',async({inventory,g})=>{
    const input=move('move-'+qty,qty),p=await prepare(g,input);assert.equal(p.status,201,JSON.stringify(p.body));
    const hit=inventory.arm('POST','/api/stock/transfer/',{type:'lost-ack'});
    unknown(await execute(g,p));await hit;
    const after=inventory.state();assert.equal(total(inventory.stock),10);
    if(qty==='10')assert.deepEqual(inventory.stock,[{...seed,location:3}]);
    else{assert.equal(inventory.stock.length,2);assert.deepEqual(inventory.stock[0],{...seed,quantity:'7',child_items:1});assert.deepEqual(inventory.stock[1],{...seed,pk:10,quantity:'3',location:3,parent:9})}
    await g.restart();await noReplay(g,p,inventory,1);assert.deepEqual(inventory.state(),after);
  },{lifecycle:true,stock:[seed]});
  scenario(api,'STOCK-09-merge-ack-loss',async({inventory,g})=>{
    const input=op('merge','merge-stock',{physicalConfirmed:true,historyLossConfirmed:true,partId:'42',targetId:'3',items:[{stockItemId:'10',locationId:'3',quantity:'4'},{stockItemId:'9',locationId:'2',quantity:'10'}]});
    const p=await prepare(g,input);assert.equal(p.status,201,JSON.stringify(p.body));
    const hit=inventory.arm('POST','/api/stock/merge/',{type:'lost-ack'});
    unknown(await execute(g,p));await hit;
    assert.deepEqual(inventory.stock,[{...two,quantity:'14'}]);
    const after=inventory.state();await g.restart();await noReplay(g,p,inventory,1);assert.deepEqual(inventory.state(),after);
  },{lifecycle:true,stock:[seed,two]});
  scenario(api,'DEF-05-part-create-ack-loss',async({inventory,g})=>{
    const input={id:'part-lost-ack',kind:'create-part',payload:{ipn:'FIX-001',categoryId:'7',categoryName:'Resistors',name:'Fixture resistor',description:'Partial',units:'pcs'}};
    const p=await prepare(g,input);assert.equal(p.status,201,JSON.stringify(p.body));
    const hit=inventory.arm('POST','/api/part/',{type:'lost-ack'});
    unknown(await execute(g,p));await hit;
    assert.equal(inventory.parts.length,2);assert.equal(inventory.parts[1].IPN,'FIX-001');assert.equal(inventory.parts[1].pk,43);assert.deepEqual(inventory.snapshot(),[initialStock]);
    const after=inventory.state();await g.restart();await noReplay(g,p,inventory,1);
    assert.ok((await prepare(g,{...input,id:'new-id-same-part'})).status>=400);
    assert.deepEqual(inventory.state(),after);assert.equal(inventory.writes().length,1);
  });
  scenario(api,'CAB-07-finalize-rejection',async({inventory,g})=>{
    const initial=structuredClone(cabinetLayout),cell=initial.cells[0];
    const targetIds=[cell.id+':left',cell.id+':right'];
    const layout=replaceDrawer(initial,cell.id,splitByRatio(cell.drawer,compartmentId,'vertical',[1,1],targetIds));
    const tree=inventory.locations.map(x=>({id:String(x.pk),name:x.name,parentId:x.parent===null?null:String(x.parent),structural:x.structural}));
    const input={rootId:'1',expectedMetadata:structuredClone(inventory.metadata),layout,tree,bindings:{[targetIds[0]]:'3',[targetIds[1]]:'4'},stocks:{'2':[seed],'3':[],'4':[]},moves:[{stockItemId:'9',targetCompartmentId:targetIds[0],quantity:'10'}]};
    assert.throws(()=>nativeLayoutMigration({...input,layout:initial,bindings:{[compartmentId]:'3'}},()=> 'invalid'),/unchanged compartment binding/);
    const items=nativeLayoutMigration(input,(()=>{let n=0;return ()=> 'cabinet-'+(++n)})());
    assert.equal(items.length,3);
    const c=await post(g,'/api/v1/native-context',{mode:'disposable',disposableConfirmed:true});assert.equal(c.status,200);
    const scope=c.body.scope,queue=(action,extra={})=>post(g,'/api/v1/native-context/queue',{scope,action,...extra});
    assert.equal((await queue('save',{items})).status,200);
    const first=await prepare(g,items[0],scope);assert.equal(first.status,201,JSON.stringify(first.body));
    assert.equal((await execute(g,first)).body.state,'verified');
    assert.equal(total(inventory.stock),10);assert.equal(inventory.stock[0].location,3);
    const rest=(await queue('resume')).body.items;
    assert.equal(rest.length,2);assert.equal(rest[0].payload.kind,'rename-location');
    const retired=await prepare(g,rest[0],scope);assert.equal(retired.status,201,JSON.stringify(retired.body));assert.equal((await execute(g,retired)).body.state,'verified');
    const remaining=(await queue('resume')).body.items;assert.equal(remaining.length,1);assert.equal(remaining[0].kind,'cabinet-finalize');
    const p=await prepare(g,remaining[0],scope);assert.equal(p.status,201,JSON.stringify(p.body));
    const metadataPath=api===232?'/api/stock/location/1/metadata/':'/api/metadata/stocklocation/1/';
    const hit=inventory.arm('PATCH',metadataPath,{type:'status',status:503});
    unknown(await execute(g,p));await hit;
    assert.deepEqual(inventory.metadata,cabinetBefore);
    const after=inventory.state();await g.restart();await noReplay(g,p,inventory,3);
    assert.deepEqual(inventory.state(),after);assert.equal((await journal(g,items[0].id)).body.state,'verified');
  },{lifecycle:true,stock:[seed],metadata:cabinetBefore,extraLocations:[{pk:4,name:'C',parent:1,structural:false,external:false}]});
}
