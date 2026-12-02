// Isolated dual-version (API 232 & 570) stateful fixture and real Gateway HTTPS host
// for strict acceptance cases (#192). Synthetic loopback only; no real services or secrets.
import {createServer} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {X509Certificate,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {createGateway} from '../../gateway/src/server.mjs';
import {loadConfig} from '../../gateway/src/config.mjs';

export const LIFECYCLE={
  supplier_part:null,purchase_order:null,sales_order:null,owner:null,customer:null,
  parent:null,belongs_to:null,consumed_by:null,packaging:'',expiry_date:null,
  allocated:'0',in_stock:true,is_building:false,child_items:0,installed_items:0
};

export const PNG_1X1=Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64'
);

const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port};
const close=async s=>{if(!s.listening)return;const done=once(s,'close');s.close();s.closeAllConnections?.();await done};

let cachedCert=null;
async function providedCert(workDir){
  if(cachedCert)return cachedCert;
  const openssl=process.env.GATEWAY_TEST_OPENSSL||process.env.GATEWAY_OPENSSL||(process.platform==='win32'?'openssl.exe':'openssl');
  const dir=await mkdtemp(join(tmpdir(),'studio-acc-tls-'));
  const run=args=>execFileSync(openssl,args,{cwd:dir,stdio:'pipe',windowsHide:true});
  await writeFile(join(dir,'root.cnf'),'[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ca\n[dn]\nCN=Acceptance Test CA\n[ca]\nbasicConstraints=critical,CA:true,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n');
  await writeFile(join(dir,'leaf.cnf'),'[leaf]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n');
  run(['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-keyout','ca.key','-out','ca.crt','-config','root.cnf']);
  run(['req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=Acceptance Test','-keyout','server.key','-out','server.csr']);
  run(['x509','-req','-in','server.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-days','1','-out','server.crt','-extfile','leaf.cnf','-extensions','leaf']);
  cachedCert={dir,ca:await readFile(join(dir,'ca.crt')),cert:join(dir,'server.crt'),key:join(dir,'server.key')};
  return cachedCert;
}

export async function cleanupSharedTls(){
  if(cachedCert){const d=cachedCert.dir;cachedCert=null;await rm(d,{recursive:true,force:true})}
}

