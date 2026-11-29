// #201: independent real-socket fixture, synthetic data only. No production transport overrides.
import {X509Certificate,createHash} from 'node:crypto';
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

export const lifecycle={supplier_part:null,purchase_order:null,sales_order:null,owner:null,customer:null,parent:null,belongs_to:null,consumed_by:null,packaging:'',expiry_date:null,allocated:'0',in_stock:true,is_building:false,child_items:0,installed_items:0};
export const initialStock={pk:9,part:42,location:2,quantity:'10',batch:'B',serial:null,status:10};
const initialPart={pk:42,name:'Fixture resistor',IPN:'P42',description:'Fixture',category:11,active:true,trackable:false,virtual:false};
const initialLocations=[{pk:1,name:'Root',parent:null,structural:true,external:false},{pk:2,name:'A',parent:1,structural:false,external:false},{pk:3,name:'B',parent:1,structural:false,external:false}];
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port};
const close=async s=>{const done=once(s,'close');s.close();s.closeAllConnections();await done};
const send=(res,status,value,raw=false)=>{if(res.destroyed)return;res.writeHead(status,{'Content-Type':'application/json'});res.end(raw?value:JSON.stringify(value))};

// One rule per request, exact method/path, optional Nth matching request.
// A held request exposes an explicit arrival barrier, not timing-based sleeps.
export async function faultProvider(t,api,kind,options={}){
  const legacy=api===232,parameters=legacy?'/api/part/parameter/':'/api/parameter/';
  const stock=structuredClone(options.stock??[initialStock]),parts=[structuredClone(initialPart)],locations=structuredClone([...initialLocations,...(options.extraLocations??[])]);
  const metadata=structuredClone(options.metadata??{unrelated:'preserve'}),categories=[{pk:7,name:'Resistors',parent:null,description:'',structural:false}];
  const events=[],errors=[],rules=[],external=[];
  const metadataPath=legacy?'/api/stock/location/1/metadata/':'/api/metadata/stocklocation/1/';
  const stockRow=x=>legacy?{...Object.fromEntries(Object.entries(x).filter(([k])=>k!=='in_stock')),quantity:Number(x.quantity),...(x.allocated===undefined?{}:{allocated:Number(x.allocated),build:null})}:x;
  const schema={openapi:'3.0.3',paths:Object.fromEntries(['/api/part/','/api/part/{id}/','/api/part/category/','/api/part/category/parameters/',parameters,parameters+'template/','/api/stock/location/','/api/stock/location/{id}/','/api/stock/','/api/company/part/manufacturer/','/api/company/part/','/api/attachment/'].map(p=>[p,{get:{}}]))};
  schema.paths['/api/stock/'].post={};
  schema.paths['/api/part/'].post={};
  schema.paths['/api/part/category/{id}/']={get:{}};
  schema.paths['/api/stock/location/{id}/'].patch={};
  schema.paths['/api/stock/transfer/']={post:{}};
  schema.paths['/api/stock/merge/']={post:{}};
  schema.paths[legacy?'/api/stock/location/{id}/metadata/':'/api/metadata/{model}/{id}/']={get:{},patch:{}};
  const server=createServer(async(req,res)=>{
    let event;
    try{
      const u=new URL(req.url,'http://127.0.0.1'),path=u.pathname,method=req.method;
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):null;
      event={method,path,query:Object.fromEntries(u.searchParams),body,applied:false,outcome:'pending'};
      events.push(event);
      assert.equal(req.headers.authorization,kind==='ai'?'Bearer synthetic-ai':'Token synthetic-inventory');
      const rule=rules.find(x=>x.method===method&&x.path===path&&(!x.action.afterApplied||events.some(e=>e.applied)));
      let action;
      if(rule&&--rule.remaining===0){rules.splice(rules.indexOf(rule),1);action=rule.action;event.fault=action.type;rule.arrived(event)}
      if(action?.type==='status'){event.outcome=action.status;send(res,action.status,{error:'synthetic private diagnostic'});return}
      if(action?.type==='disconnect'){event.outcome='disconnect';req.socket.destroy();return}
      if(action?.type==='json'){event.outcome=200;send(res,200,'{bad json',true);return}
      if(action?.type==='shape'){event.outcome=200;send(res,200,action.value);return}
      if(action?.type==='hold'){res.once('close',action.onClosed);await action.gate;if(res.destroyed){event.outcome='cancelled';return}}
      if(action?.type==='delay'){await delay(action.ms);if(res.destroyed){event.outcome='cancelled';return}}
      let value,status=200;
      if(kind==='ai'){
        assert.equal(method,'POST');assert.equal(path,'/v1/chat/completions');assert.equal(body.model,'fixture-model');assert.ok(Array.isArray(body.messages));
        const draft=Array.isArray(body.messages.at(-1)?.content)?{kind:'package',readability:'clear',rawText:'Fixture Maker\nFIX-10K\nFixture Supplier\nSKU-10K\nSMD resistor\n10kΩ 0603 QTY: 15',name:'SMD resistor',manufacturer:'Fixture Maker',mpn:'FIX-10K',supplier:'Fixture Supplier',sku:'SKU-10K',category:'capacitor.ceramic',parameters:{resistance:'10kΩ',package:'0603',rated_power:'0.5 W'}}:{suggestions:[{key:'rated_power',value:'0.1W',evidence:[]}]};
        value={choices:[{message:{content:JSON.stringify(draft)},finish_reason:'stop'}]};
      }else if(method==='GET'){
        if(path==='/api/')value={server:'InvenTree',version:legacy?'0.16.7':'1.7.4',apiVersion:api};
        else if(path==='/api/schema/')value=schema;
        else if(path==='/api/user/me/')value={pk:1};
        else if(path==='/api/part/')value=parts.filter(x=>(!u.searchParams.has('IPN')||x.IPN===u.searchParams.get('IPN'))&&(!u.searchParams.has('search')||x.IPN.includes(u.searchParams.get('search'))||x.name.includes(u.searchParams.get('search'))));
        else if(/^\/api\/part\/\d+\/$/.test(path))value=parts.find(x=>x.pk===Number(path.split('/').at(-2)));
        else if(path==='/api/part/category/7/')value=categories[0];
        else if(path==='/api/part/category/')value=categories;
        else if(path==='/api/stock/location/')value=locations;
        else if(/^\/api\/stock\/location\/\d+\/$/.test(path)){value=locations.find(x=>x.pk===Number(path.split('/').at(-2)));assert.ok(value,'unknown fixture location')}
        else if(path===metadataPath)value={metadata};
        else if(/^\/api\/(?:metadata\/stockitem\/\d+|stock\/\d+\/metadata)\/$/.test(path))value={metadata:{}};
        else if(/^\/api\/stock\/\d+\/$/.test(path)){
          const row=stock.find(x=>x.pk===Number(path.split('/').at(-2)));
          assert.ok(row,'unknown StockItem');
          value={...stockRow(row),build:null,purchase_price:null,link:'',barcode_hash:'',tags:[],notes:'',status_custom_key:10,delete_on_deplete:true};
        }
        else if(path==='/api/stock/')value=stock.filter(x=>(!u.searchParams.has('location')||String(x.location)===u.searchParams.get('location'))&&(!u.searchParams.has('part')||String(x.part)===u.searchParams.get('part'))&&(!u.searchParams.has('in_stock')||String(x.in_stock??true)===u.searchParams.get('in_stock'))).map(x=>options.lifecycle?stockRow(x):x);
        else if(path===parameters+'template/'||path===parameters||['/api/part/category/parameters/','/api/company/part/manufacturer/','/api/company/part/','/api/attachment/','/api/stock/test/','/api/note/'].includes(path))value=[];
        else throw Error('undeclared fixture GET '+path);
      }else{
        if(method==='POST'&&path==='/api/stock/'){
          assert.deepEqual(body,{part:42,location:2,quantity:3});
          const row={...(options.lifecycle?lifecycle:{}),pk:Math.max(...stock.map(x=>x.pk),9)+1,...body,batch:null,serial:null,status:10};stock.push(row);
          value=legacy?row:[row];
        }else if(method==='POST'&&path==='/api/stock/transfer/'){
          assert.equal(body.items.length,1);assert.equal(Number(body.location),3);
          const move=body.items[0],item=stock.find(x=>x.pk===move.pk),q=Number(move.quantity);
          assert.equal(legacy?Object.hasOwn(move,'merge'):move.merge, false);
          assert.ok(item&&item.location===2&&q>0&&q<=Number(item.quantity));
          if(q===Number(item.quantity))item.location=body.location;
          else{stock.push({...item,pk:Math.max(...stock.map(x=>x.pk))+1,location:body.location,quantity:String(q),parent:item.pk,child_items:0});item.quantity=String(Number(item.quantity)-q);item.child_items++}
          value=body;
        }else if(method==='POST'&&path==='/api/stock/merge/'){
          assert.equal(body.allow_mismatched_suppliers,false);assert.equal(body.allow_mismatched_status,false);
          assert.deepEqual(body.items,[{item:10},{item:9}]);assert.equal(body.location,3);
          const keep=stock.find(x=>x.pk===10),remove=stock.find(x=>x.pk===9);
          keep.quantity=String(Number(keep.quantity)+Number(remove.quantity));stock.splice(stock.indexOf(remove),1);value=body;
        }else if(method==='POST'&&path==='/api/part/'){
          assert.equal(body.IPN,'FIX-001');assert.equal(body.copy_category_parameters,false);
          if(legacy)assert.equal(body.minimum_stock,0);
          assert.ok(!parts.some(x=>x.IPN===body.IPN));
          const {copy_category_parameters,...rest}=body;
          value={pk:43,...rest};parts.push(value);
        }else if(method==='PATCH'&&/^\/api\/stock\/location\/\d+\/$/.test(path)){
          const loc=locations.find(x=>x.pk===Number(path.split('/').at(-2)));assert.ok(loc);assert.equal(typeof body.name,'string');loc.name=body.name;value=loc;
        }else if(method==='PATCH'&&path===metadataPath){
          assert.equal(body.metadata.unrelated,'preserve');Object.assign(metadata,body.metadata);value={metadata};
        }else throw Error('undeclared fixture mutation '+method+' '+path);
        event.applied=true;status=method==='POST'?201:200;
      }
      if(action?.type==='hold-after-apply'){assert.equal(event.applied,true);event.outcome='held-after-apply';action.applied(event);await action.gate;if(res.destroyed){event.outcome='lost-ack';return}}
      if(action?.type==='bad-ack'){assert.equal(event.applied,true);event.outcome='bad-ack';send(res,201,legacy?{...value,quantity:999}:value.map(x=>({...x,quantity:999})));return}
      if(action?.type==='lost-ack'){assert.equal(event.applied,true);event.outcome='lost-ack';req.socket.destroy();return}
      event.outcome=status;send(res,status,value);
    }catch(error){errors.push(String(error));if(event)event.outcome=400;send(res,400,{error:'fixture rejected'})}
  });
  const port=await listen(server);
  t.after(async()=>{for(const r of rules)r.action.release?.();await close(server);assert.deepEqual(errors,[])});
  return {url:'http://127.0.0.1:'+port,stock,parts,metadata,locations,events,errors,external,
    changeStock(pk,patch){const row=stock.find(x=>x.pk===pk);assert.ok(row);external.push({type:'concurrent-stock-change',before:structuredClone(row),patch:structuredClone(patch)});Object.assign(row,patch)},
    state:()=>structuredClone({stock,parts,locations,metadata,categories}),
    
    arm(method,path,action,n=1){
      let arrived;const hit=new Promise(resolve=>{arrived=resolve});
      rules.push({method,path,action,remaining:n,arrived});return hit;
    },
    writes:()=>events.filter(e=>kind==='inventory'&&e.method!=='GET'),
    snapshot:()=>structuredClone(stock)
  };
}
export function holdAfterApply(){
  const barrier=hold();let applied;const committed=new Promise(resolve=>{applied=resolve});return {...barrier,type:'hold-after-apply',applied,committed};
}
export function hold(){
  let release,onClosed;const gate=new Promise(resolve=>{release=resolve}),closed=new Promise(resolve=>{onClosed=resolve});return {type:'hold',gate,release,closed,onClosed};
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
  async function stop(crash=false){
    if(!child)return;
    const current=child;child=null;
    if(current.exitCode!==null||current.signalCode!==null)return;
    const exited=once(current,'exit');current.kill(crash?'SIGKILL':'SIGTERM');await exited;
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
  const pin=createHash('sha256').update(new X509Certificate(await readFile(join(data,'tls','server.crt'))).publicKey.export({type:'spki',format:'der'})).digest('base64');
  return {origin,pin,call,startCall,events,headers,async secondClient(){const res=await call('/api/v1/auth/login',{method:'POST',auth:{Origin:origin},body:{password:'synthetic-admin-password'}});assert.equal(res.status,200);return session(res)},async restart(crash=false){await stop(crash);await start()}};
}
