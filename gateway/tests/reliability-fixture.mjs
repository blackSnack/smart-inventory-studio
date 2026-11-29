// #201: independent real-socket fixture, synthetic data only. No production transport overrides.
import {createServer} from 'node:http';
import {request} from 'node:https';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';

export const initialStock={pk:9,part:42,location:2,quantity:'10',batch:'B',serial:null,status:10};
const part={pk:42,name:'Fixture resistor',IPN:'P42',description:'Fixture',category:11,active:true,trackable:false,virtual:false};
const locations=[{pk:1,name:'Root',parent:null,structural:true,external:false},{pk:2,name:'A',parent:1,structural:false,external:false},{pk:3,name:'B',parent:1,structural:false,external:false}];
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port};
const close=async s=>{const done=once(s,'close');s.close();s.closeAllConnections();await done};
const send=(res,status,value,raw=false)=>{if(res.destroyed)return;res.writeHead(status,{'Content-Type':'application/json'});res.end(raw?value:JSON.stringify(value))};

// One rule per request, exact method/path, optional Nth matching request.
// A held request exposes an explicit arrival barrier, not timing-based sleeps.
export async function faultProvider(t,api,kind){
  const legacy=api===232,parameters=legacy?'/api/part/parameter/':'/api/parameter/';
  const stock=[structuredClone(initialStock)],events=[],errors=[],rules=[];
  const schema={openapi:'3.0.3',paths:Object.fromEntries(['/api/part/','/api/part/{id}/','/api/part/category/','/api/part/category/parameters/',parameters,parameters+'template/','/api/stock/location/','/api/stock/location/{id}/','/api/stock/','/api/company/part/manufacturer/','/api/company/part/','/api/attachment/'].map(p=>[p,{get:{}}]))};
  schema.paths['/api/stock/'].post={};
  const server=createServer(async(req,res)=>{
    let event;
    try{
      const u=new URL(req.url,'http://127.0.0.1'),path=u.pathname,method=req.method;
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):null;
      event={method,path,query:Object.fromEntries(u.searchParams),body,applied:false,outcome:'pending'};
      events.push(event);
      assert.equal(req.headers.authorization,kind==='ai'?'Bearer synthetic-ai':'Token synthetic-inventory');
      const rule=rules.find(x=>x.method===method&&x.path===path);
      let action;
      if(rule&&--rule.remaining===0){rules.splice(rules.indexOf(rule),1);action=rule.action;event.fault=action.type;rule.arrived(event)}
      if(action?.type==='status'){event.outcome=action.status;send(res,action.status,{error:'synthetic private diagnostic'});return}
      if(action?.type==='disconnect'){event.outcome='disconnect';req.socket.destroy();return}
      if(action?.type==='json'){event.outcome=200;send(res,200,'{bad json',true);return}
      if(action?.type==='shape'){event.outcome=200;send(res,200,action.value);return}
      if(action?.type==='hold'){await action.gate;if(res.destroyed){event.outcome='cancelled';return}}
      if(action?.type==='delay'){await delay(action.ms);if(res.destroyed){event.outcome='cancelled';return}}
      let value,status=200;
      if(kind==='ai'){
        assert.equal(method,'POST');assert.equal(path,'/v1/chat/completions');assert.equal(body.model,'fixture-model');assert.ok(Array.isArray(body.messages));
        value={choices:[{message:{content:JSON.stringify({suggestions:[{key:'rated_power',value:'0.1W',evidence:[]}]})},finish_reason:'stop'}]};
      }else if(method==='GET'){
        if(path==='/api/')value={server:'InvenTree',version:legacy?'0.16.7':'1.7.4',apiVersion:api};
        else if(path==='/api/schema/')value=schema;
        else if(path==='/api/user/me/')value={pk:1};
        else if(path==='/api/part/')value=[part];
        else if(path==='/api/part/42/')value=part;
        else if(path==='/api/stock/location/')value=locations;
        else if(/^\/api\/stock\/location\/[123]\/$/.test(path))value=locations.find(x=>x.pk===Number(path.split('/').at(-2)));
        else if(path==='/api/stock/')value=stock.filter(x=>(!u.searchParams.has('location')||String(x.location)===u.searchParams.get('location'))&&(!u.searchParams.has('part')||String(x.part)===u.searchParams.get('part')));
        else if(path===parameters+'template/'||path===parameters||['/api/part/category/','/api/part/category/parameters/','/api/company/part/manufacturer/','/api/company/part/','/api/attachment/'].includes(path))value=[];
        else throw Error('undeclared fixture GET '+path);
      }else{
        assert.equal(method,'POST');assert.equal(path,'/api/stock/');
        assert.equal(Number(body.part),42);assert.equal(Number(body.location),2);assert.equal(Number(body.quantity),3);
        const row={pk:10+stock.length,...body,batch:null,serial:null,status:10};stock.push(row);event.applied=true;
        value=legacy?row:[row];status=201;
      }
      if(action?.type==='lost-ack'){assert.equal(event.applied,true);event.outcome='lost-ack';req.socket.destroy();return}
      event.outcome=status;send(res,status,value);
    }catch(error){errors.push(String(error));if(event)event.outcome=400;send(res,400,{error:'fixture rejected'})}
  });
  const port=await listen(server);
  t.after(async()=>{for(const r of rules)r.action.release?.();await close(server);assert.deepEqual(errors,[])});
  return {url:'http://127.0.0.1:'+port,stock,events,errors,
    arm(method,path,action,n=1){
      let arrived;const hit=new Promise(resolve=>{arrived=resolve});
      rules.push({method,path,action,remaining:n,arrived});return hit;
    },
    writes:()=>events.filter(e=>kind==='inventory'&&e.method!=='GET'),
    snapshot:()=>structuredClone(stock)
  };
}
export function hold(){
  let release;const gate=new Promise(resolve=>{release=resolve});return {type:'hold',gate,release};
}

