import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {request} from 'node:https';
import {createServer as createSyntheticUpstream} from 'node:http';
import {createGateway} from '../src/server.mjs';
import {loadConfig} from '../src/config.mjs';
import {browserPreparationHash} from '../../dist/browser-native-workflow.js';
import {newCabinet} from '../../dist/cabinet-layout.js';
import {nativeLayoutMigration} from '../../dist/native-layout-migration.js';
import {administerConnections} from '../src/connection-admin.mjs';

const openssl=process.env.GATEWAY_TEST_OPENSSL||process.env.GATEWAY_OPENSSL||(process.platform==='win32'?'openssl.exe':'openssl');
function run(directory,args){execFileSync(openssl,args,{cwd:directory,stdio:'pipe',windowsHide:true})}
async function fixture(t){
  const directory=await mkdtemp(join(tmpdir(),'gateway-auth-'));
  await writeFile(join(directory,'root.cnf'),'[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ca\n[dn]\nCN=Gateway Auth Test CA\n[ca]\nbasicConstraints=critical,CA:true,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n');
  await writeFile(join(directory,'leaf.cnf'),'[leaf]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n');
  run(directory,['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-keyout','ca.key','-out','ca.crt','-config','root.cnf']);
  run(directory,['req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=Gateway Auth Test','-keyout','server.key','-out','server.csr']);
  run(directory,['x509','-req','-in','server.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-days','1','-out','server.crt','-extfile','leaf.cnf','-extensions','leaf']);
  const configPath=join(directory,'config.json');
  await writeFile(configPath,JSON.stringify({host:'127.0.0.1',port:8443,dataDir:'./data',tls:{cert:'server.crt',key:'server.key'}}));
  return {directory,config:await loadConfig(configPath),ca:await readFile(join(directory,'ca.crt'))};
}
function call(port,path,{method='GET',body,headers={},ca}={}){
  return new Promise((resolve,reject)=>{
    const payload=body===undefined?undefined:Buffer.isBuffer(body)?body:Buffer.from(JSON.stringify(body));
    const req=request({host:'127.0.0.1',port,path,method,ca,timeout:5000,headers:{
      'Connection':'close',...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:{}),...headers
    }},res=>{
      const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>{
        const raw=Buffer.concat(chunks).toString('utf8');
        try{resolve({status:res.statusCode,body:raw?JSON.parse(raw):null,headers:res.headers})}
        catch(error){reject(error)}
      });
    });
    req.on('error',reject);if(payload)req.write(payload);req.end();
  });
}

function rawCall(port,path,{method='GET',ca}={}){return new Promise((resolve,reject)=>{const req=request({host:'127.0.0.1',port,path,method,ca,timeout:5000,headers:{Connection:'close'}},res=>{const chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString('utf8'),headers:res.headers}))});req.on('error',reject);req.end()})}
test('setup, login, CSRF, redacted upstream settings and logout are enforced over HTTPS',async t=>{
  const f=await fixture(t),server=await createGateway(f.config);
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    await rm(f.directory,{recursive:true,force:true});
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,f.config.host,resolve)});
  const port=server.address().port,origin='https://127.0.0.1:'+port;
  const status=await call(port,'/api/v1/setup/status',{ca:f.ca});
  assert.deepEqual(status.body,{required:true});
  const token=(await readFile(server.gatewaySetupTokenPath,'utf8')).trim();
  const crossOrigin=await call(port,'/api/v1/auth/login',{method:'POST',body:{password:'irrelevant'},headers:{Origin:'https://attacker.example'},ca:f.ca});
  assert.equal(crossOrigin.status,403);
  const setup=await call(port,'/api/v1/setup',{method:'POST',body:{setupToken:token,password:'a-long-local-admin-password'},headers:{Origin:origin},ca:f.ca});
  assert.equal(setup.status,201);
  const cookie=setup.headers['set-cookie'][0].split(';')[0],firstCsrf=setup.body.csrfToken;
  assert.ok(cookie.startsWith('gateway_session='));
  assert.match(setup.headers['set-cookie'][0],/Max-Age=7776000/);
  assert.equal((await call(port,'/api/v1/admin/connections',{ca:f.ca})).status,401);
  const before=await call(port,'/api/v1/admin/connections',{headers:{Cookie:cookie},ca:f.ca});
  assert.equal(before.status,200);
  assert.equal(before.body.inventree.token,undefined);
  const noCsrf=await call(port,'/api/v1/admin/connections/inventree',{method:'PUT',body:{baseUrl:'https://inventory.example/api',token:'secret'},headers:{Origin:origin,Cookie:cookie},ca:f.ca});
  assert.equal(noCsrf.status,403);
  const saved=await call(port,'/api/v1/admin/connections/inventree',{method:'PUT',body:{baseUrl:'https://inventory.example/api',token:'inventory-secret'},headers:{Origin:origin,Cookie:cookie,'X-CSRF-Token':firstCsrf},ca:f.ca});
  assert.equal(saved.status,200);
  assert.equal(saved.body.connection.tokenConfigured,true);
  assert.equal(saved.body.connection.token,undefined);
  const insecure=await call(port,'/api/v1/admin/connections/ai',{method:'PUT',body:{baseUrl:'http://agent.example/v1',apiKey:'secret',model:'vision'},headers:{Origin:origin,Cookie:cookie,'X-CSRF-Token':firstCsrf},ca:f.ca});
  assert.equal(insecure.status,400);
  const optedBody={baseUrl:'http://127.0.0.1:8081/v1',apiKey:'synthetic-ai-key',model:'vision',allowInsecureHttpOnPrivateNetwork:true};
  const adminHeaders={Origin:origin,Cookie:cookie,'X-CSRF-Token':firstCsrf};
  const wrongOrigin=await call(port,'/api/v1/admin/connections/ai',{method:'PUT',body:optedBody,headers:{...adminHeaders,Origin:'https://attacker.example'},ca:f.ca});
  assert.equal(wrongOrigin.status,403);
  const badConsent=await call(port,'/api/v1/admin/connections/ai',{method:'PUT',body:{...optedBody,allowInsecureHttpOnPrivateNetwork:'true'},headers:adminHeaders,ca:f.ca});
  assert.equal(badConsent.status,400);
  const publicHttp=await call(port,'/api/v1/admin/connections/ai',{method:'PUT',body:{...optedBody,baseUrl:'http://8.8.8.8/v1'},headers:adminHeaders,ca:f.ca});
  assert.equal(publicHttp.status,400);
  const accepted=await call(port,'/api/v1/admin/connections/ai',{method:'PUT',body:optedBody,headers:adminHeaders,ca:f.ca});
  assert.equal(accepted.status,200);
  assert.equal(accepted.body.connection.transportMode,'private-http');
  assert.match(accepted.body.connection.risk,/unencrypted/);
  assert.equal(accepted.body.connection.apiKey,undefined);
  const redacted=await call(port,'/api/v1/admin/connections',{headers:{Cookie:cookie},ca:f.ca});
  assert.equal(redacted.body.inventree.transportMode,'https');
  assert.equal(redacted.body.ai.transportMode,'private-http');
  assert.ok(!JSON.stringify(redacted.body).includes('synthetic-ai-key'));
  const refreshed=await call(port,'/api/v1/auth/session',{headers:{Cookie:cookie},ca:f.ca});
  assert.equal(refreshed.body.authenticated,true);
  assert.notEqual(refreshed.body.csrfToken,firstCsrf);
  const stale=await call(port,'/api/v1/auth/logout',{method:'POST',headers:{Origin:origin,Cookie:cookie,'X-CSRF-Token':firstCsrf},ca:f.ca});
  assert.equal(stale.status,403);
  const logout=await call(port,'/api/v1/auth/logout',{method:'POST',headers:{Origin:origin,Cookie:cookie,'X-CSRF-Token':refreshed.body.csrfToken},ca:f.ca});
  assert.equal(logout.status,200);
  assert.equal((await call(port,'/api/v1/auth/session',{headers:{Cookie:cookie},ca:f.ca})).body.authenticated,false);
  const login=await call(port,'/api/v1/auth/login',{method:'POST',body:{password:'a-long-local-admin-password'},headers:{Origin:origin},ca:f.ca});
  assert.equal(login.status,200);
  const secondCookie=login.headers['set-cookie'][0].split(';')[0];
  const bad=await call(port,'/api/v1/admin/connections',{headers:{Cookie:secondCookie},ca:f.ca});
  assert.equal(bad.status,200);
});


