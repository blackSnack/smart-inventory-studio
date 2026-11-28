import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {request} from 'node:https';
import {createServer as createSyntheticUpstream} from 'node:http';
import {createGateway} from '../src/server.mjs';
import {loadConfig} from '../src/config.mjs';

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
