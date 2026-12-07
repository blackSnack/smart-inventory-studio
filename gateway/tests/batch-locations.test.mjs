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
import {createNativeOperationClient} from '../src/upstream-client.mjs';

const openssl=process.env.GATEWAY_TEST_OPENSSL||process.env.GATEWAY_OPENSSL||(process.platform==='win32'?'openssl.exe':'openssl');
function run(directory,args){execFileSync(openssl,args,{cwd:directory,stdio:'pipe',windowsHide:true})}

async function fixture(){
  const directory=await mkdtemp(join(tmpdir(),'gateway-batch-loc-'));
  await writeFile(join(directory,'root.cnf'),'[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ca\n[dn]\nCN=Gateway Batch Test CA\n[ca]\nbasicConstraints=critical,CA:true,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n');
  await writeFile(join(directory,'leaf.cnf'),'[leaf]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n');
  run(directory,['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-keyout','ca.key','-out','ca.crt','-config','root.cnf']);
  run(directory,['req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=Gateway Batch Test','-keyout','server.key','-out','server.csr']);
  run(directory,['x509','-req','-in','server.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-days','1','-out','server.crt','-extfile','leaf.cnf','-extensions','leaf']);
  const configPath=join(directory,'config.json');
  await writeFile(configPath,JSON.stringify({host:'127.0.0.1',port:8443,dataDir:'./data',tls:{cert:'server.crt',key:'server.key'}}));
  return {directory,config:await loadConfig(configPath),ca:await readFile(join(directory,'ca.crt'))};
}

function call(port,path,{method='GET',body,headers={},ca}={}){
  return new Promise((resolve,reject)=>{
    const payload=body===undefined?undefined:Buffer.from(JSON.stringify(body));
    const req=request({host:'127.0.0.1',port,path,method,ca,timeout:5000,headers:{
      Connection:'close',...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:{}),...headers
    }},res=>{
      const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>{
        const raw=Buffer.concat(chunks).toString('utf8');
        resolve({status:res.statusCode,body:raw?JSON.parse(raw):null,headers:res.headers});
      });
    });
    req.on('error',reject);if(payload)req.write(payload);req.end();
  });
}

test('createNativeOperationClient allows DELETE only on exact location ID without query or body',async()=>{
  const calls=[];
  const upstream=createSyntheticUpstream((req,res)=>{
    calls.push({method:req.method,url:req.url});
    res.writeHead(204);res.end();
  });
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  try{
    const base=`http://127.0.0.1:${upstream.address().port}/`;
    const client=createNativeOperationClient({baseUrl:base,token:'test-token',allowInsecureHttpOnPrivateNetwork:true},{disposableConfirmed:true});
    const ok=await client.request('api/stock/location/12/',{method:'DELETE'});
    assert.equal(ok.status,204);
    assert.deepEqual(calls,[{method:'DELETE',url:'/api/stock/location/12/'}]);
    await assert.rejects(()=>client.request('api/part/1/',{method:'DELETE'}),{code:'UPSTREAM_POLICY'});
    await assert.rejects(()=>client.request('api/stock/location/12/',{method:'DELETE',query:{delete_stock_items:'1'}}),{code:'UPSTREAM_POLICY'});
    await assert.rejects(()=>client.request('api/stock/location/12/',{method:'DELETE',body:'{"force":true}'}),{code:'UPSTREAM_POLICY'});
  }finally{
    upstream.closeAllConnections?.();
    await new Promise(resolve=>upstream.close(resolve));
  }
});