for(const api of [232,570])test('authenticated HTTPS inventory route through actual transport API '+api,async t=>{
  const f=await fixture(t),server=await createGateway(f.config);
  const legacy=api===232,parameters=legacy?'/api/part/parameter/':'/api/parameter/';
  const paths=Object.fromEntries(['/api/part/',parameters,parameters+'template/','/api/company/part/manufacturer/','/api/company/part/'].map(p=>[p,{get:{}}]));
  let hits=0,mode='ok';
  const upstream=createSyntheticUpstream((req,res)=>{
    hits++;
    assert.equal(req.headers.authorization,'Token synthetic-inventory-token');
    const u=new URL(req.url,'http://127.0.0.1');
    assert.equal(req.method,'GET');
    let data;
    if(u.pathname==='/api/')data={server:'InvenTree',version:legacy?'0.16.7':'1.7.4',apiVersion:api};
    else if(u.pathname==='/api/schema/')data={openapi:'3.0.0',paths};
    else if(u.pathname==='/api/company/part/manufacturer/'){
      if(mode==='match-denied'){res.writeHead(403);res.end('synthetic secret diagnostic');return}
      data=[{pk:11,part:1,manufacturer:2,manufacturer_detail:{pk:2,name:'Example'},MPN:'FIX-1'}];
    }else if(u.pathname==='/api/company/part/')data=[];
    else if(u.pathname==='/api/part/'){
      if(mode==='forbidden'){res.writeHead(403);res.end('synthetic secret diagnostic');return}
      if(mode==='malformed'){res.writeHead(200);res.end('not json');return}
      data=[{pk:1,name:'Fixture resistor',description:'fixture',IPN:'FIX-1',category:3,internal:'not exposed'}];
    }else{res.writeHead(404);res.end();return}
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data));
  });
  t.after(async()=>{
    for(const s of [server,upstream]){s.closeAllConnections();await new Promise(resolve=>s.close(resolve))}
    await rm(f.directory,{recursive:true,force:true});
  });
  await Promise.all([server,upstream].map(s=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)})));
  const port=server.address().port,origin='https://127.0.0.1:'+port;
  assert.equal((await call(port,'/api/v1/parts',{ca:f.ca})).status,401);
  const setup=await call(port,'/api/v1/setup',{method:'POST',body:{setupToken:(await readFile(server.gatewaySetupTokenPath,'utf8')).trim(),password:'a-long-local-admin-password'},headers:{Origin:origin},ca:f.ca});
  const headers={Cookie:setup.headers['set-cookie'][0].split(';')[0],Origin:origin,'X-CSRF-Token':setup.body.csrfToken};
  assert.equal((await call(port,'/api/v1/parts',{headers,ca:f.ca})).status,503);
  const saved=await call(port,'/api/v1/admin/connections/inventree',{method:'PUT',headers,ca:f.ca,body:{baseUrl:'http://127.0.0.1:'+upstream.address().port,token:'synthetic-inventory-token',allowInsecureHttpOnPrivateNetwork:true}});
  assert.equal(saved.status,200);
  assert.equal((await call(port,'/api/v1/parts',{method:'POST',headers,ca:f.ca})).status,405);
  assert.equal((await call(port,'/api/v1/parts?limit=101',{headers,ca:f.ca})).status,400);
  assert.equal(hits,0);
  const result=await call(port,'/api/v1/parts?limit=1',{headers,ca:f.ca});
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.deepEqual(result.body,{items:[{id:'1',name:'Fixture resistor',ipn:'FIX-1',description:'fixture',categoryId:'3'}],total:1,offset:0,limit:1,nextOffset:null});
  const matchPath='/api/v1/photo-intake/match',matchBody={name:'Fixture resistor',manufacturer:'Example',mpn:'FIX-1'};
  assert.equal((await call(port,matchPath,{method:'POST',headers:{Origin:origin,Cookie:headers.Cookie},body:matchBody,ca:f.ca})).status,403);
  const match=await call(port,matchPath,{method:'POST',headers,body:matchBody,ca:f.ca});
  assert.equal(match.status,200,JSON.stringify(match.body));assert.deepEqual(match.body.result,{decision:'reuse',ids:['1']});assert.equal(match.body.writeEnabled,false);
  mode='match-denied';
  const denied=await call(port,matchPath,{method:'POST',headers,body:matchBody,ca:f.ca});
  assert.equal(denied.status,403);assert.equal(denied.body.code,'UPSTREAM_PERMISSION_DENIED');assert.match(denied.body.correlationId,/^[0-9a-f-]{36}$/);
  for(const [next,status,code] of [['forbidden',403,'UPSTREAM_PERMISSION_DENIED'],['malformed',502,'UPSTREAM_INVALID_RESPONSE']]){
    mode=next;const failure=await call(port,'/api/v1/parts',{headers,ca:f.ca});
    assert.equal(failure.status,status);assert.equal(failure.body.code,code);
    assert.match(failure.body.correlationId,/^[0-9a-f-]{36}$/);
    assert.ok(!JSON.stringify(failure.body).includes('synthetic secret'));
  }
});


