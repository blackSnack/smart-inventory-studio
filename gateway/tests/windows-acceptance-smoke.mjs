// Runs in existing Windows package install smoke. Actual installed Gateway HTTPS, not a mock API.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {request} from 'node:https';
import {once} from 'node:events';
import {spawn,execFileSync} from 'node:child_process';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,X509Certificate} from 'node:crypto';

const [install,data,caPath,port,workspace]=process.argv.slice(2);
assert.ok(process.platform==='win32'&&install&&data&&caPath&&port&&workspace);
const password='Synthetic-Gateway-Password-2026!',token='synthetic-inventory-203-token',key='synthetic-ai-203-key';
const origin='https://127.0.0.1:'+port,ca=await readFile(caPath);
const sha=b=>createHash('sha256').update(b).digest('hex');
const fingerprint=sha(new X509Certificate(ca).raw);
const out=join(workspace,'acceptance');await mkdir(out);
const part={pk:42,name:'QA203 secret fixture name',IPN:'QA203',description:'Synthetic detail never in report',category:7,active:true,trackable:false,virtual:false};
const locations=[{pk:1,name:'Synthetic root',parent:null,structural:true,external:false},{pk:2,name:'Synthetic leaf never in report',parent:1,structural:false,external:false},{pk:3,name:'Other leaf',parent:1,structural:false,external:false}];
const initial=[{pk:9,part:42,location:2,quantity:'10',batch:'B',serial:null,status:10},{pk:8,part:42,location:3,quantity:'4',batch:null,serial:null,status:10}];
let api=232,stock=structuredClone(initial),writes=[],requests=[],aiCalls=[],errors=[],loseAck=false,aiFault=false,denyRead=false,badSchema=false;
const send=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value))};
const provider=createServer(async(req,res)=>{
  try{
    const u=new URL(req.url,'http://127.0.0.1'),path=u.pathname,method=req.method,legacy=api===232;
    const parameter=legacy?'/api/part/parameter/':'/api/parameter/';
    requests.push({method,path});
    let body;
    if(method==='POST'){const chunks=[];for await(const c of req)chunks.push(c);body=JSON.parse(Buffer.concat(chunks).toString())}
    if(path==='/v1/chat/completions'){
      assert.equal(req.headers.authorization,'Bearer '+key);assert.equal(method,'POST');assert.equal(body.model,'synthetic-model-203');
      const message=body.messages.at(-1),photo=Array.isArray(message.content);
      aiCalls.push(photo?'photo':'text');
      if(photo){const url=message.content.find(c=>c.type==='image_url').image_url.url;assert.ok(url.startsWith('data:image/png;base64,'));
        const png=Buffer.from(url.split(',')[1],'base64');assert.equal(png.readUInt32BE(16),760);assert.equal(png.readUInt32BE(20),320);
        if(aiFault){send(res,200,{choices:[]});return}
        send(res,200,{choices:[{message:{content:JSON.stringify({kind:'package',readability:'clear',rawText:'MPN: QA203\nQTY: 3 PCS',name:null,manufacturer:null,mpn:'QA203',supplier:null,sku:null,category:null,parameters:{}})},finish_reason:'stop'}]});return;
      }
      assert.equal(typeof message.content,'string');assert.match(message.content,/Connection test only/);send(res,200,{choices:[{message:{content:'OK'},finish_reason:'stop'}]});return;
    }
    assert.equal(req.headers.authorization,'Token '+token);
    let value;
    if(method==='GET'){
      if(denyRead&&path==='/api/part/'){send(res,403,{error:'synthetic private diagnostic'});return}
      if(badSchema&&path==='/api/schema/'){send(res,200,{openapi:'3.0.3',paths:{}});return}
      if(path==='/api/')value={server:'InvenTree',version:legacy?'0.16.7':'1.7.4',apiVersion:api};
      else if(path==='/api/schema/'){
        const keys=['/api/part/','/api/part/{id}/','/api/part/category/','/api/part/category/parameters/','/api/stock/location/','/api/stock/location/{id}/','/api/stock/','/api/company/part/manufacturer/','/api/company/part/','/api/attachment/',parameter,parameter+'template/'];
        const paths=Object.fromEntries(keys.map(p=>[p,{get:{}}]));paths['/api/stock/'].post={};value={openapi:'3.0.3',paths};
      }else if(path==='/api/user/me/')value={pk:1};
      else if(path==='/api/part/')value=[part];
      else if(path==='/api/part/42/')value=part;
      else if(path==='/api/part/category/')value=[{pk:7,name:'Synthetic category',parent:null,structural:false}];
      else if(path===parameter+'template/')value=[{pk:5,name:'Resistance',units:'ohm',...(legacy?{}:{model_type:'part.part',enabled:true})}];
      else if(path===parameter||['/api/part/category/parameters/','/api/company/part/manufacturer/','/api/company/part/','/api/attachment/'].includes(path))value=[];
      else if(path==='/api/stock/location/')value=locations;
      else if(/^\/api\/stock\/location\/[123]\/$/.test(path))value=locations.find(x=>x.pk===Number(path.split('/').at(-2)));
      else if(path==='/api/stock/')value=stock.filter(x=>(!u.searchParams.has('location')||String(x.location)===u.searchParams.get('location'))&&(!u.searchParams.has('part')||String(x.part)===u.searchParams.get('part'))).map(x=>legacy?{...x,quantity:Number(x.quantity)}:x);
      else throw Error('undeclared fixture GET '+path);
      send(res,200,value);return;
    }
    assert.equal(method,'POST');assert.equal(path,'/api/stock/');assert.deepEqual(body,{part:42,location:2,quantity:3});
    writes.push(body);const created={pk:Math.max(...stock.map(x=>x.pk))+1,...body,quantity:'3',batch:null,serial:null,status:10};stock.push(created);
    if(loseAck){req.socket.destroy();return}
    const ack=legacy?{...created,quantity:3}:created;send(res,201,legacy?ack:[ack]);
  }catch(e){errors.push(String(e));if(!res.destroyed&&!res.headersSent)send(res,400,{error:'synthetic private diagnostic'});}
});
provider.listen(0,'127.0.0.1');await once(provider,'listening');
const target='http://127.0.0.1:'+provider.address().port+'/';
let session;
async function gateway(path,method='GET',body){
  const payload=body===undefined?undefined:Buffer.from(JSON.stringify(body));
  return new Promise((resolve,reject)=>{
    const req=request(new URL(path,origin),{method,ca,rejectUnauthorized:true,agent:false,signal:AbortSignal.timeout(10000),headers:{Origin:origin,...(session?{Cookie:session.cookie,'X-CSRF-Token':session.csrf}:{}),...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:{})}},res=>{
      const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks).toString()),headers:res.headers}));
    });req.on('error',reject);req.end(payload);
  });
}
async function configure(){
  const login=await gateway('/api/v1/auth/login','POST',{password});assert.equal(login.status,200);
  session={cookie:login.headers['set-cookie'][0].split(';')[0],csrf:login.body.csrfToken};
  for(const [name,body] of [['inventree',{baseUrl:target,token}],['ai',{baseUrl:target+'v1',apiKey:key,model:'synthetic-model-203'}]]){
    assert.equal((await gateway('/api/v1/admin/connections/'+name,'PUT',{...body,allowInsecureHttpOnPrivateNetwork:true})).status,200);
  }
  assert.equal((await gateway('/api/v1/auth/logout','POST',{})).status,200);session=null;
}
const pwsh=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const wrapper=fileURLToPath(new URL('./windows-acceptance-invoke.ps1',import.meta.url));
const casesOf=r=>Object.fromEntries(r.cases.map(c=>[c.caseId,c]));
async function run(mode,{expectedExit=0,expectedApi=api,fp=fingerprint,cert=caPath,writeTarget=target,label=false,suffix=mode}={}){
  const reportPath=join(out,api+'-'+suffix+'.json'),labelPath=label?join(out,api+'-label.png'):'';
  const args=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',wrapper,'-InstallDirectory',install,'-DataDirectory',data,'-GatewayUrl',origin,'-CaCertificate',cert,'-CaSha256',fp,'-ReportPath',reportPath,'-ApiVersion',String(expectedApi),'-Mode',mode,'-Target',writeTarget];
  if(labelPath)args.push('-LabelPath',labelPath);
  const proc=spawn(pwsh,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';proc.stdout.on('data',x=>stdout+=x);proc.stderr.on('data',x=>stderr+=x);
  const timer=setTimeout(()=>proc.kill(),180000);
  let code;
  try{[code]=await once(proc,'exit')}finally{clearTimeout(timer)}
  const raw=await readFile(reportPath,'utf8'),r=JSON.parse(raw.replace(/^\uFEFF/,''));
  const cs=casesOf(r);
  assert.equal(code,expectedExit,mode+' exit mismatch; synthetic cases: '+JSON.stringify(r.cases.map(c=>[c.caseId,c.status,c.code]))+' '+stdout.slice(-1500)+' '+stderr.slice(-500));
  assert.equal(r.exitCode,expectedExit);assert.equal(r.cases.length,21);
  assert.equal(r.cases.filter(c=>c.status==='PASS').length,r.summary.PASS);
  for(const s of ['PASS','FAIL','BLOCKED','NOT RUN'])assert.equal(r.cases.filter(c=>c.status===s).length,r.summary[s]);
  const values=[];function collect(v){if(typeof v==='string')values.push(v);else if(v&&typeof v==='object')Object.values(v).forEach(collect)}collect(r);
  for(const value of [password,token,key,origin,target,caPath,data,install,part.name,part.description,locations[1].name,'synthetic-model-203','gateway_session=','X-CSRF-Token','data:image/png;base64,'])assert.ok(values.every(x=>!x.includes(value)),'report leaks fixture secret, location, path or payload');
  for(const id of ['REAL-01-restart-upgrade','REAL-01-lan-phone','REAL-03-ui-draft'])assert.equal(cs[id].status,'NOT RUN');
  if(label)assert.equal(sha(await readFile(labelPath)),cs['REAL-03-photo-dto'].evidence.syntheticLabelSha256);
  console.log('WINDOWS ACCEPTANCE SYNTHETIC '+JSON.stringify({apiVersion:api,mode,summary:r.summary,caseResults:r.cases.map(c=>({caseId:c.caseId,status:c.status,code:c.code}))}));
  assert.deepEqual(errors,[]);return {r,cs};
}
try{
  const unconfigured=await run('unconfigured',{expectedExit:2});
  assert.equal(unconfigured.cs['REAL-02-config'].code,'INVENTORY_NOT_CONFIGURED');assert.equal(unconfigured.cs['REAL-03-config'].code,'AI_NOT_CONFIGURED');assert.equal(unconfigured.cs['REAL-02-logout'].status,'PASS');assert.equal(requests.length,0);
  await configure();
  for(api of [232,570]){
    stock=structuredClone(initial);writes=[];aiCalls=[];requests=[];
    const ok=await run('read-only',{label:true});
    assert.ok(ok.r.cases.filter(c=>c.required).every(c=>c.status==='PASS'));
    assert.equal(ok.cs['REAL-02-version'].evidence.apiVersion,api);assert.equal(ok.cs['REAL-02-version'].evidence.softwareVersion,api===232?'0.16.7':'1.7.4');
    assert.equal(ok.cs['REAL-02-disposable-write'].status,'BLOCKED');assert.equal(ok.r.inventoryMutationAttempted,false);
    assert.deepEqual(aiCalls,['text','photo']);assert.deepEqual(writes,[]);assert.deepEqual(stock,initial);
    assert.ok(requests.filter(x=>x.path.startsWith('/api/')).every(x=>x.method==='GET'));
    const declined=await run('decline',{expectedExit:2});assert.equal(declined.cs['REAL-02-disposable-write'].code,'OPERATOR_DECLINED_WRITE');
    assert.equal(declined.cs['REAL-02-disposable-write'].evidence.journalState,'cancelled');assert.equal(writes.length,0);
    const approved=await run('write');assert.equal(approved.cs['REAL-02-disposable-write'].status,'PASS');assert.equal(approved.cs['REAL-02-disposable-write'].evidence.journalState,'verified');
    assert.equal(writes.length,1);assert.equal(stock.length,3);assert.deepEqual(stock.slice(0,2),initial);assert.equal(stock[2].quantity,'3');
  }
  api=570;
  let prior=writes.length;
  const badPin=await run('wrong-fingerprint',{expectedExit:1,fp:'0'.repeat(64)});
  assert.equal(badPin.cs['REAL-01-ca'].code,'CA_FINGERPRINT_MISMATCH');assert.equal(badPin.cs['REAL-02-auth'].status,'BLOCKED');assert.equal(writes.length,prior);
  // A different valid, self-signed CA and matching fingerprint must still fail actual TLS chain verification.
  const wrongCa=join(out,'unrelated-ca.crt'),wrongKey=join(out,'unrelated-ca.key'),cnf=join(out,'unrelated-ca.cnf');
  await writeFile(cnf,'[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ca\n[dn]\nCN=Unrelated synthetic CA\n[ca]\nbasicConstraints=critical,CA:true\nkeyUsage=critical,keyCertSign,cRLSign\n');
  execFileSync(join(install,'runtime','openssl','openssl.exe'),['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',wrongKey,'-out',wrongCa,'-config',cnf],{stdio:'ignore',windowsHide:true});
  const badTrust=await run('wrong-ca',{expectedExit:1,cert:wrongCa,fp:sha(new X509Certificate(await readFile(wrongCa)).raw)});
  assert.equal(badTrust.cs['REAL-01-ca'].status,'PASS');assert.equal(badTrust.cs['REAL-01-tls-health'].code,'GATEWAY_TLS');assert.equal(writes.length,prior);
  const mismatch=await run('wrong-version',{expectedExit:1,expectedApi:232});assert.equal(mismatch.cs['REAL-02-version'].code,'INVENTORY_VERSION_MISMATCH');
  const wrongTarget=await run('wrong-target',{expectedExit:2,writeTarget:'http://127.0.0.1:1/'});assert.equal(wrongTarget.cs['REAL-02-disposable-write'].code,'DISPOSABLE_TARGET_MISMATCH');
  const nonloopback=await run('nonloopback',{expectedExit:2,writeTarget:'http://192.168.1.1:8000/'});assert.equal(nonloopback.cs['REAL-02-disposable-write'].code,'DISPOSABLE_LOOPBACK_REQUIRED');
  assert.equal(writes.length,prior);
  denyRead=true;const denied=await run('inventory-denied',{expectedExit:1});denyRead=false;
  assert.equal(denied.cs['REAL-02-search'].code,'UPSTREAM_PERMISSION_DENIED');assert.equal(denied.cs['REAL-02-detail'].status,'BLOCKED');
  badSchema=true;const unsupported=await run('invalid-schema',{expectedExit:1});badSchema=false;
  assert.equal(unsupported.cs['REAL-02-version'].code,'UPSTREAM_UNSUPPORTED');assert.equal(writes.length,prior);
  aiFault=true;const badPhoto=await run('bad-photo',{expectedExit:1});aiFault=false;
  assert.equal(badPhoto.cs['REAL-03-photo-dto'].status,'FAIL');assert.equal(badPhoto.cs['REAL-03-photo-quality'].status,'BLOCKED');
  const skip=await run('skip-ai',{expectedExit:2});assert.equal(skip.cs['REAL-03-config'].code,'AI_SKIPPED_BY_OPERATOR');
  const wrongPassword=await run('wrong-password',{expectedExit:1});assert.equal(wrongPassword.cs['REAL-02-auth'].status,'FAIL');
  assert.equal(writes.length,prior);
  loseAck=true;
  const lost=await run('lost-ack',{expectedExit:1});assert.equal(lost.cs['REAL-02-disposable-write'].evidence.journalState,'unknown');assert.equal(writes.length,prior+1);
  assert.equal(lost.r.inventoryMutationAttempted,true);assert.equal(stock.length,4);
  const retry=await run('write',{expectedExit:1,suffix:'unknown-blocks-new-write'});assert.equal(retry.cs['REAL-02-disposable-write'].status,'FAIL');assert.equal(writes.length,prior+1);
  console.log('PASS: #203 installed Windows PowerShell acceptance, dual API versions, read-only, explicit review/decline, exact writes, TLS rejection, version/target mismatch, AI malformed response, wrong password and unknown-write gate. Synthetic only.');
}finally{
  provider.closeAllConnections();await new Promise(resolve=>provider.close(resolve));
}