export async function createInventoryFixture(api,options={}){
  assert.ok(api===232||api===570);
  const legacy=api===232;
  const paramBase=legacy?'/api/part/parameter/':'/api/parameter/';
  const tplBase=paramBase+'template/';
  const locMetaPattern=legacy?/^\/api\/stock\/location\/(\d+)\/metadata\/$/:/^\/api\/metadata\/(?:stocklocation|stock\.stocklocation)\/(\d+)\/$/;
  const stockMetaPattern=legacy?/^\/api\/stock\/(\d+)\/metadata\/$/:/^\/api\/metadata\/stockitem\/(\d+)\/$/;
  const expectedToken=options.token??'synthetic-acceptance-token';

  const parts=structuredClone(options.parts??[
    {pk:42,name:'Fixture resistor',description:'synthetic',IPN:'R-01',category:11,active:true,trackable:false,virtual:false,units:'pcs'}
  ]);
  const categories=structuredClone(options.categories??[
    {pk:11,name:'Resistors',parent:null,description:'',structural:false}
  ]);
  const locations=structuredClone(options.locations??[
    {pk:1,name:'Cabinet',parent:null,structural:true,external:false},
    {pk:2,name:'A-01',parent:1,structural:false,external:false},
    {pk:3,name:'B-01',parent:1,structural:false,external:false}
  ]);
  const stock=structuredClone(options.stock??[
    {...LIFECYCLE,pk:9,part:42,location:2,quantity:legacy?10:'10',batch:null,serial:null,status:10}
  ]);
  const templates=structuredClone(options.templates??[
    {pk:5,name:'Resistance',units:'Ω',description:'',checkbox:false,choices:'',...(legacy?{}:{model_type:'part.part',enabled:true,selectionlist:null})}
  ]);
  const parameters=structuredClone(options.parameters??[
    {pk:7,template:5,data:'10k',...(legacy?{part:42}:{model_type:'part.part',model_id:42,note:''})}
  ]);
  const categoryParams=structuredClone(options.categoryParams??[]);
  const mfgParts=structuredClone(options.mfgParts??[]);
  const supParts=structuredClone(options.supParts??[]);
  const attachments=structuredClone(options.attachments??[]);
  const metadataByLoc=structuredClone(options.metadataByLoc??{'1':{unrelated:'preserve'}});
  const events=[],violations=[],rules=[];

  const schemaPaths={
    '/api/part/':{get:{},post:{}},
    '/api/part/{id}/':{get:{}},
    '/api/part/category/':{get:{},post:{}},
    '/api/part/category/{id}/':{get:{}},
    '/api/part/category/parameters/':{get:{},post:{}},
    [tplBase]:{get:{},post:{}},
    [tplBase+'{id}/']:{get:{}},
    [paramBase]:{get:{},post:{}},
    [paramBase+'{id}/']:{get:{},patch:{}},
    '/api/company/part/manufacturer/':{get:{}},
    '/api/company/part/':{get:{}},
    '/api/attachment/':{get:{},post:{}},
    '/api/stock/location/':{get:{},post:{}},
    '/api/stock/location/{id}/':{get:{},patch:{}},
    '/api/stock/':{get:{},post:{}},
    '/api/stock/{id}/':{get:{}},
    '/api/stock/transfer/':{post:{}},
    '/api/stock/merge/':{post:{}},
    [legacy?'/api/stock/location/{id}/metadata/':'/api/metadata/{model}/{id}/']:{get:{},patch:{}}
  };
  if(options.readOnlySchema){
    for(const p of Object.keys(schemaPaths)){delete schemaPaths[p].post;delete schemaPaths[p].patch}
  }
  const schema={openapi:'3.0.3',paths:schemaPaths};

  const formatStock=x=>{
    const base={...LIFECYCLE,...x};
    if(legacy){
      const {in_stock,...rest}=base;
      return {...rest,quantity:Number(base.quantity),allocated:Number(base.allocated??0),build:null};
    }
    return {...base,quantity:String(base.quantity),allocated:String(base.allocated??'0')};
  };

  const server=createServer(async(req,res)=>{
    const u=new URL(req.url,'http://127.0.0.1');
    const path=u.pathname,method=req.method,query=Object.fromEntries(u.searchParams);
    const chunks=[];for await(const c of req)chunks.push(c);
    const raw=Buffer.concat(chunks).toString('utf8');
    let body;
    if(raw){try{body=JSON.parse(raw)}catch{body=raw}}
    const event={method,path,query,status:null,...(body!==undefined?{body}:{})};
    events.push(event);
    const send=(status,data,rawText=false)=>{
      event.status=status;
      if(res.destroyed)return;
      res.writeHead(status,{'Content-Type':'application/json'});
      res.end(rawText?data:JSON.stringify(data));
    };
    try{
      if(req.headers.authorization!=='Token '+expectedToken){send(401,{detail:'Invalid token'});return}
      const ruleIdx=rules.findIndex(r=>r.method===method&&(r.path===path||(r.path instanceof RegExp&&r.path.test(path))));
      let action=null;
      if(ruleIdx>=0){
        const r=rules[ruleIdx];
        if(--r.remaining===0){rules.splice(ruleIdx,1);action=r.action}
      }
      if(action?.type==='status'){send(action.status,{detail:'synthetic fault'});return}
      if(action?.type==='disconnect'){event.status=502;req.socket.destroy();return}
      if(action?.type==='delay'){await delay(action.ms);if(res.destroyed)return}

      if(method==='GET'){
        if(path==='/api/'){send(200,{server:'InvenTree',version:legacy?'0.16.7':'1.7.4',apiVersion:api});return}
        if(path==='/api/user/me/'){send(200,{pk:1,username:'synthetic'});return}
        if(path==='/api/user/roles/'){send(200,{user:1,roles:{part:['view','add','change'],stock:['view','add','change'],stock_location:['view','add','change']}});return}
        if(path==='/api/schema/'){send(200,schema);return}
        if(path==='/api/part/'){
          let rows=parts.filter(p=>(!query.IPN||p.IPN===query.IPN)&&(!query.search||p.IPN.includes(query.search)||p.name.includes(query.search))&&(!query.category||String(p.category)===query.category));
          if(query.limit!==undefined){
            const offset=Number(query.offset??0),limit=Number(query.limit);
            send(200,{count:rows.length,results:rows.slice(offset,offset+limit)});return;
          }
          send(200,rows);return;
        }
        if(/^\/api\/part\/\d+\/$/.test(path)){
          const row=parts.find(p=>p.pk===Number(path.split('/').at(-2)));
          if(!row){send(404,{detail:'not found'});return}
          send(200,row);return;
        }
        if(path==='/api/part/category/'){send(200,categories);return}
        if(/^\/api\/part\/category\/\d+\/$/.test(path)){
          const row=categories.find(c=>c.pk===Number(path.split('/').at(-2)));
          if(!row){send(404,{detail:'not found'});return}
          send(200,row);return;
        }
        if(path==='/api/part/category/parameters/'){
          send(200,categoryParams.filter(r=>!query.category||String(r.category)===query.category));return;
        }
        if(path===tplBase){send(200,templates);return}
        if(path.startsWith(tplBase)&&/^\d+\/$/.test(path.slice(tplBase.length))){
          const id=Number(path.slice(tplBase.length,-1));
          const row=templates.find(t=>t.pk===id);
          if(!row){send(404,{detail:'not found'});return}
          send(200,row);return;
        }
        if(path===paramBase){
          const partId=legacy?query.part:query.model_id;
          send(200,parameters.filter(p=>(!query.template||String(p.template)===query.template)&&(!partId||String(legacy?p.part:p.model_id)===partId)));return;
        }
        if(path==='/api/company/part/manufacturer/'){
          send(200,mfgParts.filter(m=>!query.part||String(m.part)===query.part));return;
        }
        if(path==='/api/company/part/'){
          send(200,supParts.filter(s=>!query.part||String(s.part)===query.part));return;
        }
        if(path==='/api/attachment/'){
          send(200,attachments.filter(a=>!query.model_id||String(a.model_id)===query.model_id));return;
        }
        if(path==='/api/stock/location/'){send(200,locations);return}
        if(/^\/api\/stock\/location\/\d+\/$/.test(path)){
          const row=locations.find(l=>l.pk===Number(path.split('/').at(-2)));
          if(!row){send(404,{detail:'not found'});return}
          send(200,row);return;
        }
        const lm=path.match(locMetaPattern);
        if(lm){send(200,{metadata:metadataByLoc[lm[1]]??{}});return}
        if(stockMetaPattern.test(path)){send(200,{metadata:{}});return}
        if(/^\/api\/stock\/\d+\/$/.test(path)){
          const row=stock.find(s=>s.pk===Number(path.split('/').at(-2)));
          if(!row){send(404,{detail:'not found'});return}
          send(200,{...formatStock(row),build:null,purchase_price:null,link:'',barcode_hash:'',tags:[],notes:'',status_custom_key:10,delete_on_deplete:true});return;
        }
        if(path==='/api/stock/'){
          const rows=stock.filter(s=>(!query.location||String(s.location)===query.location)&&(!query.part||String(s.part)===query.part)&&(!query.in_stock||String(s.in_stock??true)===query.in_stock)).map(formatStock);
          send(200,rows);return;
        }
        if(path==='/api/stock/test/'||path==='/api/note/'){send(200,[]);return}
        throw Error('undeclared GET '+path);
      }

      // Mutations
      let replyStatus=method==='POST'?201:200,replyData=null;
      if(method==='POST'&&path==='/api/stock/'){
        const pk=Math.max(...stock.map(s=>s.pk),9)+1;
        const row={...LIFECYCLE,pk,part:Number(body.part),location:Number(body.location),quantity:legacy?Number(body.quantity):String(body.quantity),batch:body.batch??null,serial:null,status:10};
        stock.push(row);
        replyData=legacy?formatStock(row):[formatStock(row)];
      }else if(method==='POST'&&path==='/api/stock/transfer/'){
        const targetLoc=Number(body.location);
        assert.ok(locations.some(l=>l.pk===targetLoc),'unknown target location');
        for(const move of body.items){
          const item=stock.find(s=>s.pk===Number(move.pk));
          assert.ok(item,'unknown stock item');
          const qty=Number(move.quantity),cur=Number(item.quantity);
          assert.ok(qty>0&&qty<=cur,'invalid transfer quantity');
          if(qty===cur){item.location=targetLoc}
          else{
            const childPk=Math.max(...stock.map(s=>s.pk),9)+1;
            stock.push({...item,pk:childPk,location:targetLoc,quantity:legacy?qty:String(qty),parent:item.pk,child_items:0});
            item.quantity=legacy?(cur-qty):String(cur-qty);
            item.child_items=(item.child_items??0)+1;
          }
        }
        replyData=body;
      }else if(method==='POST'&&path==='/api/stock/merge/'){
        assert.equal(body.allow_mismatched_suppliers,false);
        assert.equal(body.allow_mismatched_status,false);
        const ids=body.items.map(i=>Number(i.item));
        const keep=stock.find(s=>s.pk===ids[0]);
        assert.ok(keep,'missing keep stock item');
        let total=Number(keep.quantity);
        for(const id of ids.slice(1)){
          const rem=stock.find(s=>s.pk===id);assert.ok(rem,'missing merged stock item');
          total+=Number(rem.quantity);
          stock.splice(stock.indexOf(rem),1);
        }
        keep.quantity=legacy?total:String(total);
        keep.location=Number(body.location);
        replyData=body;
      }else if(method==='POST'&&path==='/api/part/category/'){
        const pk=Math.max(...categories.map(c=>c.pk),11)+1;
        const row={pk,name:body.name,parent:body.parent??null,description:body.description??'',structural:body.structural??false};
        categories.push(row);replyData=row;
      }else if(method==='POST'&&path===tplBase){
        const pk=Math.max(...templates.map(t=>t.pk),5)+1;
        const row={pk,name:body.name,units:body.units??'',description:body.description??'',checkbox:false,choices:'',...(legacy?{}:{model_type:body.model_type??'part.part',enabled:true,selectionlist:null})};
        templates.push(row);replyData=row;
      }else if(method==='POST'&&path==='/api/part/category/parameters/'){
        const pk=Math.max(...categoryParams.map(c=>c.pk),20)+1;
        const row={pk,category:Number(body.category),...(legacy?{parameter_template:Number(body.parameter_template)}:{template:Number(body.template)}),default_value:body.default_value??''};
        categoryParams.push(row);replyData=row;
      }else if(method==='POST'&&path==='/api/part/'){
        if(parts.some(p=>p.IPN&&body.IPN&&p.IPN===body.IPN)){send(400,{IPN:['duplicate']});return}
        const pk=Math.max(...parts.map(p=>p.pk),42)+1;
        const {copy_category_parameters,...rest}=body;
        const row={pk,active:true,trackable:false,virtual:false,minimum_stock:0,description:'',units:'',...rest};
        parts.push(row);replyData=row;
      }else if(method==='POST'&&path===paramBase){
        const pk=Math.max(...parameters.map(p=>p.pk),7)+1;
        const row={pk,...body,...(legacy?{}:{note:body.note??''})};parameters.push(row);replyData=row;
      }else if(method==='PATCH'&&path.startsWith(paramBase)&&/^\d+\/$/.test(path.slice(paramBase.length))){
        const id=Number(path.slice(paramBase.length,-1));
        const row=parameters.find(p=>p.pk===id);assert.ok(row,'unknown parameter');
        Object.assign(row,body);replyData=row;
      }else if(method==='POST'&&path==='/api/attachment/'){
        const pk=Math.max(...attachments.map(a=>a.pk),30)+1;
        const row={pk,attachment:null,comment:'',link:null,...body};attachments.push(row);replyData=row;
      }else if(method==='POST'&&path==='/api/stock/location/'){
        if(locations.some(l=>l.parent===(body.parent??null)&&l.name===body.name)){send(400,{name:['duplicate']});return}
        const pk=Math.max(...locations.map(l=>l.pk),3)+1;
        const row={pk,name:body.name,description:body.description??'',parent:body.parent??null,structural:!!body.structural,external:false};
        locations.push(row);replyData=row;
      }else if(method==='PATCH'&&/^\/api\/stock\/location\/\d+\/$/.test(path)){
        const id=Number(path.split('/').at(-2));
        const row=locations.find(l=>l.pk===id);assert.ok(row,'unknown location');
        if(locations.some(l=>l.pk!==id&&l.parent===row.parent&&l.name===body.name)){send(400,{name:['duplicate']});return}
        row.name=body.name;replyData=row;
      }else if(method==='PATCH'&&locMetaPattern.test(path)){
        const locId=path.match(locMetaPattern)[1];
        metadataByLoc[locId]=structuredClone(body.metadata);
        replyData={metadata:metadataByLoc[locId]};
      }else{
        throw Error('undeclared mutation '+method+' '+path);
      }

      if(action?.type==='lost-ack'){event.status=502;req.socket.destroy();return}
      send(replyStatus,replyData);
    }catch(error){
      violations.push({method,path,message:String(error)});
      send(400,{error:'fixture violation'});
    }
  });

  const port=await listen(server);
  return {
    api,url:'http://127.0.0.1:'+port,events,violations,
    stock,parts,locations,categories,templates,parameters,categoryParams,attachments,metadataByLoc,
    arm(method,path,action,n=1){rules.push({method,path,action,remaining:n})},
    snapshot:()=>structuredClone({stock:stock.map(formatStock),parts,locations,categories,templates,parameters,categoryParams,attachments,metadataByLoc}),
    writes:()=>events.filter(e=>e.method!=='GET'),
    close:()=>close(server)
  };
}