test('authenticated AI routes use the actual transport and bounded multipart without write authority',async t=>{
  const f=await fixture(t),server=await createGateway(f.config);
  let hits=0;
  const upstream=createSyntheticUpstream((req,res)=>{
    hits++;
    assert.equal(req.url,'/v1/chat/completions');
    assert.equal(req.headers.authorization,'Bearer synthetic-agent-key');
    const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{
      const payload=JSON.parse(Buffer.concat(chunks));
      assert.equal(payload.model,'synthetic-model');
      const photo=Array.isArray(payload.messages[1].content);
      const output=photo?{kind:'package',readability:'clear',rawText:'SMD resistor 10kΩ 0603 10 PCS',name:'SMD resistor',manufacturer:null,mpn:null,supplier:null,sku:null,category:'resistor.smd',parameters:{resistance:'10kΩ',package:'0603'}}:{suggestions:[{key:'rated_power',value:'0.1W',evidence:[{url:'https://fabricated.example',locator:'page 1'}]}]};
      res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(output)},finish_reason:'stop'}]}));
    });
  });
  t.after(async()=>{
    for(const s of [server,upstream]){s.closeAllConnections();await new Promise(resolve=>s.close(resolve))}
    await rm(f.directory,{recursive:true,force:true});
  });
  await Promise.all([server,upstream].map(s=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)})));
  const port=server.address().port,origin='https://127.0.0.1:'+port;
  const setup=await call(port,'/api/v1/setup',{method:'POST',body:{setupToken:(await readFile(server.gatewaySetupTokenPath,'utf8')).trim(),password:'a-long-local-admin-password'},headers:{Origin:origin},ca:f.ca});
  const headers={Cookie:setup.headers['set-cookie'][0].split(';')[0],Origin:origin,'X-CSRF-Token':setup.body.csrfToken};
  const route='/api/v1/enrichment/suggest',input={name:'Fixture',category:'resistor.smd',manufacturer:'Example',mpn:'FIX-1',known:{rated_power:null},allowedKeys:['rated_power']};
  assert.equal((await call(port,route,{method:'POST',body:input,ca:f.ca})).status,401);
  assert.equal((await call(port,route,{method:'POST',headers:{Origin:origin,Cookie:headers.Cookie},body:input,ca:f.ca})).status,403);
  assert.equal((await call(port,route,{method:'POST',headers,body:input,ca:f.ca})).status,503);
  const saved=await call(port,'/api/v1/admin/connections/ai',{method:'PUT',headers,ca:f.ca,body:{baseUrl:'http://127.0.0.1:'+upstream.address().port+'/v1',apiKey:'synthetic-agent-key',model:'synthetic-model',allowInsecureHttpOnPrivateNetwork:true}});
  assert.equal(saved.status,200);
  assert.equal(hits,0);
  const result=await call(port,route,{method:'POST',headers,body:input,ca:f.ca});
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(result.body.retrievalVerified,false);assert.equal(result.body.writeEnabled,false);
  assert.ok(!JSON.stringify(result.body).includes('fabricated.example'));
  const photo=new FormData();
  photo.append('photo',new File([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf5sAAAAASUVORK5CYII=','base64')],'synthetic.png',{type:'image/png'}));
  const encoded=new Request('https://gateway.invalid',{method:'POST',body:photo});
  const resultPhoto=await call(port,'/api/v1/photo-intake/recognize',{method:'POST',headers:{...headers,'Content-Type':encoded.headers.get('content-type')},body:Buffer.from(await encoded.arrayBuffer()),ca:f.ca});
  assert.equal(resultPhoto.status,200,JSON.stringify(resultPhoto.body));assert.equal(resultPhoto.body.evidence.quantity,10);assert.equal(resultPhoto.body.writeEnabled,false);
  assert.equal(hits,2);
});


for(const api of [232,570])test('authenticated native receipt prepare/approve/execute/stop API '+api,async t=>{
  const f=await fixture(t),server=await createGateway(f.config),legacy=api===232;
  const stock=[{pk:9,part:42,location:2,quantity:'10',batch:'B',serial:null,status:10}],writes=[];
  const schema={openapi:'3.0.3',paths:{'/api/part/{id}/':{get:{}},'/api/stock/location/':{get:{}},'/api/stock/':{get:{},post:{}},...(legacy?{'/api/stock/location/{id}/':{get:{}}}:{})}};
  const upstream=createSyntheticUpstream(async(req,res)=>{
    assert.equal(req.headers.authorization,'Token synthetic-inventory-token');
    const u=new URL(req.url,'http://127.0.0.1'),method=req.method;let data;
    if(u.pathname==='/api/')data={server:'InvenTree',version:legacy?'0.16.7':'1.7.4',apiVersion:api};
    else if(u.pathname==='/api/user/me/')data={pk:1};
    else if(u.pathname==='/api/schema/')data=schema;
    else if(u.pathname==='/api/part/42/')data={pk:42,name:'Fixture part',IPN:'P42',category:11,active:true,trackable:false,virtual:false};
    else if(u.pathname==='/api/stock/location/')data=[{pk:1,name:'Root',parent:null,structural:true,external:false},{pk:2,name:'Shelf',parent:1,structural:false,external:false}];
    else if(legacy&&/^\/api\/stock\/location\/[12]\/$/.test(u.pathname))data=[{pk:1,name:'Root',parent:null,structural:true,external:false},{pk:2,name:'Shelf',parent:1,structural:false,external:false}].find(x=>String(x.pk)===u.pathname.split('/')[4]);
    else if(u.pathname==='/api/stock/'&&method==='GET'){assert.equal(u.searchParams.get('location'),'2');assert.equal(u.searchParams.get('cascade'),'false');data=stock}
    else if(u.pathname==='/api/stock/'&&method==='POST'){
      const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString());writes.push(body);
      const created={pk:10+stock.length,...body,batch:null,serial:null,status:10};stock.push(created);
      res.writeHead(201,{'Content-Type':'application/json'});res.end(JSON.stringify(legacy?created:[created]));return;
    }else{res.writeHead(404);res.end();return}
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data));
  });
  t.after(async()=>{for(const s of [server,upstream]){s.closeAllConnections();await new Promise(resolve=>s.close(resolve))}await rm(f.directory,{recursive:true,force:true})});
  await Promise.all([server,upstream].map(s=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)})));
  const port=server.address().port,origin='https://127.0.0.1:'+port;
  const setup=await call(port,'/api/v1/setup',{method:'POST',body:{setupToken:(await readFile(server.gatewaySetupTokenPath,'utf8')).trim(),password:'a-long-local-admin-password'},headers:{Origin:origin},ca:f.ca});
  const headers={Cookie:setup.headers['set-cookie'][0].split(';')[0],Origin:origin,'X-CSRF-Token':setup.body.csrfToken};
  assert.equal((await call(port,'/api/v1/admin/connections/inventree',{method:'PUT',headers,ca:f.ca,body:{baseUrl:'http://127.0.0.1:'+upstream.address().port,token:'synthetic-inventory-token',allowInsecureHttpOnPrivateNetwork:true}})).status,200);
  const input={id:'receipt:'+api,kind:'receive-existing-part',payload:{partId:'42',locationId:'2',quantity:3}},route='/api/v1/native/prepare';
  const invalidId=await call(port,route,{method:'POST',body:{mode:'disposable',disposableConfirmed:true,input:{...input,id:'receipt 1'}},headers,ca:f.ca});assert.equal(invalidId.status,400);
  assert.equal((await call(port,route,{method:'POST',body:{mode:'disposable',disposableConfirmed:true,input},headers:{Origin:origin,Cookie:headers.Cookie},ca:f.ca})).status,403);
  assert.equal((await call(port,route,{method:'POST',body:{mode:'disposable',disposableConfirmed:true,input},ca:f.ca})).status,401);
  const denied=await call(port,route,{method:'POST',body:{mode:'disposable',input},headers,ca:f.ca});assert.equal(denied.status,403);
  const context=await call(port,'/api/v1/native-context',{method:'POST',body:{mode:'disposable',disposableConfirmed:true},headers,ca:f.ca});
  assert.equal(context.status,200,JSON.stringify(context.body));assert.equal(context.body.writeEnabled,false);
  const scope=context.body.scope,queuePath='/api/v1/native-context/queue';
  const queue=async(action,extra={})=>call(port,queuePath,{method:'POST',body:{scope,action,...extra},headers,ca:f.ca});
  assert.equal((await queue('save',{items:[input]})).status,200);
  assert.equal((await queue('get')).body.items[0].id,input.id);
  const prepared=await call(port,route,{method:'POST',body:{mode:'disposable',disposableConfirmed:true,input,queueScope:scope},headers,ca:f.ca});
  assert.equal(prepared.status,201,JSON.stringify(prepared.body));assert.equal(prepared.body.executionAllowed,false);assert.equal(prepared.body.preparation.target.apiVersion,legacy?232:undefined);assert.equal(writes.length,0);
  const approval={preparationSha256:await browserPreparationHash(prepared.body.preparation),disposableConfirmed:true,visibilityConfirmed:true,exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,sourceAndMappingConfirmed:true,writeAuthorized:true};
  const executed=await call(port,'/api/v1/native/'+encodeURIComponent(input.id)+'/execute',{method:'POST',body:{approval,disposableConfirmed:true},headers,ca:f.ca});
  assert.equal(executed.status,200,JSON.stringify(executed.body));assert.equal(executed.body.state,'verified');assert.equal(executed.body.result.status,'verified');assert.equal(writes.length,1);
  const status=await call(port,'/api/v1/native/'+encodeURIComponent(input.id),{headers:{Cookie:headers.Cookie},ca:f.ca});assert.equal(status.status,200);assert.equal(status.body.state,'verified');assert.equal(Object.hasOwn(status.body,'productionEvidence'),false);
  const replay=await call(port,'/api/v1/native/'+encodeURIComponent(input.id)+'/execute',{method:'POST',body:{approval,disposableConfirmed:true},headers,ca:f.ca});assert.equal(replay.status,409);assert.equal(writes.length,1);
  assert.deepEqual((await queue('resume')).body.items,[]);
  // A normal 10x10 cabinet creates 100 leaves plus final metadata.
  const layout=newCabinet('cabinet-12345678-1234-1234-1234-123456789abc','Fixture cabinet',{layers:1,rows:10,cols:10},'FIX');
  const bindings=Object.fromEntries(layout.cells.flatMap(c=>c.drawer.compartments.map(x=>[x.id,'@new'])));
  let sequence=0;
  const items=nativeLayoutMigration({rootId:'1',expectedMetadata:{},layout,tree:[{id:'1',name:'Root',parentId:null,structural:true}],bindings,stocks:{},moves:[]},()=>('12345678-1234-1234-1234-'+String(++sequence).padStart(12,'0')));
  assert.equal(items.length,101);
  assert.ok(Buffer.byteLength(JSON.stringify({scope,action:'save',items}))>64*1024);
  const largeSaved=await queue('save',{items});assert.equal(largeSaved.status,200,JSON.stringify(largeSaved.body));
  assert.deepEqual((await queue('get')).body.items,items);
  assert.equal((await queue('stop',{head:items[0].id})).status,200);
  assert.deepEqual((await queue('get')).body.items,[]);
  const oversizedPrepare=await call(port,route,{method:'POST',headers,ca:f.ca,body:{mode:'disposable',disposableConfirmed:true,input:{...input,id:'large-single',padding:'x'.repeat(64*1024)}}});
  assert.equal(oversizedPrepare.status,413);assert.equal(writes.length,1);
  const history=await call(port,'/api/v1/native-context/history',{method:'POST',body:{scope,action:'list'},headers,ca:f.ca});
  assert.equal(history.body.items[0].state,'verified');assert.equal(Object.hasOwn(history.body.items[0],'productionEvidence'),false);
  const stoppedInput={...input,id:'stop:'+api},stopped=await call(port,route,{method:'POST',body:{mode:'disposable',disposableConfirmed:true,input:stoppedInput},headers,ca:f.ca});assert.equal(stopped.status,201,JSON.stringify(stopped.body));
  const stop=await call(port,'/api/v1/native/'+encodeURIComponent(stoppedInput.id)+'/stop',{method:'POST',body:{},headers,ca:f.ca});assert.equal(stop.status,200);assert.equal(stop.body.state,'cancelled');assert.equal(writes.length,1);
  const listed=await call(port,'/api/v1/native',{headers:{Cookie:headers.Cookie},ca:f.ca});assert.equal(listed.status,200);assert.equal(listed.body.items.length,2);
  const prod=await call(port,route,{method:'POST',body:{mode:'production',productionActivationConfirmed:true,productionEvidence:{},input:{...input,id:'prod:'+api}},headers,ca:f.ca});assert.equal(prod.status,403);assert.equal(writes.length,1);
});
test('native lost acknowledgement is durably unknown and recovery never replays a write',async t=>{
  const f=await fixture(t),server=await createGateway(f.config),stock=[{pk:9,part:42,location:2,quantity:'10',batch:'B',serial:null,status:10}],writes=[];
  const schema={openapi:'3.0.3',paths:{'/api/part/{id}/':{get:{}},'/api/stock/location/':{get:{}},'/api/stock/':{get:{},post:{}}}};let loseNext=true;
  const upstream=createSyntheticUpstream(async(req,res)=>{
    assert.equal(req.headers.authorization,'Token synthetic-inventory-token');const u=new URL(req.url,'http://127.0.0.1'),method=req.method;let data;
    if(u.pathname==='/api/')data={server:'InvenTree',version:'1.7.4',apiVersion:570};
    else if(u.pathname==='/api/user/me/')data={pk:1};
    else if(u.pathname==='/api/schema/')data=schema;
    else if(u.pathname==='/api/part/42/')data={pk:42,name:'Fixture part',IPN:'P42',category:11,active:true,trackable:false,virtual:false};
    else if(u.pathname==='/api/stock/location/')data=[{pk:1,name:'Root',parent:null,structural:true},{pk:2,name:'Shelf',parent:1,structural:false}];
    else if(u.pathname==='/api/stock/'&&method==='GET')data=stock;
    else if(u.pathname==='/api/stock/'&&method==='POST'){
      const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString());writes.push(body);stock.push({pk:10,...body,batch:null,serial:null,status:10});
      if(loseNext){loseNext=false;req.socket.destroy();return}
      res.writeHead(201,{'Content-Type':'application/json'});res.end(JSON.stringify([{pk:10,...body,batch:null,serial:null,status:10}]));return;
    }else{res.writeHead(404);res.end();return}
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data));
  });
  t.after(async()=>{for(const s of [server,upstream]){s.closeAllConnections();await new Promise(resolve=>s.close(resolve))}await rm(f.directory,{recursive:true,force:true})});
  await Promise.all([server,upstream].map(s=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)})));
  const port=server.address().port,origin='https://127.0.0.1:'+port;
  const setup=await call(port,'/api/v1/setup',{method:'POST',body:{setupToken:(await readFile(server.gatewaySetupTokenPath,'utf8')).trim(),password:'a-long-local-admin-password'},headers:{Origin:origin},ca:f.ca});
  const headers={Cookie:setup.headers['set-cookie'][0].split(';')[0],Origin:origin,'X-CSRF-Token':setup.body.csrfToken};
  assert.equal((await call(port,'/api/v1/admin/connections/inventree',{method:'PUT',headers,ca:f.ca,body:{baseUrl:'http://127.0.0.1:'+upstream.address().port,token:'synthetic-inventory-token',allowInsecureHttpOnPrivateNetwork:true}})).status,200);
  const input={id:'lost-ack',kind:'receive-existing-part',payload:{partId:'42',locationId:'2',quantity:3}};
  const prepared=await call(port,'/api/v1/native/prepare',{method:'POST',headers,ca:f.ca,body:{mode:'disposable',disposableConfirmed:true,input}});assert.equal(prepared.status,201,JSON.stringify(prepared.body));
  const approval={preparationSha256:await browserPreparationHash(prepared.body.preparation),disposableConfirmed:true,visibilityConfirmed:true,exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,sourceAndMappingConfirmed:true,writeAuthorized:true};
  const executed=await call(port,'/api/v1/native/lost-ack/execute',{method:'POST',headers,ca:f.ca,body:{approval,disposableConfirmed:true}});
  assert.equal(executed.status,200,JSON.stringify(executed.body));assert.equal(executed.body.state,'unknown');assert.match(executed.body.ackBinding,/^[a-f0-9]{64}$/);assert.equal(writes.length,1);
  const recovered=await call(port,'/api/v1/native/lost-ack/recover',{method:'POST',headers,ca:f.ca,body:{disposableConfirmed:true}});
  assert.equal(recovered.status,200,JSON.stringify(recovered.body));assert.equal(recovered.body.state,'unknown');assert.equal(writes.length,1);
});


