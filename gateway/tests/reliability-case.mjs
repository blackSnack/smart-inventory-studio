import test from 'node:test';
import assert from 'node:assert/strict';
import {faultProvider,reliabilityGateway} from './reliability-fixture.mjs';
export function scenario(api,id,fn,options={}){
  test('#201 '+id+' API '+api,async t=>{
    let inventory,ai,g,status='FAIL',before;
    try{
      inventory=await faultProvider(t,api,'inventory',options);ai=await faultProvider(t,api,'ai');before=inventory.state();
      g=await reliabilityGateway(t,inventory,ai);
      await fn({inventory,ai,g});
      assert.deepEqual(inventory.errors,[]);assert.deepEqual(ai.errors,[]);status='PASS';
    }finally{
      // Synthetic bodies only. Setup/admin/login payloads are omitted by the harness.
      console.log('CASE '+status+' '+JSON.stringify({case:id,apiVersion:api,layer:'gateway-https',status,initial:before,final:inventory?.state(),external:inventory?.external??[],gateway:g?.events??[],upstream:inventory?.events??[],ai:ai?.events??[],ui:'NOT RUN',inventoryWrites:inventory?.writes().length??0}));
    }
  });
}