export async function createAiFixture(options={}){
  const events=[],violations=[],queue=[];
  const expectedKey=options.apiKey??'synthetic-acceptance-ai';
  let mode='ok';
  const server=createServer(async(req,res)=>{
    const u=new URL(req.url,'http://127.0.0.1');
    const chunks=[];for await(const c of req)chunks.push(c);
    const raw=Buffer.concat(chunks).toString('utf8');
    const body=raw?JSON.parse(raw):null;
    const event={method:req.method,path:u.pathname,query:Object.fromEntries(u.searchParams),status:null};
    events.push(event);
    const send=(status,data,rawText=false)=>{
      event.status=status;
      if(res.destroyed)return;
      res.writeHead(status,{'Content-Type':'application/json'});
      res.end(rawText?data:JSON.stringify(data));
    };
    try{
      if(req.headers.authorization!=='Bearer '+expectedKey){send(401,{error:'unauthorized'});return}
      assert.equal(req.method,'POST');assert.equal(u.pathname,'/v1/chat/completions');
      const next=queue.length?queue.shift():mode;
      if(typeof next==='object'&&next?.type==='status'){send(next.status,{error:'synthetic ai fault'});return}
      if(typeof next==='object'&&next?.type==='bad-json'){send(200,'{not-json',true);return}
      if(typeof next==='object'&&next?.type==='delay'){await delay(next.ms);if(res.destroyed)return;send(200,{choices:[{message:{content:'OK'},finish_reason:'stop'}]});return}
      if(typeof next==='object'&&next?.content!==undefined){
        send(200,{choices:[{message:{content:typeof next.content==='string'?next.content:JSON.stringify(next.content)},finish_reason:'stop'}]});return;
      }
      const last=body.messages?.at(-1)?.content;
      if(Array.isArray(last)){
        const content={kind:'package',readability:'clear',rawText:'Fixture Maker\nFIX-10K\nLCSC\nC123456\nSMD resistor 10kΩ 0603 QTY: 10',name:'SMD resistor',manufacturer:'Fixture Maker',mpn:'FIX-10K',supplier:'LCSC',sku:'C123456',category:'resistor.smd',parameters:{resistance:'10kΩ',package:'0603'}};
        send(200,{choices:[{message:{content:JSON.stringify(content)},finish_reason:'stop'}]});return;
      }
      if(body.messages?.length===1){send(200,{choices:[{message:{content:'OK'},finish_reason:'stop'}]});return}
      const content={suggestions:[{key:'rated_power',value:'0.1W',evidence:[]}]};
      send(200,{choices:[{message:{content:JSON.stringify(content)},finish_reason:'stop'}]});
    }catch(error){
      violations.push({method:req.method,path:u.pathname,message:String(error)});
      send(400,{error:'ai fixture violation'});
    }
  });
  const port=await listen(server);
  return {
    url:'http://127.0.0.1:'+port+'/v1',events,violations,
    enqueue:item=>queue.push(item),
    setMode:m=>{mode=m},
    close:()=>close(server)
  };
}