for(const api of [232,570])test('Gateway native categories/templates/association/location and split transfer API '+api,async t=>{
  const f=await fixture(t),server=await createGateway(f.config),legacy=api===232;
  const categories=[{pk:1,name:'Root',description:'',parent:null,structural:true},{pk:2,name:'Resistors',description:'',parent:1,structural:false},{pk:5,name:'Other',description:'',parent:1,structural:false}];
  const templates=[{pk:3,name:'Resistance',description:'',units:'Ω',checkbox:false,choices:'',...(legacy?{}:{model_type:'part.part',enabled:true,selectionlist:null})}];
  const templatePath=legacy?'/api/part/parameter/template/':'/api/parameter/template/';
  const relations=[{pk:4,category:5,[legacy?'parameter_template':'template']:3,default_value:'12'}];
  const locations=[{pk:1,name:'Cabinet',parent:null,structural:true,...(legacy?{external:false}:{})},{pk:2,name:'A',parent:1,structural:false,...(legacy?{external:false}:{})},{pk:3,name:'B',parent:1,structural:false,...(legacy?{external:false}:{})}];
  const metadataPath=legacy?'/api/stock/location/1/metadata/':'/api/metadata/stocklocation/1/';
  const seen=[];
  const stock={pk:9,part:42,location:2,quantity:'10.2500',batch:'B1',serial:null,status:10,supplier_part:5,purchase_order:6,sales_order:null,owner:null,customer:null,parent:null,belongs_to:null,consumed_by:null,packaging:'bag',expiry_date:null,allocated:'0',in_stock:true,is_building:false,child_items:0,installed_items:0};
  const dest={...stock,pk:10,location:3,quantity:'1.00',batch:'B2'},stocks=[structuredClone(stock),structuredClone(dest)],writes=[];
  let metadata={other:4};
  const schema={openapi:'3.0.3',paths:{'/api/part/category/':{get:{},post:{}},[templatePath]:{get:{},post:{}},'/api/part/category/parameters/':{get:{},post:{}},'/api/stock/location/':{get:{},post:{}},'/api/stock/location/{id}/':{get:{},patch:{}},[legacy?'/api/stock/location/{id}/metadata/':'/api/metadata/{model}/{id}/']:{get:{},patch:{}},'/api/stock/':{get:{}},'/api/stock/transfer/':{post:{}}}};
  const upstream=createSyntheticUpstream(async(req,res)=>{
    assert.equal(req.headers.authorization,'Token synthetic-inventory-token');
    const u=new URL(req.url,'http://127.0.0.1'),method=req.method,path=u.pathname;seen.push(method+' '+path+u.search);let data;
    if(path==='/api/')data={server:'InvenTree',version:legacy?'0.16.7':'1.7.4',apiVersion:api};
    else if(path==='/api/user/me/')data={pk:1};
    else if(path==='/api/schema/')data=schema;
    else if(method==='GET'&&path==='/api/part/category/')data=categories;
    else if(method==='GET'&&path===templatePath)data=templates;
    else if(method==='GET'&&path==='/api/part/category/parameters/')data=relations;
    else if(method==='GET'&&path==='/api/stock/location/')data=locations;
    else if(method==='GET'&&path===metadataPath)data={metadata};
    else if(method==='GET'&&/^\/api\/stock\/location\/\d+\/$/.test(path))data=locations.find(x=>x.pk===Number(path.split('/').at(-2)));
    else if(method==='GET'&&path==='/api/stock/'){
      let rows=stocks.filter(x=>String(x.location)===u.searchParams.get('location'));
      if(legacy){const filter=u.searchParams.get('in_stock');if(filter!==null)rows=rows.filter(x=>String(x.in_stock)===filter);data=rows.map(({in_stock,...x})=>({...x,build:null,quantity:Number(x.quantity),allocated:Number(x.allocated)}))}
      else data=rows;
    }else if(method==='POST'||method==='PATCH'){
      const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString());writes.push({path,method,body});
      if(path==='/api/part/category/'){data={pk:11,...body};categories.push(data)}
      else if(path===templatePath){data={pk:12,...body,...(legacy?{}:{model_type:'part.part',enabled:true,selectionlist:null})};templates.push(data)}
      else if(path==='/api/part/category/parameters/'){data={pk:13,...body};relations.push(data)}
      else if(path==='/api/stock/location/'){data={pk:14,...body,...(legacy?{external:false}:{})};locations.push(data)}
      else if(/^\/api\/stock\/location\/\d+\/$/.test(path)&&method==='PATCH'){data=locations.find(x=>x.pk===Number(path.split('/').at(-2)));data.name=body.name}
      else if(path===metadataPath&&method==='PATCH'){metadata=body.metadata;data={metadata}}
      else if(path==='/api/stock/transfer/'){
        assert.equal(legacy?!Object.hasOwn(body.items[0],'merge'):body.items[0].merge===false,true);
        const item=stocks.find(x=>x.pk===body.items[0].pk),quantity=Number(body.items[0].quantity),remaining=Number(item.quantity)-quantity;
        if(remaining>0){stocks.push({...item,pk:15,parent:item.pk,location:body.location,quantity:quantity.toFixed(4),child_items:0});item.quantity=remaining.toFixed(4);item.child_items++}
        else item.location=body.location;
        data=body;
      }else{res.writeHead(404);res.end();return}
      res.writeHead(method==='POST'?201:200,{'Content-Type':'application/json'});res.end(JSON.stringify(data));return;
    }else{res.writeHead(404);res.end();return}
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data));
  });
  t.after(async()=>{for(const s of [server,upstream]){s.closeAllConnections();await new Promise(resolve=>s.close(resolve))}await rm(f.directory,{recursive:true,force:true})});
  await Promise.all([server,upstream].map(s=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)})));
  const port=server.address().port,origin='https://127.0.0.1:'+port;
  const setup=await call(port,'/api/v1/setup',{method:'POST',body:{setupToken:(await readFile(server.gatewaySetupTokenPath,'utf8')).trim(),password:'a-long-local-admin-password'},headers:{Origin:origin},ca:f.ca});
  const headers={Cookie:setup.headers['set-cookie'][0].split(';')[0],Origin:origin,'X-CSRF-Token':setup.body.csrfToken};
  assert.equal((await call(port,'/api/v1/admin/connections/inventree',{method:'PUT',headers,ca:f.ca,body:{baseUrl:'http://127.0.0.1:'+upstream.address().port,token:'synthetic-inventory-token',allowInsecureHttpOnPrivateNetwork:true}})).status,200);
  const ops=[
    {id:'category',kind:'create-category',payload:{expectedAbsent:true,name:'MCU',description:'Fixture',parentId:'1',structural:false}},
    {id:'template',kind:'create-parameter-template',payload:{expectedAbsent:true,name:'CPU Core',units:'',description:'Fixture',modelType:'part.part',fieldType:'string'}},
    {id:'associate',kind:'associate-category-template',payload:{categoryId:'2',templateId:'3',categoryKey:'resistor.smd',fieldKey:'resistance',reviews:[{templateId:'3',name:'Resistance',unit:'Ω',type:'number',confirmed:true}]}},
    {id:'location',kind:'create-location',payload:{expectedAbsent:true,physicalConfirmed:true,parentId:'1',parentName:'Cabinet',name:'C',description:'Fixture drawer',structural:false}},
    {id:'split',kind:'transfer-stock',payload:{physicalConfirmed:true,sourceId:'2',targetId:'3',stockItemId:'9',partId:'42',quantity:'4.125',splitConfirmed:true}}
  ];
  for(const operation of ops){
    const input={id:operation.id,kind:'operation',payload:operation};
    const prepared=await call(port,'/api/v1/native/prepare',{method:'POST',headers,ca:f.ca,body:{mode:'disposable',disposableConfirmed:true,input}});
    assert.equal(prepared.status,201,operation.id+': '+JSON.stringify(prepared.body)+' upstream='+JSON.stringify(seen));assert.equal(prepared.body.executionAllowed,false);
    const approval={preparationSha256:await browserPreparationHash(prepared.body.preparation),disposableConfirmed:true,visibilityConfirmed:true,exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,sourceAndMappingConfirmed:true,writeAuthorized:true};
    const executed=await call(port,'/api/v1/native/'+encodeURIComponent(input.id)+'/execute',{method:'POST',headers,ca:f.ca,body:{approval,disposableConfirmed:true}});
    assert.equal(executed.status,200,JSON.stringify(executed.body));assert.equal(executed.body.state,'verified');assert.equal(executed.body.result.status,'verified');
  }
  assert.deepEqual(writes.map(x=>x.path),['/api/part/category/',templatePath,'/api/part/category/parameters/','/api/stock/location/','/api/stock/transfer/']);
  assert.equal(writes.length,5);assert.equal(stocks[0].quantity,'6.1250');assert.equal(stocks.at(-1).parent,9);assert.equal(stocks.at(-1).quantity,'4.1250');
});


