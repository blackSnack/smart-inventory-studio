import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createUpstreamClient,normalizeUpstreamBase} from '../src/upstream-client.mjs';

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
