import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createUpstreamClient,createNativeOperationClient,normalizeUpstreamBase,verifyPeerAddress} from '../src/upstream-client.mjs';

const inventory=(baseUrl,allow=false)=>({baseUrl,token:'synthetic-token',allowInsecureHttpOnPrivateNetwork:allow});
const rejected=code=>error=>error.code===code&&!error.message.includes('synthetic-token');
async function server(t,handler){
  const s=createServer(handler);
  await new Promise((ok,fail)=>{s.once('error',fail);s.listen(0,'127.0.0.1',ok)});
  t.after(()=>new Promise(ok=>{s.close(ok);s.closeAllConnections()}));
  return s.address().port;
}

test('HTTP is explicit and limited to private/loopback literals',()=>{
  assert.throws(()=>normalizeUpstreamBase('http://127.0.0.1/'),rejected('UPSTREAM_POLICY'));
  for(const ip of ['10.0.0.1','172.16.0.1','192.168.1.1','127.0.0.1','[fd00::1]','[::1]'])
    assert.match(normalizeUpstreamBase('http://'+ip,true),/^http:/);
  for(const ip of ['8.8.8.8','169.254.169.254','0.0.0.0','[fd00:ec2::254]','[::]','[fe80::1]','[::ffff:127.0.0.1]'])
    assert.throws(()=>normalizeUpstreamBase('http://'+ip,true),rejected('UPSTREAM_POLICY'));
  for(const ip of ['169.254.169.254','168.63.129.16','0.0.0.0','[fd00:ec2::254]','[fe80::1]'])
    assert.throws(()=>normalizeUpstreamBase('https://'+ip),rejected('UPSTREAM_POLICY'));
  assert.throws(()=>normalizeUpstreamBase('https://user:secret@example.test/'),rejected('UPSTREAM_POLICY'));
  assert.equal(normalizeUpstreamBase('https://example.test/v1'),'https://example.test/v1/');
});

test('pin validated DNS destination, preserve configured Host, re-resolve each request and reject rebinding',async t=>{
  let hits=0,lookups=0;
  const port=await server(t,(req,res)=>{
    hits++;assert.equal(req.headers.host,'inventory.test:'+port);assert.equal(req.headers.authorization,'Token synthetic-token');
    assert.equal(req.url,'/prefix/api/part/?limit=10');
    res.writeHead(200,{'Content-Type':'application/json'});res.end('{"results":[]}');
  });
  const client=createUpstreamClient('inventree',inventory('http://inventory.test:'+port+'/prefix',true),{
    resolve:async(host,options)=>{
      assert.equal(host,'inventory.test');assert.equal(options.all,true);
      return [{address:++lookups===1?'127.0.0.1':'8.8.8.8',family:4}];
    }
  });
  assert.deepEqual(await (await client.request('api/part/',{query:{limit:'10'}})).json(),{results:[]});
  await assert.rejects(client.request('api/part/',{query:{limit:'10'}}),rejected('UPSTREAM_POLICY'));
  assert.equal(lookups,2);assert.equal(hits,1);
});

test('mixed DNS answers, metadata and unsupported operations fail before a socket is used',async()=>{
  for(const address of ['8.8.8.8','169.254.169.254','0.0.0.0']){
    const client=createUpstreamClient('inventree',inventory('http://inventory.test',true),{
      resolve:async()=>[{address:'127.0.0.1',family:4},{address,family:4}]
    });
    await assert.rejects(client.request('api/part/'),rejected('UPSTREAM_POLICY'));
  }
  const client=createUpstreamClient('inventree',inventory('https://inventory.test'),{resolve:()=>{throw Error('must not resolve')}});
  for(const path of ['https://other.test/api/part/','//other.test/api/part/','api/../part/','api/part/%2e%2e/','api/part/?foo=1'])
    await assert.rejects(client.request(path),rejected('UPSTREAM_POLICY'));
  await assert.rejects(client.request('api/part/',{method:'POST',body:'{}'}),rejected('UPSTREAM_POLICY'));
});

test('redirects are refused without forwarding credentials, upstream status is preserved',async t=>{
  let hits=0;
  const port=await server(t,(req,res)=>{
    hits++;if(req.url==='/api/part/')res.writeHead(302,{Location:'/api/part/2/'});
    else res.writeHead(403,{'Content-Type':'application/json'});
    res.end('{}');
  });
  const client=createUpstreamClient('inventree',inventory('http://127.0.0.1:'+port,true));
  await assert.rejects(client.request('api/part/'),rejected('UPSTREAM_REDIRECT'));
  assert.equal(hits,1);
  assert.equal((await client.request('api/part/1/')).status,403);
  assert.equal(hits,2);
});

