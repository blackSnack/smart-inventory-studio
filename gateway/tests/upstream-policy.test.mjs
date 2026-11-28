import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer as createHttpServer} from 'node:http';
import {createServer as createHttpsServer} from 'node:https';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isPrivateOrLoopbackAddress} from '../src/network-address.mjs';
import {normalizeUpstreamBase,validateResolvedAddresses} from '../src/upstream-policy.mjs';
import {createUpstreamClient,UpstreamError} from '../src/upstream-client.mjs';
import {upstreamClientFor} from '../src/upstream-connections.mjs';
import {GatewayStore} from '../src/gateway-store.mjs';

const SECRET='synthetic-upstream-credential-never-logged';

async function listen(t,handler,{secure}={}) {
  const server=secure?createHttpsServer(secure,handler):createHttpServer(handler);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  t.after(()=>new Promise(resolve=>{server.closeAllConnections?.();server.close(resolve)}));
  return {server,port:server.address().port,requests:[]};
}

function recorder(t,respond=(req,res)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end('{"ok":true}')},options) {
  const requests=[];
  return listen(t,(req,res)=>{requests.push({url:req.url,method:req.method,headers:req.headers});respond(req,res)},options)
    .then(value=>({...value,requests}));
}

const assertCode=async(promise,code)=>{
  await assert.rejects(promise,error=>{
    assert.ok(error instanceof UpstreamError);
    assert.equal(error.code,code);
    assert.equal(error.message.includes(SECRET),false);
    assert.equal(/https?:\/\//.test(error.message),false);
    return true;
  });
};

test('address classification: RFC1918, ULA and loopback accepted; public, link-local, metadata, CGNAT, unspecified rejected',()=>{
  for(const address of ['10.0.0.1','172.16.0.1','172.31.255.254','192.168.1.20','127.0.0.1','::1','fd12:3456::1','fc00::1','::ffff:192.168.1.5'])
    assert.equal(isPrivateOrLoopbackAddress(address),true,address);
  for(const address of ['8.8.8.8','172.32.0.1','169.254.169.254','100.64.0.1','0.0.0.0','::','fe80::1','2001:4860:4860::8888','::ffff:8.8.8.8','224.0.0.1','255.255.255.255','192.0.0.1','nas.local',''])
    assert.equal(isPrivateOrLoopbackAddress(address),false,address);
});

test('configuration policy: HTTPS default, HTTP only with explicit opt-in to private destinations',()=>{
  assert.deepEqual(normalizeUpstreamBase('https://inventory.example/api'),{baseUrl:'https://inventory.example/api/',transport:'https',allowInsecureHttpOnPrivateNetwork:false});
  assert.equal(normalizeUpstreamBase('https://inventory.example',{allowInsecureHttpOnPrivateNetwork:true}).allowInsecureHttpOnPrivateNetwork,false);
  assert.throws(()=>normalizeUpstreamBase('http://192.168.1.10:8000/'),/must use HTTPS/);
  assert.deepEqual(normalizeUpstreamBase('http://192.168.1.10:8000',{allowInsecureHttpOnPrivateNetwork:true}),
    {baseUrl:'http://192.168.1.10:8000/',transport:'http-private-lan',allowInsecureHttpOnPrivateNetwork:true});
  assert.equal(normalizeUpstreamBase('http://[fd00::5]:8080/v1',{allowInsecureHttpOnPrivateNetwork:true}).transport,'http-private-lan');
  assert.equal(normalizeUpstreamBase('http://nas.local:8000',{allowInsecureHttpOnPrivateNetwork:true}).transport,'http-private-lan');
  for(const url of ['http://8.8.8.8/','http://169.254.169.254/latest','http://0.0.0.0:8000','http://[::]/','http://[fe80::1]/','http://100.64.0.1/','http://[::ffff:8.8.8.8]/'])
    assert.throws(()=>normalizeUpstreamBase(url,{allowInsecureHttpOnPrivateNetwork:true}),/must use HTTPS/,url);
  for(const url of ['http://user:pw@10.0.0.2/','http://10.0.0.2/?a=1','http://10.0.0.2/#x','ftp://10.0.0.2/','file:///etc/passwd'])
    assert.throws(()=>normalizeUpstreamBase(url,{allowInsecureHttpOnPrivateNetwork:true}),/must use HTTPS|invalid upstream/,url);
  assert.throws(()=>normalizeUpstreamBase('http://10.0.0.2/',{allowInsecureHttpOnPrivateNetwork:'yes'}),/invalid upstream configuration/);
});

test('mixed DNS answers are rejected as a whole',()=>{
  assert.equal(validateResolvedAddresses([{address:'10.0.0.5',family:4},{address:'192.168.0.9',family:4}]),true);
  assert.equal(validateResolvedAddresses([{address:'10.0.0.5',family:4},{address:'8.8.8.8',family:4}]),false);
  assert.equal(validateResolvedAddresses([{address:'fd00::1',family:6},{address:'2606:4700::1',family:6}]),false);
  assert.equal(validateResolvedAddresses([{address:'10.0.0.5',family:6}]),false);
  assert.equal(validateResolvedAddresses([]),false);
});

test('HTTP without stored opt-in never connects',async t=>{
  const upstream=await recorder(t);
  assert.throws(()=>createUpstreamClient({baseUrl:'http://127.0.0.1:'+upstream.port}),/must use HTTPS/);
  assert.equal(upstream.requests.length,0);
});

test('opted-in private HTTP request sends credentials only to the configured origin and fixed paths',async t=>{
  const upstream=await recorder(t);
  const client=createUpstreamClient({baseUrl:'http://127.0.0.1:'+upstream.port+'/api',allowInsecureHttpOnPrivateNetwork:true,authorization:'Token '+SECRET});
  assert.equal(client.transport,'http-private-lan');
  const response=await client.request('part/',{query:{limit:5,search:'TLV9001'}});
  assert.equal(response.status,200);
  assert.deepEqual(response.json(),{ok:true});
  assert.equal(upstream.requests[0].url,'/api/part/?limit=5&search=TLV9001');
  assert.equal(upstream.requests[0].headers.authorization,'Token '+SECRET);
  for(const path of ['/part/','../admin/','part/../../x','http://8.8.8.8/','//evil.example/x','part%2F..','part?x=1','part/#x','',' part'])
    await assertCode(client.request(path),'UPSTREAM_INVALID_REQUEST');
  await assertCode(client.request('part/',{headers:{Authorization:'Bearer other'}}),'UPSTREAM_INVALID_REQUEST');
  await assertCode(client.request('part/',{headers:{Host:'evil.example'}}),'UPSTREAM_INVALID_REQUEST');
  await assertCode(client.request('part/',{method:'TRACE'}),'UPSTREAM_INVALID_REQUEST');
  assert.equal(upstream.requests.length,1);
});

test('DNS names: every answer validated, connection pinned, each request re-resolved (rebinding blocked)',async t=>{
  const upstream=await recorder(t);
  let answers=[{address:'127.0.0.1',family:4}],lookups=0;
  const lookup=async host=>{lookups++;assert.equal(host,'inventree.lan');return answers};
  const client=createUpstreamClient({baseUrl:'http://inventree.lan:'+upstream.port+'/',allowInsecureHttpOnPrivateNetwork:true,authorization:'Token '+SECRET,lookup});
  assert.equal((await client.request('api/')).status,200);
  assert.equal(lookups,1);
  assert.equal(upstream.requests[0].headers.host,'inventree.lan:'+upstream.port);
  answers=[{address:'93.184.216.34',family:4}];
  await assertCode(client.request('api/'),'UPSTREAM_ADDRESS_REJECTED');
  answers=[{address:'127.0.0.1',family:4},{address:'93.184.216.34',family:4}];
  await assertCode(client.request('api/'),'UPSTREAM_ADDRESS_REJECTED');
  answers=[{address:'169.254.169.254',family:4}];
  await assertCode(client.request('api/'),'UPSTREAM_ADDRESS_REJECTED');
  assert.equal(lookups,4);
  assert.equal(upstream.requests.length,1);
  const broken=createUpstreamClient({baseUrl:'http://missing.lan/',allowInsecureHttpOnPrivateNetwork:true,lookup:async()=>{throw Object.assign(Error('ENOTFOUND missing.lan'),{code:'ENOTFOUND'})}});
  await assertCode(broken.request('api/'),'UPSTREAM_DNS_FAILED');
});

test('redirects are never followed and credentials never cross origin',async t=>{
  const target=await recorder(t);
  const source=await recorder(t,(req,res)=>{res.writeHead(302,{Location:'http://127.0.0.1:'+target.port+'/steal'});res.end()});
  const client=createUpstreamClient({baseUrl:'http://127.0.0.1:'+source.port+'/',allowInsecureHttpOnPrivateNetwork:true,authorization:'Bearer '+SECRET});
  await assertCode(client.request('v1/models'),'UPSTREAM_REDIRECT_REJECTED');
  assert.equal(source.requests.length,1);
  assert.equal(target.requests.length,0);
});

test('response size, timeout and cancellation produce sanitized errors',async t=>{
  const big=await recorder(t,(req,res)=>{res.writeHead(200);res.end(Buffer.alloc(2048))});
  const chunked=await recorder(t,(req,res)=>{res.writeHead(200);res.write(Buffer.alloc(1024));res.end(Buffer.alloc(1024))});
  const slow=await recorder(t,()=>{});
  const options={allowInsecureHttpOnPrivateNetwork:true,authorization:'Token '+SECRET,maxResponseBytes:1500};
  await assertCode(createUpstreamClient({...options,baseUrl:'http://127.0.0.1:'+big.port}).request('x'),'UPSTREAM_RESPONSE_TOO_LARGE');
  await assertCode(createUpstreamClient({...options,baseUrl:'http://127.0.0.1:'+chunked.port}).request('x'),'UPSTREAM_RESPONSE_TOO_LARGE');
  await assertCode(createUpstreamClient({...options,baseUrl:'http://127.0.0.1:'+slow.port,timeoutMs:200}).request('x'),'UPSTREAM_TIMEOUT');
  const controller=new AbortController();
  const pending=createUpstreamClient({...options,baseUrl:'http://127.0.0.1:'+slow.port}).request('x',{signal:controller.signal});
  setTimeout(()=>controller.abort(),50);
  await assertCode(pending,'UPSTREAM_CANCELLED');
  const closed=await recorder(t);const port=closed.port;await new Promise(resolve=>closed.server.close(resolve));
  await assertCode(createUpstreamClient({...options,baseUrl:'http://127.0.0.1:'+port}).request('x'),'UPSTREAM_UNREACHABLE');
});

const openssl=process.env.GATEWAY_TEST_OPENSSL||process.env.GATEWAY_OPENSSL||(process.platform==='win32'?'openssl.exe':'openssl');
async function certificates(t) {
  const directory=await mkdtemp(join(tmpdir(),'gateway-upstream-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const run=args=>execFileSync(openssl,args,{cwd:directory,stdio:'pipe',windowsHide:true});
  await writeFile(join(directory,'root.cnf'),'[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ca\n[dn]\nCN=Upstream Test CA\n[ca]\nbasicConstraints=critical,CA:true,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n');
  await writeFile(join(directory,'leaf.cnf'),'[leaf]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n');
  run(['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-keyout','ca.key','-out','ca.crt','-config','root.cnf']);
  run(['req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=Upstream Test','-keyout','server.key','-out','server.csr']);
  run(['x509','-req','-in','server.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-days','1','-out','server.crt','-extfile','leaf.cnf','-extensions','leaf']);
  const read=name=>readFile(join(directory,name));
  return {ca:await read('ca.crt'),cert:await read('server.crt'),key:await read('server.key')};
}

test('HTTPS validation is never disabled, including when the HTTP opt-in is set',async t=>{
  const material=await certificates(t);
  const upstream=await recorder(t,undefined,{secure:{cert:material.cert,key:material.key}});
  const base='https://127.0.0.1:'+upstream.port+'/';
  await assertCode(createUpstreamClient({baseUrl:base,authorization:'Token '+SECRET}).request('api/'),'UPSTREAM_TLS_FAILED');
  await assertCode(createUpstreamClient({baseUrl:base,allowInsecureHttpOnPrivateNetwork:true,authorization:'Token '+SECRET}).request('api/'),'UPSTREAM_TLS_FAILED');
  const trusted=createUpstreamClient({baseUrl:base,authorization:'Token '+SECRET,ca:material.ca});
  assert.equal(trusted.transport,'https');
  assert.equal((await trusted.request('api/')).status,200);
  assert.equal(upstream.requests.length,1);
});

test('stored opt-in drives the client, status is redacted and migration defaults to HTTPS-only',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'gateway-upstream-store-'));
  const store=await GatewayStore.open(directory);
  t.after(async()=>{store.close();await rm(directory,{recursive:true,force:true})});
  const upstream=await recorder(t);
  assert.equal(upstreamClientFor(store,'inventree'),null);
  assert.throws(()=>store.setConnection('inventree','http://127.0.0.1:'+upstream.port,SECRET),/must use HTTPS/);
  assert.throws(()=>store.setConnection('ai','http://8.8.8.8/v1',SECRET,'vision',{allowInsecureHttpOnPrivateNetwork:true}),/must use HTTPS/);
  store.setConnection('inventree','http://127.0.0.1:'+upstream.port,SECRET,'',{allowInsecureHttpOnPrivateNetwork:true});
  const status=store.connectionStatus().inventree;
  assert.equal(status.transport,'http-private-lan');
  assert.equal(status.allowInsecureHttpOnPrivateNetwork,true);
  assert.equal(status.risk,'cleartext-credentials-on-private-network');
  assert.equal(JSON.stringify(store.connectionStatus()).includes(SECRET),false);
  const client=upstreamClientFor(store,'inventree');
  assert.equal((await client.request('api/user/me/')).status,200);
  assert.equal(upstream.requests[0].headers.authorization,'Token '+SECRET);
  store.setConnection('inventree','https://inventory.example/',SECRET);
  assert.equal(store.connectionStatus().inventree.transport,'https');
  assert.equal(store.connection('inventree').allowInsecureHttpOnPrivateNetwork,false);
});
