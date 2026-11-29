// #201 distinguishes an unavailable readback with durable acknowledgement from an uncorrelated write.
import assert from 'node:assert/strict';
import {initialStock} from './reliability-fixture.mjs';
import {scenario} from './reliability-case.mjs';
const native='/api/v1/native';
const post=(g,path,body)=>g.call(path,{method:'POST',body});
const receipt=id=>({id,kind:'receive-existing-part',payload:{partId:'42',locationId:'2',quantity:3}});
const prepare=(g,input,scope)=>post(g,native+'/prepare',{mode:'disposable',disposableConfirmed:true,input,...(scope?{queueScope:scope}:{})});
const execute=(g,p)=>post(g,native+'/'+p.body.id+'/execute',{disposableConfirmed:true,approval:{preparationSha256:p.body.preparationSha256,disposableConfirmed:true,visibilityConfirmed:true,exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,sourceAndMappingConfirmed:true,writeAuthorized:true}});
const journal=(g,id)=>g.call(native+'/'+id);
const total=rows=>rows.reduce((n,r)=>n+Number(r.quantity),0);
for(const api of [232,570]){
  scenario(api,'ERR-02-acknowledged-readback-unavailable',async({inventory,g})=>{
    const p=await prepare(g,receipt('ack-readback'));assert.equal(p.status,201);
    const hit=inventory.arm('GET','/api/stock/',{type:'status',status:503,afterApplied:true});
    const result=await execute(g,p);await hit;
    assert.equal(result.status,200);assert.equal(result.body.state,'unknown');assert.ok(result.body.ack);
    assert.equal(inventory.writes().length,1);const after=inventory.snapshot();assert.equal(total(after),13);
    await g.restart(true);
    const restored=await journal(g,p.body.id);assert.equal(restored.body.state,'unknown');assert.deepEqual(restored.body.ack,result.body.ack);
    const recovered=await post(g,native+'/'+p.body.id+'/recover',{disposableConfirmed:true});
    assert.equal(recovered.status,200);assert.equal(recovered.body.state,'verified');
    assert.equal((await execute(g,p)).status,409);assert.equal(inventory.writes().length,1);assert.deepEqual(inventory.snapshot(),after);
  });
  scenario(api,'ERR-02-invalid-mutation-ack',async({inventory,g})=>{
    const p=await prepare(g,receipt('bad-ack'));assert.equal(p.status,201);
    const hit=inventory.arm('POST','/api/stock/',{type:'bad-ack'});
    const result=await execute(g,p);await hit;
    assert.equal(result.status,200);assert.equal(result.body.state,'unknown');assert.equal(result.body.ack,null);
    const after=inventory.snapshot();assert.equal(total(after),13);assert.deepEqual(after[0],initialStock);
    await g.restart();
    const recovered=await post(g,native+'/'+p.body.id+'/recover',{disposableConfirmed:true});
    assert.equal(recovered.body.state,'unknown');assert.equal((await execute(g,p)).status,409);
    assert.equal(inventory.writes().length,1);assert.deepEqual(inventory.snapshot(),after);
  });
  scenario(api,'ERR-03-cancel-unsent-after-verified',async({inventory,g})=>{
    const items=['done','stop','never-prepared'].map(receipt);
    const c=await post(g,'/api/v1/native-context',{mode:'disposable',disposableConfirmed:true});assert.equal(c.status,200);
    const scope=c.body.scope,queue=(action,extra={})=>post(g,'/api/v1/native-context/queue',{scope,action,...extra});
    assert.equal((await queue('save',{items})).status,200);
    const first=await prepare(g,items[0],scope);assert.equal(first.status,201);assert.equal((await execute(g,first)).body.state,'verified');
    await g.restart();
    assert.deepEqual((await queue('resume')).body.items,items.slice(1));
    const second=await prepare(g,items[1],scope);assert.equal(second.status,201);
    assert.equal((await queue('stop',{head:items[1].id})).status,200);
    assert.equal((await journal(g,items[1].id)).body.state,'cancelled');
    assert.equal((await execute(g,second)).status,409);
    assert.equal((await journal(g,items[2].id)).status,404);
    assert.equal((await journal(g,items[0].id)).body.state,'verified');
    assert.deepEqual((await queue('resume')).body.items,[]);
    assert.equal(inventory.writes().length,1);assert.equal(total(inventory.stock),13);
  });
}