test('batch-locations/create and batch-locations/delete enforce safety checks, bounded concurrency, and minimal RTTs',async t=>{
  let nextId=200;
  let locations=[
    {pk:52,name:'冷冻盒',parent:null,structural:false},
    {pk:155,name:'L1',parent:52,structural:false},
    {pk:101,name:'1-1',parent:155,structural:false},
    {pk:102,name:'struct-box',parent:null,structural:true},
    {pk:103,name:'parent-with-child',parent:52,structural:false},
    {pk:104,name:'child-slot',parent:103,structural:false},
  ];
  let stocks=[
    {pk:9001,part:1,location:101,quantity:5},
  ];
  const counts={schema:0,locGet:0,locPost:0,locDelete:0,stockGet:0,inFlightDeletes:0,maxInFlightDeletes:0};
  let transient500Id=null,postDelete500Id=null;
  const upstream=createSyntheticUpstream((req,res)=>{
    const u=new URL(req.url,'http://127.0.0.1');
    const chunks=[];
    req.on('data',c=>chunks.push(c));
    req.on('end',()=>{
      const raw=Buffer.concat(chunks).toString('utf8');
      if(u.pathname==='/api/'){
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify({server:'InvenTree',version:'0.16.7',apiVersion:232}));
        return;
      }
      if(u.pathname==='/api/user/me/'){
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify({pk:2,username:'tester'}));
        return;
      }
      if(u.pathname==='/api/schema/'){
        counts.schema++;
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify({
          openapi:'3.0.3',
          paths:{
            '/api/stock/location/':{get:{},post:{}},
            '/api/stock/location/{id}/':{get:{},patch:{},delete:{}},
            '/api/stock/':{get:{}},
          },
        }));
        return;
      }
      if(u.pathname==='/api/stock/location/'&&req.method==='GET'){
        counts.locGet++;
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify(locations));
        return;
      }
      if(u.pathname==='/api/stock/location/'&&req.method==='POST'){
        counts.locPost++;
        const payload=JSON.parse(raw);
        const created={pk:++nextId,name:payload.name,parent:payload.parent??null,structural:Boolean(payload.structural)};
        locations.push(created);
        res.writeHead(201,{'Content-Type':'application/json'});
        res.end(JSON.stringify(created));
        return;
      }
      const delMatch=u.pathname.match(/^\/api\/stock\/location\/(\d+)\/$/);
      if(delMatch&&req.method==='DELETE'){
        counts.locDelete++;
        counts.inFlightDeletes++;
        if(counts.inFlightDeletes>counts.maxInFlightDeletes)counts.maxInFlightDeletes=counts.inFlightDeletes;
        assert.equal(u.search,'');
        assert.equal(raw,'');
        const id=Number(delMatch[1]);
        setTimeout(()=>{
          counts.inFlightDeletes--;
          if(transient500Id===id){
            transient500Id=null;
            res.writeHead(500,{'Content-Type':'application/json'});
            res.end(JSON.stringify({detail:'Error details can be found in the admin panel'}));
            return;
          }
          if(postDelete500Id===id){
            locations=locations.filter(l=>l.pk!==id);
            res.writeHead(500,{'Content-Type':'application/json'});
            res.end(JSON.stringify({detail:'Error details can be found in the admin panel'}));
            return;
          }
          locations=locations.filter(l=>l.pk!==id);
          res.writeHead(204);res.end();
        },10);
        return;
      }
      if(u.pathname==='/api/stock/'&&req.method==='GET'){
        counts.stockGet++;
        const loc=Number(u.searchParams.get('location'));
        const cascade=u.searchParams.get('cascade')==='true';
        const matchIds=new Set([loc]);
        if(cascade){
          let added=true;
          while(added){
            added=false;
            for(const l of locations){
              if(l.parent!==null&&matchIds.has(l.parent)&&!matchIds.has(l.pk)){
                matchIds.add(l.pk);added=true;
              }
            }
          }
        }
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify(stocks.filter(s=>matchIds.has(s.location))));
        return;
      }
      res.writeHead(404);res.end();
    });
  });

  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  const f=await fixture();
  const server=await createGateway(f.config);
  t.after(async()=>{
    server.closeAllConnections?.();
    await new Promise(resolve=>server.close(resolve));
    upstream.closeAllConnections?.();
    await new Promise(resolve=>upstream.close(resolve));
    await rm(f.directory,{recursive:true,force:true});
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,f.config.host,resolve)});
  const port=server.address().port,origin='https://127.0.0.1:'+port;
  const setupToken=(await readFile(server.gatewaySetupTokenPath,'utf8')).trim();
  const setup=await call(port,'/api/v1/setup',{method:'POST',body:{setupToken,password:'batch-loc-test-pass'},headers:{Origin:origin},ca:f.ca});
  assert.equal(setup.status,201);
  const cookie=setup.headers['set-cookie'][0].split(';')[0];
  const headers={Origin:origin,Cookie:cookie,'X-CSRF-Token':setup.body.csrfToken};
  const upstreamUrl=`http://127.0.0.1:${upstream.address().port}/`;
  const saveConn=await call(port,'/api/v1/admin/connections/inventree',{method:'PUT',body:{baseUrl:upstreamUrl,token:'inv-tok',allowInsecureHttpOnPrivateNetwork:true},headers,ca:f.ca});
  assert.equal(saveConn.status,200);

  // 1. Batch create 10 slots -> only 2x GET locations (before + after), 1x GET schema, 1x GET parent stock
  const items=Array.from({length:10},(_,i)=>({parentId:'155',name:`2-${i+1}`,description:'Studio compartment',structural:false,allowNonStructuralParent:true}));
  const createRes=await call(port,'/api/v1/native/batch-locations/create',{method:'POST',body:{mode:'disposable',disposableConfirmed:true,physicalConfirmed:true,items},headers,ca:f.ca});
  assert.equal(createRes.status,200);
  assert.equal(createRes.body.status,'verified');
  assert.equal(createRes.body.requested,10);
  assert.equal(createRes.body.created.length,10);
  assert.equal(createRes.body.failed.length,0);
  assert.equal(createRes.body.treeConsistent,true);
  assert.equal(counts.schema,1);
  assert.equal(counts.locGet,2);
  assert.equal(counts.locPost,10);
  assert.equal(counts.stockGet,1);

  // 2. Duplicate/existing sibling rejected with 409 and 0 POSTs (and schema stays cached = still 1)
  const dupRes=await call(port,'/api/v1/native/batch-locations/create',{method:'POST',body:{mode:'disposable',disposableConfirmed:true,physicalConfirmed:true,items:[{parentId:'155',name:'2-1',structural:false,allowNonStructuralParent:true}]},headers,ca:f.ca});
  assert.equal(dupRes.status,409);
  assert.equal(dupRes.body.code,'LOCATION_ALREADY_EXISTS');
  assert.equal(counts.locPost,10);
  assert.equal(counts.schema,1);

  // 3. Batch delete 8 of the newly created empty slots -> 2x locGet, 1x stockGet (grouped by parent 155), 8x locDelete
  const createdIds=createRes.body.created.slice(0,8).map(c=>c.id);
  counts.locGet=0;counts.stockGet=0;counts.locDelete=0;
  const delRes=await call(port,'/api/v1/native/batch-locations/delete',{method:'POST',body:{mode:'disposable',disposableConfirmed:true,physicalConfirmed:true,locationIds:createdIds},headers,ca:f.ca});
  assert.equal(delRes.status,200);
  assert.equal(delRes.body.status,'verified');
  assert.equal(delRes.body.deleted.length,8);
  assert.equal(delRes.body.blocked.length,0);
  assert.equal(delRes.body.treeConsistent,true);
  assert.equal(counts.locGet,2);
  assert.equal(counts.stockGet,1);
  assert.equal(counts.locDelete,8);
  assert.equal(counts.maxInFlightDeletes,1);
  assert.equal(counts.schema,1);

  // 4. Deleting slot with active stock + slot with historical qty=0 + structural + parent with child -> all blocked, 0 DELETEs sent
  const histSlot=createRes.body.created[8].id;
  stocks.push({pk:9002,part:1,location:Number(histSlot),quantity:0});
  counts.locDelete=0;
  const blockedRes=await call(port,'/api/v1/native/batch-locations/delete',{method:'POST',body:{mode:'disposable',disposableConfirmed:true,physicalConfirmed:true,locationIds:['101',histSlot,'102','103']},headers,ca:f.ca});
  assert.equal(blockedRes.status,200);
  assert.equal(blockedRes.body.status,'blocked');
  assert.equal(counts.locDelete,0);
  const byId=Object.fromEntries(blockedRes.body.blocked.map(b=>[b.id,b]));
  assert.equal(byId['101'].code,'HAS_STOCK');
  assert.equal(byId[histSlot].code,'HAS_HISTORICAL_STOCK');
  assert.equal(byId['102'].code,'STRUCTURAL_LOCATION');
  assert.equal(byId['103'].code,'HAS_SUBLOCATIONS');

  // 5. Transient 500 retry + post-delete 500 (already deleted in DB) authoritative readback reconciliation
  const extraCreate=await call(port,'/api/v1/native/batch-locations/create',{method:'POST',body:{mode:'disposable',disposableConfirmed:true,physicalConfirmed:true,items:[
    {parentId:'155',name:'3-1',structural:false,allowNonStructuralParent:true},
    {parentId:'155',name:'3-2',structural:false,allowNonStructuralParent:true},
  ]},headers,ca:f.ca});
  assert.equal(extraCreate.status,200);
  assert.equal(extraCreate.body.created.length,2);
  const idA=extraCreate.body.created[0].id,idB=extraCreate.body.created[1].id;
  transient500Id=Number(idA);
  postDelete500Id=Number(idB);
  const faultDelRes=await call(port,'/api/v1/native/batch-locations/delete',{method:'POST',body:{mode:'disposable',disposableConfirmed:true,physicalConfirmed:true,locationIds:[idA,idB]},headers,ca:f.ca});
  assert.equal(faultDelRes.status,200);
  assert.equal(faultDelRes.body.status,'verified');
  assert.equal(faultDelRes.body.deleted.length,2);
  assert.equal(faultDelRes.body.failed.length,0);
  assert.equal(faultDelRes.body.treeConsistent,true);
});