test('AI is restricted to fixed completion endpoint with provider-owned credentials',async t=>{
  const port=await server(t,(req,res)=>{
    assert.equal(req.url,'/v1/chat/completions');assert.equal(req.method,'POST');
    assert.equal(req.headers.authorization,'Bearer synthetic-key');
    const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{
      assert.equal(Buffer.concat(chunks).toString(),'{"model":"fixture"}');res.end('{}');
    });
  });
  const client=createUpstreamClient('ai',{baseUrl:'http://127.0.0.1:'+port+'/v1',apiKey:'synthetic-key',allowInsecureHttpOnPrivateNetwork:true});
  assert.equal((await client.request('chat/completions',{method:'POST',body:'{"model":"fixture"}'})).status,200);
  await assert.rejects(client.request('api/part/',{method:'POST',body:'{}'}),rejected('UPSTREAM_POLICY'));
});

test('cancellation and timeout include DNS resolution',async()=>{
  const controller=new AbortController();
  const client=createUpstreamClient('inventree',inventory('https://inventory.test'),{resolve:()=>new Promise(()=>{})});
  const pending=client.request('api/part/',{signal:controller.signal});
  controller.abort();
  await assert.rejects(pending,rejected('UPSTREAM_CANCELLED'));
  // Keep the test event loop alive while AbortSignal.timeout (unref'ed by Node) expires.
  const keepAlive=setTimeout(()=>{},1000);
  try{
    const timed=createUpstreamClient('inventree',inventory('https://inventory.test'),{timeoutMs:20,resolve:()=>new Promise(()=>{})});
    await assert.rejects(timed.request('api/part/'),rejected('UPSTREAM_TIMEOUT'));
  }finally{clearTimeout(keepAlive)}
});


test('cancellation and timeout interrupt a stalled upstream response without exposing credentials',async t=>{
  const port=await server(t,(_req,res)=>{res.writeHead(200,{'Content-Type':'application/json'});res.write('{')});
  const timed=createUpstreamClient('inventree',inventory('http://127.0.0.1:'+port,true),{timeoutMs:100});
  await assert.rejects(timed.request('api/part/'),rejected('UPSTREAM_TIMEOUT'));
  const client=createUpstreamClient('inventree',inventory('http://127.0.0.1:'+port,true));
  const controller=new AbortController(),pending=client.request('api/part/',{signal:controller.signal});
  setTimeout(()=>controller.abort(),20);
  await assert.rejects(pending,rejected('UPSTREAM_CANCELLED'));
});

test('socket peer address verification rejects mismatched or unapproved peers',()=>{
  assert.equal(verifyPeerAddress('127.0.0.1',{address:'127.0.0.1',family:4},true),true);
  assert.equal(verifyPeerAddress('fd00::1',{address:'FD00::1',family:6},true),true);
  assert.equal(verifyPeerAddress('192.168.1.20',{address:'127.0.0.1',family:4},true),false);
  assert.equal(verifyPeerAddress('8.8.8.8',{address:'8.8.8.8',family:4},true),false);
  assert.equal(verifyPeerAddress('169.254.169.254',{address:'169.254.169.254',family:4},false),false);
  assert.equal(verifyPeerAddress(undefined,{address:'127.0.0.1',family:4},true),false);
});

test('cross-origin redirect never contacts the redirect target or forwards credentials',async t=>{
  let targetHits=0;
  const targetPort=await server(t,(_req,res)=>{targetHits++;res.writeHead(200);res.end('{}')});
  const sourcePort=await server(t,(_req,res)=>{res.writeHead(302,{Location:'http://127.0.0.1:'+targetPort+'/steal'});res.end()});
  const client=createUpstreamClient('inventree',inventory('http://127.0.0.1:'+sourcePort,true));
  await assert.rejects(client.request('api/part/'),rejected('UPSTREAM_REDIRECT'));
  assert.equal(targetHits,0);
});

test('declared and chunked responses exceeding maxResponseBytes fail with UPSTREAM_RESPONSE_LIMIT',async t=>{
  const declaredPort=await server(t,(_req,res)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end('x'.repeat(2048))});
  const chunkedPort=await server(t,(_req,res)=>{
    res.writeHead(200,{'Content-Type':'application/json'});
    res.write('a'.repeat(1024));
    res.end('b'.repeat(1024));
  });
  await assert.rejects(createUpstreamClient('inventree',inventory('http://127.0.0.1:'+declaredPort,true),{maxResponseBytes:1500}).request('api/part/'),rejected('UPSTREAM_RESPONSE_LIMIT'));
  await assert.rejects(createUpstreamClient('inventree',inventory('http://127.0.0.1:'+chunkedPort,true),{maxResponseBytes:1500}).request('api/part/'),rejected('UPSTREAM_RESPONSE_LIMIT'));
});

test('invalid query parameters, response bounds and header-injecting credentials are rejected',async()=>{
  assert.throws(()=>createUpstreamClient('inventree',{baseUrl:'https://inventory.test/',token:'bad\r\nX-Injected: 1'}),rejected('UPSTREAM_POLICY'));
  assert.throws(()=>createUpstreamClient('inventree',inventory('https://inventory.test/'),{maxResponseBytes:0}),rejected('UPSTREAM_POLICY'));
  assert.throws(()=>createUpstreamClient('inventree',inventory('https://inventory.test/'),{maxResponseBytes:17*1024*1024}),rejected('UPSTREAM_POLICY'));
  const client=createUpstreamClient('inventree',inventory('https://inventory.test/'),{resolve:()=>{throw Error('must not resolve')}});
  await assert.rejects(client.request('api/part/',{query:{'bad-key':'1'}}),rejected('UPSTREAM_POLICY'));
  await assert.rejects(client.request('api/part/',{query:{limit:10}}),rejected('UPSTREAM_POLICY'));
});


