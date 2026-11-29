// Stdio control plane for the browser test. No mock browser or Gateway routes.
import {createInterface} from 'node:readline';
import {faultProvider,reliabilityGateway,initialStock,lifecycle} from './reliability-fixture.mjs';
const cleanup=[],t={after(fn){cleanup.unshift(fn)}};
const api=Number(process.argv[2]);
if(![232,570].includes(api))throw Error('unsupported fixture API');
const print=value=>console.log(JSON.stringify(value));
try{
  const inventory=await faultProvider(t,api,'inventory',{lifecycle:true,stock:[{...initialStock,...lifecycle}]});
  const ai=await faultProvider(t,api,'ai'),g=await reliabilityGateway(t,inventory,ai);
  print({origin:g.origin,pin:g.pin});
  for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
    const c=JSON.parse(line);
    if(c.action==='arm'){(c.provider==='ai'?ai:inventory).arm(c.method,c.path,c.fault);print({ok:true})}
    else if(c.action==='restart'){await g.restart();print({ok:true})}
    else if(c.action==='journal'){const r=await g.call('/api/v1/native/'+encodeURIComponent(c.id));print({state:r.body.state,ackBinding:r.body.ackBinding,status:r.status})}
    else if(c.action==='state'){
      print({state:inventory.state(),upstream:inventory.events,ai:ai.events.map(e=>({...e,body:e.body?{model:e.body.model,messages:e.body.messages?.map(m=>({role:m.role,contentType:Array.isArray(m.content)?'multimodal':'text'}))}:null})),writes:inventory.writes(),errors:[...inventory.errors,...ai.errors]});
    }else throw Error('unknown fixture command');
  }
}finally{for(const fn of cleanup)await fn()}