for(const api of [232,570])test('Gateway native Part create is authenticated, exact and readback-verified API '+api,async t=>{
  const f=await fixture(t),server=await createGateway(f.config),legacy=api===232;
  const info={server:'InvenTree',version:legacy?'0.16.7':'1.7.4',apiVersion:api},schema={openapi:'3.0.3',paths:{'/api/part/category/{id}/':{get:{}},'/api/part/':{get:{},post:{}},'/api/part/{id}/':{get:{}},'/api/stock/':{get:{}},[legacy?'/api/part/parameter/':'/api/parameter/']:{get:{}}}};
  const category={pk:7,name:'Resistors',structural:false},parts=[],stock=[],parameters=[],writes=[];
  const parameterPath=legacy?'/api/part/parameter/':'/api/parameter/';
  const upstream=createSyntheticUpstream(async(req,res)=>{
    assert.equal(req.headers.authorization,'Token synthetic-inventory-token');
    const u=new URL(req.url,'http://127.0.0.1'),method=req.method;let data;
    if(u.pathname==='/api/')data=info;
    else if(u.pathname==='/api/user/me/')data={pk:1};
    else if(u.pathname==='/api/schema/')data=schema;
    else if(u.pathname==='/api/part/category/7/')data=category;
    else if(u.pathname==='/api/part/42/')data=parts.find(x=>x.pk===42);
    else if(u.pathname==='/api/part/'&&method==='GET'){assert.equal(u.searchParams.get('IPN'),'FIX-001');data=parts.filter(x=>x.IPN==='FIX-001')}
    else if(u.pathname==='/api/stock/'){assert.equal(u.searchParams.get('part'),'42');assert.equal(u.searchParams.get('include_variants'),'false');data=stock}
    else if(u.pathname===parameterPath){if(legacy)assert.equal(u.search,'?part=42');else{assert.equal(u.searchParams.get('model_type'),'part.part');assert.equal(u.searchParams.get('model_id'),'42')}data=parameters}
    else if(u.pathname==='/api/part/'&&method==='POST'){
      const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString());writes.push(body);
      const {copy_category_parameters,...rest}=body,created={pk:42,...rest};parts.push(created);
      res.writeHead(201,{'Content-Type':'application/json'});res.end(JSON.stringify(created));return;
    }else{res.writeHead(404);res.end();return}
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data));
  });
  t.after(async()=>{for(const s of [server,upstream]){s.closeAllConnections();await new Promise(resolve=>s.close(resolve))}await rm(f.directory,{recursive:true,force:true})});
  await Promise.all([server,upstream].map(s=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)})));
  const port=server.address().port,origin='https://127.0.0.1:'+port;
  const setup=await call(port,'/api/v1/setup',{method:'POST',body:{setupToken:(await readFile(server.gatewaySetupTokenPath,'utf8')).trim(),password:'a-long-local-admin-password'},headers:{Origin:origin},ca:f.ca});
  const headers={Cookie:setup.headers['set-cookie'][0].split(';')[0],Origin:origin,'X-CSRF-Token':setup.body.csrfToken};
  assert.equal((await call(port,'/api/v1/admin/connections/inventree',{method:'PUT',headers,ca:f.ca,body:{baseUrl:'http://127.0.0.1:'+upstream.address().port,token:'synthetic-inventory-token',allowInsecureHttpOnPrivateNetwork:true}})).status,200);
  const input={id:'create-part-'+api,kind:'create-part',payload:{ipn:'FIX-001',categoryId:'7',categoryName:'Resistors',name:'Fixture resistor',description:'Partial',units:'pcs'}};
  const prepared=await call(port,'/api/v1/native/prepare',{method:'POST',headers,ca:f.ca,body:{mode:'disposable',disposableConfirmed:true,input}});
  assert.equal(prepared.status,201,JSON.stringify(prepared.body));assert.equal(prepared.body.executionAllowed,false);assert.equal(writes.length,0);
  const approval={preparationSha256:await browserPreparationHash(prepared.body.preparation),disposableConfirmed:true,visibilityConfirmed:true,exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,sourceAndMappingConfirmed:true,writeAuthorized:true};
  const executed=await call(port,'/api/v1/native/'+encodeURIComponent(input.id)+'/execute',{method:'POST',headers,ca:f.ca,body:{approval,disposableConfirmed:true}});
  assert.equal(executed.status,200,JSON.stringify(executed.body));assert.equal(executed.body.state,'verified');assert.equal(executed.body.result.status,'verified');assert.equal(writes.length,1);
  assert.equal(writes[0].copy_category_parameters,false);if(legacy)assert.equal(writes[0].minimum_stock,0);
  const replay=await call(port,'/api/v1/native/'+encodeURIComponent(input.id)+'/execute',{method:'POST',headers,ca:f.ca,body:{approval,disposableConfirmed:true}});
  assert.equal(replay.status,409);assert.equal(writes.length,1);
});