export async function reliabilityGateway(t,inventory,ai){
  const directory=await mkdtemp(join(tmpdir(),'gateway-201-')),data=join(directory,'data'),config=join(directory,'config.json');
  const reserve=createServer(),port=await listen(reserve);await close(reserve);
  const origin='https://127.0.0.1:'+port;
  const tls={mode:'local-ca',...(process.env.GATEWAY_TEST_OPENSSL?{opensslPath:process.env.GATEWAY_TEST_OPENSSL}:{})};
  await writeFile(config,JSON.stringify({host:'127.0.0.1',port,dataDir:data,tls}));
  let child,ca,headers={};
  const events=[];
  function startCall(path,{method='GET',body,auth=headers}={}){
    const payload=body===undefined?undefined:Buffer.from(JSON.stringify(body));
    const event={method,path,body:path.startsWith('/api/v1/admin/')||path==='/api/v1/setup'||path==='/api/v1/auth/login'?undefined:body};
    events.push(event);
    const start=performance.now();let req;
    const promise=new Promise((resolve,reject)=>{
      req=request({host:'127.0.0.1',port,path,method,ca,headers:{Connection:'close',...auth,...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:{})}},res=>{
        const chunks=[];res.on('data',x=>chunks.push(x));res.on('error',reject);res.on('end',()=>{
          try{const body=JSON.parse(Buffer.concat(chunks).toString());event.status=res.statusCode;event.code=body.code;event.state=body.state;event.elapsedMs=Math.round(performance.now()-start);resolve({status:res.statusCode,body,headers:res.headers})}catch(e){reject(e)}
        });
      });
      req.on('error',e=>{event.transportError=e.code;reject(e)});
      req.setTimeout(65000,()=>req.destroy(Error('test client deadline')));
      req.end(payload);
    });
    return {promise,cancel:()=>req.destroy()};
  }
  const call=(path,options)=>startCall(path,options).promise;
  async function stop(){
    if(!child)return;
    const current=child;child=null;
    if(current.exitCode!==null||current.signalCode!==null)return;
    const exited=once(current,'exit');current.kill();await exited;
  }
  async function start(){
    child=spawn(process.execPath,[fileURLToPath(new URL('../src/server.mjs',import.meta.url)),'--config',config],{stdio:['ignore','ignore','pipe'],windowsHide:true});
    let stderr='';child.stderr.on('data',x=>{stderr+=x});
    for(let i=0;i<120;i++){
      if(child.exitCode!==null||child.signalCode!==null)throw Error('synthetic Gateway exited: '+stderr.slice(-1000));
      try{ca=await readFile(join(data,'tls','root-ca.crt'));const h=await call('/api/v1/health',{auth:{}});if(h.status===200)return}catch{}
      await delay(250);
    }
    throw Error('synthetic Gateway did not start');
  }
  t.after(async()=>{await stop();await rm(directory,{recursive:true,force:true})});
  await start();
  const setup=await call('/api/v1/setup',{method:'POST',auth:{Origin:origin},body:{setupToken:(await readFile(join(data,'setup-token.txt'),'utf8')).trim(),password:'synthetic-admin-password'}});
  assert.equal(setup.status,201);
  const session=res=>({Origin:origin,Cookie:res.headers['set-cookie'][0].split(';')[0],'X-CSRF-Token':res.body.csrfToken});
  headers=session(setup);
  for(const [provider,body] of [['inventree',{baseUrl:inventory.url,token:'synthetic-inventory'}],['ai',{baseUrl:ai.url+'/v1',apiKey:'synthetic-ai',model:'fixture-model'}]]){
    assert.equal((await call('/api/v1/admin/connections/'+provider,{method:'PUT',body:{...body,allowInsecureHttpOnPrivateNetwork:true}})).status,200);
  }
  return {call,startCall,events,headers,async secondClient(){const res=await call('/api/v1/auth/login',{method:'POST',auth:{Origin:origin},body:{password:'synthetic-admin-password'}});assert.equal(res.status,200);return session(res)},async restart(){await stop();await start()}};
}
