// Issue #200: direct HTTPS contracts; never count these as browser E2E.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request} from 'node:https';
import {createGateway} from '../src/server.mjs';
import {loadConfig} from '../src/config.mjs';
import {inventoryFixture,aiFixture} from './issue200/fixtures.mjs';

const root='/api/v1/';
const reads=['capabilities','parts','parts/42','search','categories','parameters','locations','stock','metadata','enrichment-baseline/42','native','native/fixture','admin/connections'];
const posts=['association-baseline','photo-intake/recognize','photo-intake/match','enrichment/suggest','native/prepare','native/fixture/execute','native/fixture/stop','native/fixture/recover','native-context','native-context/choices','native-context/search','native-context/metadata','native-context/photo-fields','native-context/queue','native-context/history','admin/connections/inventree/test','admin/connections/ai/test','auth/logout'];

async function gateway(t,inv,ai){
  const dir=await mkdtemp(join(tmpdir(),'studio-issue200-'));
  let server;
  t.after(async()=>{if(server){server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve))}await rm(dir,{recursive:true,force:true})});
  const configPath=join(dir,'config.json');
  await writeFile(configPath,JSON.stringify({host:'127.0.0.1',port:8443,dataDir:'./data',tls:{mode:'local-ca'}}));
  const config=await loadConfig(configPath);server=await createGateway(config,{webRoot:null});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  const port=server.address().port,origin='https://127.0.0.1:'+port,ca=await readFile(join(config.dataDir,'tls','root-ca.crt'));
  let session={};const evidence=[];
  const call=(path,{method='GET',body,headers={},auth=true}={})=>new Promise((resolve,reject)=>{
    const payload=body===undefined?undefined:Buffer.isBuffer(body)?body:Buffer.from(JSON.stringify(body));
    const req=request({host:'127.0.0.1',port,path:root+path,method,ca,headers:{Connection:'close',...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:{}),...(auth?session:{}),...headers}},res=>{
      const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>{
        try{const result={status:res.statusCode,body:JSON.parse(Buffer.concat(chunks).toString()),headers:res.headers};evidence.push({method,path,status:result.status,code:result.body.code??null});resolve(result)}catch(e){reject(e)}
      });
    });
    req.setTimeout(25000,()=>req.destroy(Error('HTTPS test deadline')));req.on('error',reject);req.end(payload);
  });
  const setup=await call('setup',{method:'POST',auth:false,headers:{Origin:origin},body:{setupToken:(await readFile(server.gatewaySetupTokenPath,'utf8')).trim(),password:'synthetic-issue200-password'}});
  assert.equal(setup.status,201);
  session={Origin:origin,Cookie:setup.headers['set-cookie'][0].split(';')[0],'X-CSRF-Token':setup.body.csrfToken};
  for(const [provider,body] of [['inventree',{baseUrl:inv.url,token:'synthetic-issue200-inventory'}],['ai',{baseUrl:ai.url+'/v1',apiKey:'synthetic-issue200-ai',model:'issue200-model'}]]){
    const saved=await call('admin/connections/'+provider,{method:'PUT',body:{...body,allowInsecureHttpOnPrivateNetwork:true}});
    assert.equal(saved.status,200);assert.equal(saved.body.saved,true);
  }
  return {call,evidence};
}
function error(result,status,code){
  assert.equal(result.status,status,JSON.stringify(result.body));
  assert.equal(result.body.code,code);
  assert.equal(typeof result.body.message,'string');
  assert.match(result.body.correlationId??result.body.requestId,/^[0-9a-f-]{36}$/);
  assert.ok(!JSON.stringify(result.body).includes('synthetic private diagnostic'));
}
function success(result,status=200){assert.equal(result.status,status,JSON.stringify(result.body));return result.body}
function mark(t,api,caseId,g,inv,ai){
  const start=[g.evidence.length,inv.events.length,ai.events.length];
  const initial=inv.snapshot();
  return (status='PASS')=>{
    const inventory=inv.events.slice(start[1]),agent=ai.events.slice(start[2]);
    // Never log credentials, image payloads, prompt text, cookies or response secrets.
    const safeAi=agent.map(({method,path,query,status,body})=>({method,path,query,status,model:body?.model,hasImage:Array.isArray(body?.messages?.at(-1)?.content)}));
    t.diagnostic('ISSUE200_HTTP '+JSON.stringify({apiVersion:api,caseId,status,layer:'direct-https',gateway:g.evidence.slice(start[0]),inventory,ai:safeAi,initial,final:inv.snapshot()}));
  };
}
for(const api of [232,570])test('issue200 API '+api+' independent HTTPS contracts',async t=>{
  const inv=await inventoryFixture(t,api),ai=await aiFixture(t),g=await gateway(t,inv,ai);
  const initial=inv.snapshot();
  await t.test('GW-02 all registered business routes require session and mutations require CSRF',async st=>{
    const done=mark(st,api,'GW-02',g,inv,ai);
    try{
      for(const path of reads)error(await g.call(path,{auth:false}),401,'AUTH_REQUIRED');
      for(const path of posts){
        error(await g.call(path,{method:'POST',body:{},auth:false}),401,'AUTH_REQUIRED');
        const res=await g.call(path,{method:'POST',body:{},headers:{'X-CSRF-Token':'wrong'}});
        assert.equal(res.status,403,path+': '+JSON.stringify(res.body));
      }
      for(const provider of ['inventree','ai'])for(const method of ['PUT','DELETE']){
        const path='admin/connections/'+provider;
        error(await g.call(path,{method,body:{},auth:false}),401,'AUTH_REQUIRED');
        error(await g.call(path,{method,body:{},headers:{Origin:'https://synthetic.invalid'}}),403,'ORIGIN_REJECTED');
      }
      assert.equal(inv.events.length,0);assert.equal(ai.events.length,0);done();
    }catch(e){done('FAIL');throw e}
  });
  await t.test('READ-01/02 bounded query, search, pagination, version-specific parameter DTOs',async st=>{
    const done=mark(st,api,'READ-01/READ-02',g,inv,ai);
    try{
      const before=inv.events.length;
      for(const path of ['parts?limit=0','parts?limit=101','parts?offset=-1','parts?limit=1&limit=2','parts?unexpected=1','parts/0','stock','stock?partId=42&locationId=2','stock?partId=1.5','parameters?partId=42&templateId=5','metadata','categories?offset=100001','locations?limit=1.5','capabilities?x=1'])
        error(await g.call(path),400,'INVALID_QUERY');
      error(await g.call('parts',{method:'POST',body:{}}),405,'METHOD_NOT_ALLOWED');
      assert.equal(inv.events.length,before);
      const list=success(await g.call('search?q=R-01&limit=1'));
      assert.deepEqual(list,{items:[{id:'42',name:'Fixture resistor',ipn:'R-01',description:'synthetic',categoryId:'11'}],total:1,offset:0,limit:1,nextOffset:null});
      assert.ok(inv.events.some(e=>e.path==='/api/part/'&&e.query.search==='R-01'));
      assert.deepEqual(success(await g.call('parts?offset=1')).items,[]);
      assert.equal(success(await g.call('parts/42')).parameters[0].value,'10k');
      assert.deepEqual(success(await g.call('categories')).items,[{id:'11',name:'Resistors',parentId:null}]);
      assert.deepEqual(success(await g.call('parameters')).items,[{id:'5',name:'Resistance',unit:'Ω'}]);
      assert.deepEqual(success(await g.call('parameters?templateId=5')).items,[{partId:'42',templateId:'5',value:'10k'}]);
      assert.deepEqual(success(await g.call('stock?partId=42')).items,[{partId:'42',locationId:'2',quantity:'10',stockItemIds:['9']}]);
      for(const [status,expected,code] of [[403,403,'UPSTREAM_PERMISSION_DENIED'],[429,503,'UPSTREAM_RATE_LIMITED']]){
        inv.fail('/api/part/',status);error(await g.call('search?q=R-01'),expected,code);inv.clear();
      }
      assert.deepEqual(inv.snapshot(),initial);assert.equal(inv.violations.length,0);done();
    }catch(e){done('FAIL');throw e}
  });
  await t.test('READ-03 leaf and metadata readback; denied stock is not an empty leaf',async st=>{
    const done=mark(st,api,'READ-03',g,inv,ai);
    try{
      assert.equal(success(await g.call('locations')).items.length,2);
      const leaf=success(await g.call('stock?locationId=2'));
      assert.equal(leaf.hasPositiveQuantity,true);
      assert.deepEqual(leaf.items,[{id:'9',partId:'42',locationId:'2',quantity:'10',batch:null}]);
      assert.deepEqual(success(await g.call('metadata?locationId=1')),{locationId:'1',cabinet:null});
      assert.ok(inv.events.some(e=>e.path===inv.metadata));
      inv.fail('/api/stock/',403);error(await g.call('stock?locationId=2'),403,'UPSTREAM_PERMISSION_DENIED');inv.clear();
      assert.deepEqual(inv.snapshot(),initial);assert.equal(inv.violations.length,0);done();
    }catch(e){done('FAIL');throw e}
  });
  await t.test('AI-01/05/08 separate upstream, image and text drafts, errors and zero inventory writes',async st=>{
    const done=mark(st,api,'AI-01/AI-05/AI-08',g,inv,ai);
    try{
      const input={name:'Fixture resistor',category:'resistor.smd',manufacturer:'Example',mpn:'FIX-1',known:{rated_power:null},allowedKeys:['rated_power']};
      const route='enrichment/suggest';
      const text=success(await g.call(route,{method:'POST',body:input}));
      assert.equal(text.writeEnabled,false);assert.equal(text.retrievalVerified,false);
      assert.deepEqual(text.suggestions,[{key:'rated_power',value:'0.1W',evidence:[],sourceStatus:'unverified'}]);
      const form=new FormData();
      form.append('photo',new File([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf5sAAAAASUVORK5CYII=','base64')],'synthetic.png',{type:'image/png'}));
      const encoded=new Request('https://gateway.invalid',{method:'POST',body:form});
      const photo=success(await g.call('photo-intake/recognize',{method:'POST',headers:{'Content-Type':encoded.headers.get('content-type')},body:Buffer.from(await encoded.arrayBuffer())}));
      assert.equal(photo.evidence.quantity,10);assert.equal(photo.writeEnabled,false);assert.equal(photo.requiresReview,true);
      for(const [mode,status,code] of [['denied',403,'AI_PERMISSION_DENIED'],['rate',503,'AI_RATE_LIMITED'],['bad',502,'AI_INVALID_RESPONSE']]){
        ai.mode(mode);error(await g.call(route,{method:'POST',body:input}),status,code);
      }
      ai.mode('ok');
      assert.equal(ai.violations.length,0);assert.equal(ai.events.length,5);
      assert.deepEqual(inv.snapshot(),initial);assert.equal(inv.events.filter(e=>e.method!=='GET').length,0);done();
    }catch(e){done('FAIL');throw e}
  });
  await t.test('STOCK-01/ERR-01 receipt exact body, readback and replay rejection',async st=>{
    const done=mark(st,api,'STOCK-01/ERR-01',g,inv,ai);
    try{
      const input={id:'issue200-receipt-'+api,kind:'receive-existing-part',payload:{partId:'42',locationId:'2',quantity:3}};
      const selected={mode:'disposable',disposableConfirmed:true};
      const scope=success(await g.call('native-context',{method:'POST',body:selected})).scope;
      const queue=(action,extra={})=>g.call('native-context/queue',{method:'POST',body:{scope,action,...extra}});
      success(await queue('save',{items:[input]}));
      assert.equal(success(await queue('get')).items[0].id,input.id);
      const prep=success(await g.call('native/prepare',{method:'POST',body:{...selected,input,queueScope:scope}}),201);
      assert.equal(prep.executionAllowed,false);
      assert.deepEqual(inv.snapshot(),initial);
      const approval={preparationSha256:prep.preparationSha256,disposableConfirmed:true,visibilityConfirmed:true,exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,sourceAndMappingConfirmed:true,writeAuthorized:true};
      const path='native/'+input.id+'/execute';
      error(await g.call(path,{method:'POST',body:{approval:{...approval,writeAuthorized:false},disposableConfirmed:true}}),400,'INVALID_APPROVAL');
      assert.deepEqual(inv.snapshot(),initial);
      const body={approval,disposableConfirmed:true};
      const executed=success(await g.call(path,{method:'POST',body}));
      assert.equal(executed.state,'verified');assert.equal(executed.result.status,'verified');
      assert.deepEqual(inv.stock,[initial.stock[0],{...initial.stock[0],pk:10,quantity:api===232?3:'3'}]);
      assert.equal(success(await g.call('native/'+input.id)).state,'verified');
      assert.deepEqual(success(await g.call('stock?partId=42')).items,[{partId:'42',locationId:'2',quantity:'13',stockItemIds:['9','10']}]);
      assert.equal((await g.call(path,{method:'POST',body})).status,409);
      assert.deepEqual(success(await queue('resume')).items,[]);
      const writes=inv.events.filter(e=>e.method!=='GET');
      assert.deepEqual(writes.map(({method,path,query,body,status})=>({method,path,query,body,status})),[{method:'POST',path:'/api/stock/',query:{},body:{part:42,location:2,quantity:3},status:201}]);
      assert.equal(inv.violations.length,0);done();
    }catch(e){done('FAIL');throw e}
  });
});