test('native operation capability is explicit, exact and separate from ordinary reads',async t=>{
  const calls=[];
  const port=await server(t,(req,res)=>{
    assert.equal(req.headers.authorization,'Token synthetic-token');
    const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{
      calls.push({method:req.method,path:req.url,body:Buffer.concat(chunks).toString()});
      res.writeHead(200,{'Content-Type':'application/json'});res.end('{}');
    });
  });
  const connection=inventory('http://127.0.0.1:'+port,true);
  const ordinary=createUpstreamClient('inventree',connection,{native:true});
  await assert.rejects(ordinary.request('api/stock/',{method:'POST',body:'{}'}),rejected('UPSTREAM_POLICY'));
  assert.throws(()=>createNativeOperationClient(connection),rejected('UPSTREAM_POLICY'));
  assert.throws(()=>createNativeOperationClient(inventory('http://192.168.1.1:8000',true),{disposableConfirmed:true}),rejected('UPSTREAM_POLICY'));
  assert.throws(()=>createNativeOperationClient(inventory('https://inventory.example/',false),{productionTarget:{base:'https://inventory.example/'}}),rejected('UPSTREAM_POLICY'));
  const native=createNativeOperationClient(connection,{disposableConfirmed:true});
  for(const [path,method] of [['api/stock/','POST'],['api/part/','POST'],['api/part/category/','POST'],['api/part/category/parameters/','POST'],['api/parameter/template/','POST'],['api/part/parameter/template/','POST'],['api/stock/location/','POST'],['api/attachment/','POST'],['api/stock/transfer/','POST'],['api/parameter/1/','PATCH'],['api/part/parameter/1/','PATCH'],['api/stock/location/1/','PATCH'],['api/stock/location/1/metadata/','PATCH'],['api/metadata/stocklocation/1/','PATCH']]){
    assert.equal((await native.request(path,{method,body:'{}'})).status,200);
  }
  assert.equal((await native.request('api/part/category/1/')).status,200);
  assert.equal((await native.request('api/part/parameter/template/1/')).status,200);
  const before=calls.length;
  for(const [path,method,body,query] of [['api/stock/1/','DELETE','{}'],['api/user/me/','POST','{}'],['api/stock/','POST','[]'],['api/stock/','POST','{}',{target:'other'}],['https://other.example/','POST','{}'],['api/stock/','POST','not json'],['api/stock/','GET','{}']]){
    await assert.rejects(native.request(path,{method,body,query}),rejected('UPSTREAM_POLICY'));
  }
  assert.equal(calls.length,before);
});

test('production native client allows explicitly authorized private HTTP and blocks public HTTP',async()=>{
  const seed=JSON.parse(await import('node:fs/promises').then(fs=>fs.readFile(new URL('../../catalog/electronic-parts.json',import.meta.url),'utf8')));
  const {authorizeProductionNativeTarget,nativeCatalogHash}=await import('../../dist/native-production-authorization.js');
  const {contractWrites232}=await import('../../dist/inventree-contract-evidence.js');
  const catalog={...seed,status:'approved_for_production',catalogVersion:'1.0.0'};
  const targetBase='http://yun.inventree.com/';
  const evidence={
    version:1,targetBase,allowPrivateHttp:true,softwareVersion:'0.16.7',apiVersion:232,actorId:'2',
    schemaSha256:'a'.repeat(64),catalogVersion:catalog.catalogVersion,catalogSha256:await nativeCatalogHash(catalog),
    approvalId:'synthetic-priv-http',productionWriteAuthorized:true,exclusiveWindowConfirmed:true,
    evidence:Object.fromEntries(['environment','backupRestore','catalogFreeze','isolatedAcceptance','permissionsVisibility','referencesAndAudit'].map(k=>[k,'b'.repeat(64)])),
    operationPermissions:Object.fromEntries(contractWrites232.map(w=>[w.key,true]))
  };
  const prodTarget=await authorizeProductionNativeTarget(targetBase,catalog,evidence,true);
  assert.throws(()=>createNativeOperationClient(inventory(targetBase,false),{productionTarget:prodTarget}),rejected('UPSTREAM_POLICY'));
  assert.throws(()=>createNativeOperationClient(inventory(targetBase,true),{productionTarget:{...prodTarget,allowPrivateHttp:false}}),rejected('UPSTREAM_POLICY'));
  const privateClient=createNativeOperationClient(inventory(targetBase,true),{productionTarget:prodTarget},{resolve:async()=>[{address:'192.168.1.50',family:4}]});
  assert.ok(privateClient);
  const publicClient=createNativeOperationClient(inventory(targetBase,true),{productionTarget:prodTarget},{resolve:async()=>[{address:'93.184.216.34',family:4}]});
  await assert.rejects(publicClient.request('api/part/'),rejected('UPSTREAM_POLICY'));
});
