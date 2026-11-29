// Real HTTPS + child Gateway + persistent SQLite; no route mocks or real upstreams.
import test from 'node:test';
import assert from 'node:assert/strict';
import {faultProvider,reliabilityGateway,initialStock,hold} from './reliability-fixture.mjs';

const native='/api/v1/native',queueRoute='/api/v1/native-context/queue';
const receipt=id=>({id,kind:'receive-existing-part',payload:{partId:'42',locationId:'2',quantity:3}});
const approval=p=>({preparationSha256:p.body.preparationSha256,disposableConfirmed:true,visibilityConfirmed:true,exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,sourceAndMappingConfirmed:true,writeAuthorized:true});
const post=(g,path,body,auth)=>g.call(path,{method:'POST',body,auth});
const prepare=(g,input,scope)=>post(g,native+'/prepare',{mode:'disposable',disposableConfirmed:true,input,...(scope?{queueScope:scope}:{})});
const execute=(g,p,auth)=>post(g,native+'/'+p.body.id+'/execute',{approval:approval(p),disposableConfirmed:true},auth);
const journal=(g,id)=>g.call(native+'/'+id);
function error(result,status,code){
  assert.equal(result.status,status,JSON.stringify(result.body));assert.equal(result.body.code,code);
  assert.match(result.body.correlationId,/^[0-9a-f-]{36}$/);
  assert.ok(!JSON.stringify(result.body).includes('synthetic private diagnostic'));
  assert.ok(!Object.hasOwn(result.body,'items'));assert.ok(!Object.hasOwn(result.body,'suggestions'));
}
function total(rows){return rows.reduce((n,x)=>n+Number(x.quantity),0)}
function scenario(api,id,fn){
  test('#201 '+id+' API '+api,async t=>{
    let inventory,ai,g,status='FAIL',before;
    try{
      inventory=await faultProvider(t,api,'inventory');ai=await faultProvider(t,api,'ai');before=inventory.snapshot();
      g=await reliabilityGateway(t,inventory,ai);
      await fn({inventory,ai,g});
      assert.deepEqual(inventory.errors,[]);assert.deepEqual(ai.errors,[]);status='PASS';
    }finally{
      // Synthetic bodies only. Setup/admin/login payloads are omitted by the harness.
      console.log('CASE '+status+' '+JSON.stringify({case:id,apiVersion:api,layer:'gateway-https',status,initial:before,final:inventory?.snapshot(),gateway:g?.events??[],upstream:inventory?.events??[],ai:ai?.events??[],ui:'NOT RUN',inventoryWrites:inventory?.writes().length??0}));
    }
  });
}
for(const api of [232,570]){
  scenario(api,'READ-02-fault-matrix',async({inventory,g})=>{
    const route='/api/v1/parts?q=P42',path='/api/part/',initial=inventory.snapshot();
    for(const [upstream,status,code] of [[400,502,'UPSTREAM_HTTP_ERROR'],[401,403,'UPSTREAM_PERMISSION_DENIED'],[403,403,'UPSTREAM_PERMISSION_DENIED'],[429,503,'UPSTREAM_RATE_LIMITED'],[500,502,'UPSTREAM_HTTP_ERROR'],[503,502,'UPSTREAM_HTTP_ERROR']]){
      const hit=inventory.arm('GET',path,{type:'status',status:upstream});
      error(await g.call(route),status,code);assert.equal((await hit).outcome,upstream);
      const recovered=await g.call(route);assert.equal(recovered.status,200);assert.equal(recovered.body.items[0].id,'42');
      assert.deepEqual(inventory.snapshot(),initial);
    }
    for(const [action,code] of [[{type:'json'},'UPSTREAM_INVALID_RESPONSE'],[{type:'shape',value:{results:'bad'}},'UPSTREAM_INVALID_RESPONSE'],[{type:'disconnect'},'UPSTREAM_UNAVAILABLE']]){
      const hit=inventory.arm('GET',path,action);error(await g.call(route),502,code);await hit;
      const recovered=await g.call(route);assert.equal(recovered.status,200);assert.equal(recovered.body.items[0].ipn,'P42');
    }
    assert.equal(inventory.writes().length,0);assert.deepEqual(inventory.snapshot(),initial);
  });
  scenario(api,'READ-02-controlled-timeout',async({inventory,g})=>{
    const route='/api/v1/parts?q=P42',path='/api/part/';
    const delayed=inventory.arm('GET',path,{type:'delay',ms:250});
    const result=await g.call(route);await delayed;assert.equal(result.status,200);
    assert.ok(g.events.at(-1).elapsedMs>=250);
    const barrier=hold(),hit=inventory.arm('GET',path,barrier);
    const pending=g.call(route);
    try{
      await hit;
      // Concurrent health request proves the Gateway can serve another request while upstream is stalled.
      assert.equal((await g.call('/api/v1/health')).status,200);
      error(await pending,504,'UPSTREAM_TIMEOUT');
    }finally{barrier.release()}
    const recovered=await g.call(route);assert.equal(recovered.status,200);assert.equal(recovered.body.items[0].id,'42');
    assert.equal(inventory.writes().length,0);assert.deepEqual(inventory.snapshot(),[initialStock]);
  });
  scenario(api,'AI-08-fault-and-cancel',async({inventory,ai,g})=>{
    const route='/api/v1/enrichment/suggest',path='/v1/chat/completions';
    const input={name:'Fixture',category:'resistor.smd',manufacturer:'Example',mpn:'FIX-1',known:{rated_power:null},allowedKeys:['rated_power']};
    for(const [action,status,code] of [
      ...[[400,502,'AI_HTTP_ERROR'],[401,403,'AI_PERMISSION_DENIED'],[403,403,'AI_PERMISSION_DENIED'],[429,503,'AI_RATE_LIMITED'],[500,502,'AI_HTTP_ERROR'],[503,502,'AI_HTTP_ERROR']].map(([n,s,c])=>[{type:'status',status:n},s,c]),
      [{type:'json'},502,'AI_INVALID_RESPONSE'],[{type:'shape',value:{choices:[]}},502,'AI_INVALID_RESPONSE'],[{type:'disconnect'},502,'AI_UNAVAILABLE']
    ]){
      const hit=ai.arm('POST',path,action);error(await post(g,route,input),status,code);await hit;
      const recovered=await post(g,route,input);assert.equal(recovered.status,200,JSON.stringify(recovered.body));assert.equal(recovered.body.writeEnabled,false);assert.equal(recovered.body.suggestions[0].key,'rated_power');
      assert.equal(inventory.events.length,0);
    }
    const barrier=hold(),hit=ai.arm('POST',path,barrier),pending=g.startCall(route,{method:'POST',body:input});
    const rejected=assert.rejects(pending.promise);
    // Attach rejection assertion only when actually cancelling, avoiding an unhandled request error.
    try{await hit;pending.cancel();await rejected}finally{barrier.release()}
    assert.equal((await post(g,route,input)).status,200);
    assert.equal(inventory.events.length,0);assert.deepEqual(inventory.snapshot(),[initialStock]);
  });
  scenario(api,'ERR-01-concurrent-replay',async({inventory,g})=>{
    const input=receipt('concurrent-receipt'),p=await prepare(g,input);assert.equal(p.status,201,JSON.stringify(p.body));
    assert.deepEqual(inventory.snapshot(),[initialStock]);assert.equal(inventory.writes().length,0);
    const invalid=await post(g,native+'/'+input.id+'/execute',{approval:{...approval(p),writeAuthorized:false},disposableConfirmed:true});
    error(invalid,400,'INVALID_APPROVAL');assert.equal(inventory.writes().length,0);
    const other=await g.secondClient(),barrier=hold(),hit=inventory.arm('POST','/api/stock/',barrier);
    const first=execute(g,p);
    try{
      await hit;
      const duplicate=await execute(g,p,other);assert.equal(duplicate.status,409,JSON.stringify(duplicate.body));
      assert.equal(inventory.writes().length,1);assert.deepEqual(inventory.snapshot(),[initialStock]);
    }finally{barrier.release()}
    const done=await first;assert.equal(done.status,200);assert.equal(done.body.state,'verified');
    assert.equal((await journal(g,input.id)).body.state,'verified');
    assert.equal((await execute(g,p,other)).status,409);
    assert.equal(inventory.writes().length,1);assert.equal(inventory.writes()[0].applied,true);
    assert.equal(total(inventory.stock),13);assert.deepEqual(inventory.stock[0],initialStock);
    assert.equal(new Set(inventory.stock.map(x=>x.pk)).size,2);
  });
  scenario(api,'ERR-02-lost-ack-process-restart',async({inventory,g})=>{
    const input=receipt('lost-ack-receipt'),p=await prepare(g,input);assert.equal(p.status,201,JSON.stringify(p.body));
    const hit=inventory.arm('POST','/api/stock/',{type:'lost-ack'});
    const result=await execute(g,p);await hit;assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(result.body.state,'unknown');assert.match(result.body.ackBinding,/^[a-f0-9]{64}$/);
    const committed=inventory.snapshot();assert.equal(total(committed),13);assert.deepEqual(committed[0],initialStock);assert.equal(inventory.writes().length,1);
    await g.restart();
    const restored=await journal(g,input.id);assert.equal(restored.status,200);assert.equal(restored.body.state,'unknown');assert.equal(restored.body.ackBinding,result.body.ackBinding);
    assert.equal((await execute(g,p)).status,409);
    const recovered=await post(g,native+'/'+input.id+'/recover',{disposableConfirmed:true});
    assert.equal(recovered.status,200,JSON.stringify(recovered.body));assert.equal(recovered.body.state,'unknown');
    assert.equal((await journal(g,input.id)).body.state,'unknown');assert.equal(inventory.writes().length,1);assert.deepEqual(inventory.snapshot(),committed);
  });
  scenario(api,'ERR-03-batch-midway-rejection',async({inventory,g})=>{
    const items=['batch-1','batch-2','batch-3'].map(receipt);
    const context=await post(g,'/api/v1/native-context',{mode:'disposable',disposableConfirmed:true});assert.equal(context.status,200);
    const scope=context.body.scope,queue=(action,extra={})=>post(g,queueRoute,{scope,action,...extra});
    assert.equal((await queue('save',{items})).status,200);
    const first=await prepare(g,items[0],scope);assert.equal(first.status,201);assert.equal((await execute(g,first)).body.state,'verified');
    assert.equal((await queue('resume')).body.items[0].id,items[1].id);
    const second=await prepare(g,items[1],scope);assert.equal(second.status,201);
    const hit=inventory.arm('POST','/api/stock/',{type:'status',status:503});
    const failed=await execute(g,second);await hit;assert.equal(failed.status,200,JSON.stringify(failed.body));assert.notEqual(failed.body.state,'verified');
    assert.equal(inventory.writes().length,2);assert.equal(inventory.writes()[1].applied,false);
    assert.equal(total(inventory.stock),13);assert.deepEqual(inventory.stock[0],initialStock);
    const after=inventory.snapshot();await g.restart();
    assert.equal((await queue('resume')).body.items[0].id,items[1].id);
    assert.equal((await prepare(g,items[2],scope)).status,409);
    assert.notEqual((await queue('stop',{head:items[2].id})).status,200);
    assert.equal((await journal(g,items[0].id)).body.state,'verified');
    assert.equal((await journal(g,items[2].id)).status,404);
    assert.equal(inventory.writes().length,2);assert.deepEqual(inventory.snapshot(),after);
  });
}
