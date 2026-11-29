import assert from 'node:assert/strict';
import {initialStock,hold} from './reliability-fixture.mjs';
import {scenario} from './reliability-case.mjs';
function error(result,status,code){
  assert.equal(result.status,status,JSON.stringify(result.body));assert.equal(result.body.code,code);
  assert.match(result.body.correlationId,/^[0-9a-f-]{36}$/);
  assert.ok(!JSON.stringify(result.body).includes('synthetic private diagnostic'));
  assert.ok(!Object.hasOwn(result.body,'items'));assert.ok(!Object.hasOwn(result.body,'suggestions'));
}
for(const api of [232,570]){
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
}