test('Gateway serves same-origin PWA assets with SPA fallback, strict cache policy and traversal protection',async t=>{
  const f=await fixture(t),webRoot=join(f.directory,'web-dist');
  await mkdir(join(webRoot,'assets'),{recursive:true});
  await writeFile(join(webRoot,'index.html'),'<!doctype html><html><body><div id="root"></div><script type="module" src="./assets/app-12345678.js"></script></body></html>');
  await writeFile(join(webRoot,'assets','app-12345678.js'),'globalThis.sameOriginPwa=true;');
  await writeFile(join(webRoot,'sw.js'),'self.addEventListener("fetch",()=>{});');
  await writeFile(join(webRoot,'manifest.webmanifest'),JSON.stringify({name:'Synthetic PWA',start_url:'/',scope:'/'}));
  await writeFile(join(webRoot,'secret.txt'),'inside');
  const server=await createGateway(f.config,{webRoot});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(f.directory,{recursive:true,force:true})});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,f.config.host,resolve)});
  const port=server.address().port,home=await rawCall(port,'/',{ca:f.ca});
  assert.equal(home.status,200);assert.match(home.body,/id="root"/);assert.match(home.headers['content-type'],/text\/html/);assert.equal(home.headers['cache-control'],'no-cache');
  assert.match(home.headers['content-security-policy'],/connect-src 'self'/);assert.match(home.headers['content-security-policy'],/frame-ancestors 'none'/);
  const spa=await rawCall(port,'/inventory/parts',{ca:f.ca});assert.equal(spa.status,302);assert.equal(spa.headers.location,'/');assert.equal(spa.headers['cache-control'],'no-store');
  const canonical=await rawCall(port,spa.headers.location,{ca:f.ca});assert.equal(canonical.status,200);assert.equal(canonical.body,home.body);
  const script=canonical.body.match(/src="([^"]+)"/)[1],resolved=new URL(script,'https://127.0.0.1:'+port+spa.headers.location);
  assert.equal(resolved.pathname,'/assets/app-12345678.js');assert.equal((await rawCall(port,resolved.pathname,{ca:f.ca})).status,200);
  const nestedSlash=await rawCall(port,'/inventory/parts/',{ca:f.ca});assert.equal(nestedSlash.status,302);assert.equal(nestedSlash.headers.location,'/');
  const asset=await rawCall(port,'/assets/app-12345678.js?v=1',{ca:f.ca});assert.equal(asset.status,200);assert.match(asset.headers['content-type'],/javascript/);assert.equal(asset.headers['cache-control'],'public, max-age=31536000, immutable');
  const worker=await rawCall(port,'/sw.js',{ca:f.ca});assert.equal(worker.status,200);assert.equal(worker.headers['cache-control'],'no-cache');
  const manifest=await rawCall(port,'/manifest.webmanifest',{ca:f.ca});assert.equal(manifest.status,200);assert.match(manifest.headers['content-type'],/manifest/);
  const head=await rawCall(port,'/',{method:'HEAD',ca:f.ca});assert.equal(head.status,200);assert.equal(head.body,'');
  const missing=await call(port,'/assets/missing.js',{ca:f.ca});assert.equal(missing.status,404);assert.equal(missing.body.code,'NOT_FOUND');
  const api=await call(port,'/api/v1/not-real',{ca:f.ca});assert.equal(api.status,404);assert.equal(api.body.code,'NOT_FOUND');
  const traversal=await call(port,'/%2e%2e%2fsecret.txt',{ca:f.ca});assert.equal(traversal.status,404);
  const mutation=await call(port,'/inventory/parts',{method:'POST',body:{x:1},ca:f.ca});assert.equal(mutation.status,404);
});


test('local connection CLI uses authenticated HTTPS, consent policy and redacted status',async t=>{
  const f=await fixture(t),server=await createGateway(f.config);
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(f.directory,{recursive:true,force:true})});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,f.config.host,resolve)});
  const port=server.address().port,origin='https://127.0.0.1:'+port,password='synthetic-admin-password';
  assert.equal((await call(port,'/api/v1/setup',{method:'POST',body:{setupToken:(await readFile(server.gatewaySetupTokenPath,'utf8')).trim(),password},headers:{Origin:origin},ca:f.ca})).status,201);
  const config={...f.config,port},caPath=join(f.directory,'ca.crt');
  const run=(action,provider,connection)=>administerConnections(config,{action,provider,caPath,input:{password,...(connection?{connection}:{})}});
  assert.equal((await run('status')).inventree.configured,false);
  const inv={baseUrl:'http://127.0.0.1:8123',token:'synthetic-secret'};
  await assert.rejects(run('set','inventree',inv),/HTTP 400/);
  const saved=await run('set','inventree',{...inv,allowInsecureHttpOnPrivateNetwork:true});
  assert.equal(saved.inventree.transportMode,'private-http');assert.match(saved.inventree.risk,/unencrypted/);assert.ok(!JSON.stringify(saved).includes(inv.token));
  const ai=await run('set','ai',{baseUrl:'https://agent.example/v1',apiKey:'synthetic-ai-key',model:'fixture-model'});
  assert.equal(ai.ai.configured,true);assert.equal(ai.ai.model,'fixture-model');assert.ok(!JSON.stringify(ai).includes('synthetic-ai-key'));
  const lcsc=await run('set','lcsc',{apiKey:'synthetic-lcsc-key',apiSecret:'synthetic-lcsc-secret'});
  assert.equal(lcsc.lcsc.configured,true);assert.equal(lcsc.lcsc.apiKeyConfigured,true);assert.equal(lcsc.lcsc.apiSecretConfigured,true);
  assert.ok(!JSON.stringify(lcsc).includes('synthetic-lcsc-key'));assert.ok(!JSON.stringify(lcsc).includes('synthetic-lcsc-secret'));
  const gone=await run('remove','inventree');assert.equal(gone.inventree.configured,false);assert.equal(gone.ai.configured,true);assert.equal(gone.lcsc.configured,true);
  const lcscGone=await run('remove','lcsc');assert.equal(lcscGone.lcsc.configured,false);
  await assert.rejects(administerConnections(config,{action:'status',caPath:join(f.directory,'server.crt'),input:{password}}),/HTTPS request failed/);
});


