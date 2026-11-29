// Long-running contract: keep the existing 60-second ordinary suite budget unchanged.
// Run independently: node --test --test-timeout=150000 gateway/tests/reliability-ai-timeout.mjs
import assert from 'node:assert/strict';
import {initialStock,hold} from './reliability-fixture.mjs';
import {scenario} from './reliability-case.mjs';
for(const api of [232,570])scenario(api,'AI-08-real-deadline',async({inventory,ai,g})=>{
  const route='/api/v1/enrichment/suggest',path='/v1/chat/completions';
  const input={name:'Fixture',category:'resistor.smd',manufacturer:'Example',mpn:'FIX-1',known:{rated_power:null},allowedKeys:['rated_power']};
  const barrier=hold(),hit=ai.arm('POST',path,barrier);
  const started=performance.now(),pending=g.call(route,{method:'POST',body:input});
  try{
    await hit;
    const healthy=await g.call('/api/v1/health');assert.equal(healthy.status,200);
    const failed=await pending,elapsed=performance.now()-started;
    assert.equal(failed.status,504);assert.equal(failed.body.code,'AI_TIMEOUT');
    assert.ok(!Object.hasOwn(failed.body,'suggestions'));
    assert.ok(elapsed>=59000&&elapsed<=65000,elapsed);
  }finally{barrier.release()}
  const recovered=await g.call(route,{method:'POST',body:input});
  assert.equal(recovered.status,200);assert.equal(recovered.body.writeEnabled,false);assert.equal(recovered.body.suggestions[0].key,'rated_power');
  assert.equal(inventory.events.length,0);assert.deepEqual(inventory.snapshot(),[initialStock]);
});