export async function createGatewayHost(workDir,{localCa=false}={}){
  const dataDir=join(workDir,'data');
  const configPath=join(workDir,'config.json');
  let tls,ca;
  if(localCa){
    tls={mode:'local-ca',...(process.env.GATEWAY_TEST_OPENSSL?{opensslPath:process.env.GATEWAY_TEST_OPENSSL}:{})};
  }else{
    const shared=await providedCert(workDir);
    tls={mode:'provided',cert:shared.cert,key:shared.key};
    ca=shared.ca;
  }
  await writeFile(configPath,JSON.stringify({host:'127.0.0.1',port:8443,dataDir,tls}));
  let server=null,port=0,origin='',cookie='',csrf='';
  const events=[];

  async function start(){
    const config=await loadConfig(configPath);
    server=await createGateway(config);
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
    port=server.address().port;
    origin='https://127.0.0.1:'+port;
    if(localCa)ca=await readFile(join(dataDir,'tls','root-ca.crt'));
  }

  async function stop(){
    if(!server)return;
    server.closeAllConnections?.();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    server=null;
  }

  async function restart(){await stop();await start()}

  function call(path,{method='GET',body,rawBody,contentType,headers={},record=true,signal}={}){
    const u=new URL(path,'https://127.0.0.1');
    const payload=rawBody!==undefined?rawBody:body!==undefined?Buffer.from(JSON.stringify(body)):undefined;
    const reqHeaders={
      Connection:'close',
      ...(cookie&&!Object.hasOwn(headers,'Cookie')?{Cookie:cookie}:{}),
      ...(method!=='GET'&&!Object.hasOwn(headers,'Origin')?{Origin:origin}:{}),
      ...(method!=='GET'&&csrf&&!Object.hasOwn(headers,'X-CSRF-Token')?{'X-CSRF-Token':csrf}:{}),
      ...(payload?{'Content-Type':contentType??'application/json','Content-Length':payload.length}:{}),
      ...headers
    };
    return new Promise((resolve,reject)=>{
      const req=httpsRequest({host:'127.0.0.1',port,path,method,ca,headers:reqHeaders,signal,timeout:25000},res=>{
        const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',reject);
        res.on('end',()=>{
          const text=Buffer.concat(chunks).toString('utf8');
          let parsed=null;try{parsed=text?JSON.parse(text):null}catch{parsed=text}
          if(record&&u.pathname.startsWith('/api/v1/')){
            const q=Object.fromEntries(u.searchParams);
            events.push({method,path:u.pathname,status:res.statusCode,...(Object.keys(q).length?{query:q}:{})});
          }
          resolve({status:res.statusCode,body:parsed,headers:res.headers});
        });
      });
      req.on('error',reject);
      if(payload)req.write(payload);
      req.end();
    });
  }

  async function setupAndConfigure(invUrl,aiUrl,{token='synthetic-acceptance-token',apiKey='synthetic-acceptance-ai',model='acceptance-model'}={}){
    const setupToken=(await readFile(join(dataDir,'setup-token.txt'),'utf8')).trim();
    const s=await call('/api/v1/setup',{method:'POST',body:{setupToken,password:'synthetic-acceptance-password'},record:false});
    assert.equal(s.status,201);
    cookie=s.headers['set-cookie'][0].split(';')[0];
    csrf=s.body.csrfToken;
    if(invUrl){
      const r=await call('/api/v1/admin/connections/inventree',{method:'PUT',body:{baseUrl:invUrl,token,allowInsecureHttpOnPrivateNetwork:true},record:false});
      assert.equal(r.status,200);
    }
    if(aiUrl){
      const r=await call('/api/v1/admin/connections/ai',{method:'PUT',body:{baseUrl:aiUrl,apiKey,model,allowInsecureHttpOnPrivateNetwork:true},record:false});
      assert.equal(r.status,200);
    }
  }

  async function login(password='synthetic-acceptance-password'){
    const r=await call('/api/v1/auth/login',{method:'POST',body:{password},headers:{Cookie:''},record:false});
    if(r.status===200){cookie=r.headers['set-cookie'][0].split(';')[0];csrf=r.body.csrfToken}
    return r;
  }

  async function caFingerprint(){
    const pem=await readFile(join(dataDir,'tls','root-ca.crt'));
    return new X509Certificate(pem).fingerprint256;
  }

  await start();
  return {
    get origin(){return origin},
    get dataDir(){return dataDir},
    get cookie(){return cookie},
    get csrf(){return csrf},
    setSession(c,t){cookie=c;csrf=t},
    events,call,setupAndConfigure,login,stop,restart,caFingerprint
  };
}

export function disposableApproval(preparationSha256){
  return {
    preparationSha256,disposableConfirmed:true,visibilityConfirmed:true,
    exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,
    sourceAndMappingConfirmed:true,writeAuthorized:true
  };
}

export function multipartPhoto(pngBuffer=PNG_1X1,codes=[]){
  const boundary='----StudioAcceptanceBoundary7MA4YWxkTrZu0gW';
  const parts=[
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="label.png"\r\nContent-Type: image/png\r\n\r\n`),
    pngBuffer,
    Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="codes"\r\n\r\n${JSON.stringify(codes)}\r\n--${boundary}--\r\n`)
  ];
  return {contentType:`multipart/form-data; boundary=${boundary}`,rawBody:Buffer.concat(parts)};
}