test('connection tests use saved configuration, require CSRF and never return upstream data or credentials',async t=>{
  const f=await fixture(t),server=await createGateway(f.config);
  let calls=0;
  const upstream=createSyntheticUpstream(async(req,res)=>{
    calls++;assert.equal(req.url,'/v1/chat/completions');assert.equal(req.headers.authorization,'Bearer synthetic-test-key');
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const input=JSON.parse(Buffer.concat(chunks).toString());assert.equal(input.model,'fixture-model');assert.equal(input.messages.length,1);assert.equal(input.stream,false);
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:'synthetic private response'},finish_reason:'stop'}]}));
  });
  t.after(async()=>{for(const s of [server,upstream]){s.closeAllConnections();await new Promise(resolve=>s.close(resolve))}await rm(f.directory,{recursive:true,force:true})});
  await Promise.all([server,upstream].map(s=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)})));
  const port=server.address().port,origin='https://127.0.0.1:'+port,password='synthetic-admin-password',path='/api/v1/admin/connections/ai/test';
  const setup=await call(port,'/api/v1/setup',{method:'POST',body:{setupToken:(await readFile(server.gatewaySetupTokenPath,'utf8')).trim(),password},headers:{Origin:origin},ca:f.ca});
  const headers={Cookie:setup.headers['set-cookie'][0].split(';')[0],Origin:origin,'X-CSRF-Token':setup.body.csrfToken};
  assert.equal((await call(port,path,{method:'POST',body:{},ca:f.ca})).status,401);
  assert.equal((await call(port,path,{method:'POST',body:{},headers:{Cookie:headers.Cookie,Origin:origin},ca:f.ca})).status,403);
  assert.equal((await call(port,path,{method:'POST',body:{},headers,ca:f.ca})).status,503);
  assert.equal((await call(port,'/api/v1/admin/connections/ai',{method:'PUT',body:{baseUrl:'http://127.0.0.1:'+upstream.address().port+'/v1',apiKey:'synthetic-test-key',model:'fixture-model',allowInsecureHttpOnPrivateNetwork:true},headers,ca:f.ca})).status,200);
  assert.equal((await call(port,path,{method:'POST',body:{baseUrl:'https://other.invalid'},headers,ca:f.ca})).status,400);assert.equal(calls,0);
  const tested=await call(port,path,{method:'POST',body:{},headers,ca:f.ca});
  assert.equal(tested.status,200);assert.deepEqual(tested.body,{provider:'ai',verified:'ai-text',photoVerified:false,retrievalVerified:false,writeEnabled:false});assert.equal(calls,1);
  const cli=await administerConnections({...f.config,port},{action:'test',provider:'ai',caPath:join(f.directory,'ca.crt'),input:{password}});
  assert.deepEqual(cli,{provider:'ai',verified:'ai-text',writeEnabled:false});assert.equal(calls,2);
});


test('LCSC official search and details require Gateway HTTPS authentication and use only saved encrypted credentials',async t=>{
  const f=await fixture(t),providerCalls=[];
  const server=await createGateway(f.config,{lcscProviderFactory:connection=>{
    providerCalls.push({configured:connection.baseUrl==='https://ips.lcsc.com/rest/wmsc2agent/',apiKey:connection.apiKey,apiSecret:connection.apiSecret});
    return {
      async search(keyword){return [{productNumber:'C123456',name:'Synthetic capacitor',mpn:keyword,manufacturer:'Fixture Maker',package:'0603',description:null,productUrl:'https://www.lcsc.com/product-detail/C123456.html',imageUrl:'https://assets.lcsc.com/images/lcsc/900x900/fixture.jpg',datasheetUrl:'https://datasheet.lcsc.com/fixture.pdf'}]},
      async product(code){return {productNumber:code,name:'Synthetic capacitor',mpn:'ABC-123',manufacturer:'Fixture Maker',package:'0603',description:null,productUrl:'https://www.lcsc.com/product-detail/'+code+'.html',imageUrl:null,datasheetUrl:'https://datasheet.lcsc.com/fixture.pdf'}},
      async test(){return {provider:'lcsc',verified:'lcsc-api',writeEnabled:false}}
    };
  }});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(f.directory,{recursive:true,force:true})});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,f.config.host,resolve)});
  const port=server.address().port,origin='https://127.0.0.1:'+port,password='synthetic-admin-password';
  const unauth=await call(port,'/api/v1/suppliers/lcsc/search',{method:'POST',body:{keyword:'ABC-123'},ca:f.ca});
  assert.equal(unauth.status,401);assert.equal(providerCalls.length,0);
  const setup=await call(port,'/api/v1/setup',{method:'POST',body:{setupToken:(await readFile(server.gatewaySetupTokenPath,'utf8')).trim(),password},headers:{Origin:origin},ca:f.ca});
  const headers={Cookie:setup.headers['set-cookie'][0].split(';')[0],Origin:origin,'X-CSRF-Token':setup.body.csrfToken};
  const noCsrf=await call(port,'/api/v1/admin/connections/lcsc',{method:'PUT',body:{apiKey:'key',apiSecret:'secret'},headers:{Origin:origin,Cookie:headers.Cookie},ca:f.ca});
  assert.equal(noCsrf.status,403);
  const bad=await call(port,'/api/v1/admin/connections/lcsc',{method:'PUT',body:{apiKey:'key'},headers,ca:f.ca});
  assert.equal(bad.status,400);
  const saved=await call(port,'/api/v1/admin/connections/lcsc',{method:'PUT',body:{apiKey:'synthetic-lcsc-key',apiSecret:'synthetic-lcsc-secret'},headers,ca:f.ca});
  assert.equal(saved.status,200);assert.equal(saved.body.connection.configured,true);
  const status=await call(port,'/api/v1/admin/connections',{headers:{Cookie:headers.Cookie},ca:f.ca});
  assert.equal(status.body.lcsc.apiKeyConfigured,true);assert.equal(status.body.lcsc.apiSecretConfigured,true);
  assert.equal(JSON.stringify(status.body).includes('synthetic-lcsc-key'),false);
  assert.equal(JSON.stringify(status.body).includes('synthetic-lcsc-secret'),false);
  const search=await call(port,'/api/v1/suppliers/lcsc/search',{method:'POST',body:{keyword:'ABC-123'},headers,ca:f.ca});
  assert.equal(search.status,200);assert.equal(search.body.source,'LCSC');assert.equal(search.body.products[0].productNumber,'C123456');
  assert.equal(providerCalls.at(-1).apiSecret,'synthetic-lcsc-secret');
  const detail=await call(port,'/api/v1/suppliers/lcsc/products/C123456',{headers:{Cookie:headers.Cookie},ca:f.ca});
  assert.equal(detail.status,200);assert.equal(detail.body.product.package,'0603');
  const tested=await call(port,'/api/v1/admin/connections/lcsc/test',{method:'POST',body:{},headers,ca:f.ca});
  assert.equal(tested.status,200);assert.deepEqual(tested.body,{provider:'lcsc',verified:'lcsc-api',writeEnabled:false});
  assert.equal((await call(port,'/api/v1/suppliers/lcsc/search',{method:'POST',body:{keyword:'ABC-123'},headers:{Cookie:headers.Cookie,Origin:origin},ca:f.ca})).status,403);
  assert.equal((await call(port,'/api/v1/suppliers/lcsc/products/not-a-code',{headers:{Cookie:headers.Cookie},ca:f.ca})).status,404);
  assert.ok(providerCalls.length>=3);
  const removed=await call(port,'/api/v1/admin/connections/lcsc',{method:'DELETE',headers,ca:f.ca});
  assert.equal(removed.status,200);assert.equal(removed.body.connection.configured,false);
  assert.equal((await call(port,'/api/v1/suppliers/lcsc/search',{method:'POST',body:{keyword:'ABC-123'},headers,ca:f.ca})).status,503);
  assert.equal(providerCalls.length,3);
});

test('LCSC keyless public catalog fallback requires session/CSRF and works without saved credentials',async t=>{
  const f=await fixture(t),calls=[];
  const server=await createGateway(f.config,{publicLcscProviderFactory:()=>({
    async search(keyword){calls.push(['search',keyword]);return [{productNumber:'C38808',name:'Thick Film Resistor',mpn:'25121WJ0221T4E',manufacturer:'UNI-ROYAL',package:'2512',description:null,productUrl:'https://www.lcsc.com/search?q=C38808&type=1',imageUrl:null,datasheetUrl:'https://datasheet.lcsc.com/fixture.pdf'}]},
    async product(code){calls.push(['product',code]);return {productNumber:code,name:'Thick Film Resistor',mpn:'25121WJ0221T4E',manufacturer:'UNI-ROYAL',package:'2512',description:null,productUrl:'https://www.lcsc.com/search?q='+code+'&type=1',imageUrl:null,datasheetUrl:'https://datasheet.lcsc.com/fixture.pdf'}},
    async test(){calls.push(['test']);return {provider:'lcsc',verified:'lcsc-public',writeEnabled:false}}
  })});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(f.directory,{recursive:true,force:true})});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,f.config.host,resolve)});
  const port=server.address().port,origin='https://127.0.0.1:'+port;
  assert.equal((await call(port,'/api/v1/suppliers/lcsc/search',{method:'POST',body:{keyword:'C38808'},ca:f.ca})).status,401);
  const setup=await call(port,'/api/v1/setup',{method:'POST',body:{setupToken:(await readFile(server.gatewaySetupTokenPath,'utf8')).trim(),password:'synthetic-admin-password'},headers:{Origin:origin},ca:f.ca});
  const headers={Cookie:setup.headers['set-cookie'][0].split(';')[0],Origin:origin,'X-CSRF-Token':setup.body.csrfToken};
  const tested=await call(port,'/api/v1/admin/connections/lcsc/test',{method:'POST',body:{},headers,ca:f.ca});
  assert.equal(tested.status,200);assert.deepEqual(tested.body,{provider:'lcsc',verified:'lcsc-public',writeEnabled:false});
  const searched=await call(port,'/api/v1/suppliers/lcsc/search',{method:'POST',body:{keyword:'25121WJ0221T4E'},headers,ca:f.ca});
  assert.equal(searched.status,200);assert.equal(searched.body.products[0].productNumber,'C38808');
  const detail=await call(port,'/api/v1/suppliers/lcsc/products/C38808',{headers:{Cookie:headers.Cookie},ca:f.ca});
  assert.equal(detail.status,200);assert.equal(detail.body.product.package,'2512');
  assert.equal(calls.length,3);
});

test('native prepare and execute reuse readCache schema while keeping post-write location readback live',async t=>{
  const f=await fixture(t),seen=[];
  const locations=[{pk:1,name:'Cabinet',parent:null,structural:true,external:false},{pk:2,name:'1-1',parent:1,structural:false,external:false}];
  const schema={openapi:'3.0.3',paths:{'/api/part/category/':{get:{},post:{}},'/api/part/parameter/template/':{get:{},post:{}},'/api/part/category/parameters/':{get:{},post:{}},'/api/stock/location/':{get:{},post:{}},'/api/stock/location/{id}/':{get:{},patch:{}},'/api/stock/location/{id}/metadata/':{get:{},patch:{}},'/api/stock/':{get:{}},'/api/stock/transfer/':{post:{}}}};
  const upstream=createSyntheticUpstream(async(req,res)=>{
    const u=new URL(req.url,'http://127.0.0.1'),method=req.method,path=u.pathname;
    seen.push(method+' '+path+u.search);
    if(method==='GET'){
      if(path==='/api/')return res.writeHead(200,{'Content-Type':'application/json'}),res.end(JSON.stringify({server:'InvenTree',version:'0.16.7',apiVersion:232}));
      if(path==='/api/user/me/')return res.writeHead(200,{'Content-Type':'application/json'}),res.end(JSON.stringify({pk:1}));
      if(path==='/api/schema/')return res.writeHead(200,{'Content-Type':'application/json'}),res.end(JSON.stringify(schema));
      if(path==='/api/stock/location/')return res.writeHead(200,{'Content-Type':'application/json'}),res.end(JSON.stringify(locations));
      if(/^\/api\/stock\/location\/\d+\/$/.test(path))return res.writeHead(200,{'Content-Type':'application/json'}),res.end(JSON.stringify(locations.find(x=>x.pk===Number(path.split('/').at(-2)))));
      if(path==='/api/stock/')return res.writeHead(200,{'Content-Type':'application/json'}),res.end(JSON.stringify([]));
    }else if(method==='POST'&&path==='/api/stock/location/'){
      const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks).toString());
      const created={pk:3,...body,external:false};locations.push(created);
      return res.writeHead(201,{'Content-Type':'application/json'}),res.end(JSON.stringify(created));
    }
    res.writeHead(404);res.end();
  });
  const server=await createGateway(f.config);
  t.after(async()=>{for(const s of [server,upstream]){s.closeAllConnections();await new Promise(resolve=>s.close(resolve))}await rm(f.directory,{recursive:true,force:true})});
  await Promise.all([server,upstream].map(s=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)})));
  const port=server.address().port,origin='https://127.0.0.1:'+port;
  const setup=await call(port,'/api/v1/setup',{method:'POST',body:{setupToken:(await readFile(server.gatewaySetupTokenPath,'utf8')).trim(),password:'a-long-local-admin-password'},headers:{Origin:origin},ca:f.ca});
  const headers={Cookie:setup.headers['set-cookie'][0].split(';')[0],Origin:origin,'X-CSRF-Token':setup.body.csrfToken};
  assert.equal((await call(port,'/api/v1/admin/connections/inventree',{method:'PUT',headers,ca:f.ca,body:{baseUrl:'http://127.0.0.1:'+upstream.address().port,token:'synthetic-inventory-token',allowInsecureHttpOnPrivateNetwork:true}})).status,200);
  const input={id:'loc-cache-1',kind:'operation',payload:{id:'loc-cache-1',kind:'create-location',payload:{expectedAbsent:true,physicalConfirmed:true,parentId:'1',parentName:'Cabinet',name:'1-2',description:'Drawer',structural:false}}};
  const prepared=await call(port,'/api/v1/native/prepare',{method:'POST',headers,ca:f.ca,body:{mode:'disposable',disposableConfirmed:true,input}});
  assert.equal(prepared.status,201);
  const approval={preparationSha256:prepared.body.preparationSha256,disposableConfirmed:true,visibilityConfirmed:true,exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,sourceAndMappingConfirmed:true,writeAuthorized:true};
  const executed=await call(port,'/api/v1/native/loc-cache-1/execute',{method:'POST',headers,ca:f.ca,body:{disposableConfirmed:true,approval}});
  assert.equal(executed.status,200);
  assert.equal(executed.body.result.status,'verified');
  assert.equal(seen.filter(s=>s.startsWith('GET /api/schema/')).length,1);
  assert.ok(seen.indexOf('GET /api/stock/location/')<seen.indexOf('POST /api/stock/location/'));
  assert.ok(seen.lastIndexOf('GET /api/stock/location/')>seen.indexOf('POST /api/stock/location/'));
});
