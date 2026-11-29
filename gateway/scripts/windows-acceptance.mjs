// #203: installed runtime only. Explicit HTTPS origin/CA, fixed routes; never inspect host or upstream secrets.
import {readFile,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {release} from 'node:os';
import {request} from 'node:https';
import {X509Certificate,createHash,randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {deflateSync} from 'node:zlib';

const here=new URL('./',import.meta.url);
const template=JSON.parse(await readFile(new URL('acceptance-report-template.json',here),'utf8'));
const report=structuredClone(template);
report.evidenceScope='local-execution';report.startedAt=new Date().toISOString();
const input=createInterface({input:process.stdin,crlfDelay:Infinity});
const lines=input[Symbol.asyncIterator]();
const output=o=>process.stdout.write(JSON.stringify(o)+'\n');
const digest=x=>createHash('sha256').update(x).digest('hex');
const isObject=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const safeId=x=>typeof x==='string'&&/^[1-9]\d{0,17}$/.test(x);
const stableCode=x=>typeof x==='string'&&/^[A-Z][A-Z0-9_]{1,63}$/.test(x)?x:'UNCLASSIFIED_ERROR';
const knownState=x=>['prepared','cancelled','reviewed','sent','verified','unknown','blocked'].includes(x)?x:'unrecognized';
class Failure extends Error{constructor(code,status='FAIL'){super(code);this.code=code;this.resultStatus=status}}
const requireThat=(value,code='INVALID_RESPONSE')=>{if(!value)throw new Failure(code)};
const block=code=>{throw new Failure(code,'BLOCKED')};
const mark=(id,status,code)=>Object.assign(report.cases.find(c=>c.caseId===id),{status,code});
const passed=id=>report.cases.find(c=>c.caseId===id).status==='PASS';
let active,options,origin,ca,session=null,healthy=false,connections,selectedPart,selectedLocation,invApi,operationAttempted=false;
async function run(id,fn,dependencies=[]){
  active=report.cases.find(c=>c.caseId===id);
  if(dependencies.some(dep=>!passed(dep))){mark(id,'BLOCKED','PREREQUISITE_NOT_PASSED');output({type:'progress',caseId:id,status:active.status,code:active.code});active=null;return}
  const start=performance.now();
  try{const evidence=await fn();active.evidence=evidence??{};mark(id,'PASS','OK')}
  catch(e){mark(id,e instanceof Failure?e.resultStatus:'FAIL',e instanceof Failure?stableCode(e.code):'LOCAL_CHECK_ERROR')}
  finally{active.elapsedMs=Math.round(performance.now()-start);output({type:'progress',caseId:id,status:active.status,code:active.code});active=null}
}
function originOf(raw){let u;try{u=new URL(raw)}catch{throw new Failure('INVALID_GATEWAY_ORIGIN','BLOCKED')}
  requireThat(u.protocol==='https:'&&!u.username&&!u.password&&u.pathname==='/'&&!u.search&&!u.hash,'INVALID_GATEWAY_ORIGIN');return u.origin}
function normalizeBase(raw){let u;try{u=new URL(raw)}catch{throw new Failure('INVALID_DISPOSABLE_TARGET','BLOCKED')}
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||!['127.0.0.1','[::1]'].includes(u.hostname)||!u.port||/[%\\]/.test(u.pathname))block('DISPOSABLE_LOOPBACK_REQUIRED');
  u.pathname=u.pathname.replace(/\/+$/,'')+'/';return u.href}
const routeName=p=>p.split('?')[0].replace(/^\/api\/v1\/parts\/[1-9]\d*$/,'/api/v1/parts/:id').replace(/^\/api\/v1\/native\/qa203-[a-f0-9-]+/,'/api/v1/native/:operation');
function classifyTransport(e){
  if(e?.name==='TimeoutError'||e?.code==='ABORT_ERR'||e?.code==='ETIMEDOUT')return 'GATEWAY_TIMEOUT';
  if(['ECONNREFUSED','ECONNRESET','EHOSTUNREACH','ENETUNREACH','ENOTFOUND','EAI_AGAIN'].includes(e?.code))return 'GATEWAY_NETWORK';
  if(/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|DEPTH_ZERO/.test(e?.code??''))return 'GATEWAY_TLS';
  return 'GATEWAY_TRANSPORT';
}
async function call(path,{method='GET',body,contentType='application/json',auth=true,expect=200,raw=false}={}){
  // No arbitrary routes, redirects, proxy, fallback CA or auto retries.
  const allowedGet=/^\/(?:api\/v1\/(?:health|setup\/status|auth\/session|admin\/connections|capabilities|parts(?:\/[1-9]\d{0,17})?|categories|parameters|locations|stock|native\/qa203-[a-f0-9-]+)|manifest\.webmanifest|sw\.js)?(?:\?.*)?$/;
  const allowedPost=/^\/api\/v1\/(?:auth\/(?:login|logout)|admin\/connections\/(?:inventree|ai)\/test|photo-intake\/recognize|native\/(?:prepare|qa203-[a-f0-9-]+\/(?:execute|stop)))$/;
  requireThat(method==='GET'?allowedGet.test(path):method==='POST'&&allowedPost.test(path),'UNAPPROVED_ROUTE');
  const native=path.startsWith('/api/v1/native/');
  requireThat(!native||options.write===true,'WRITE_NOT_AUTHORIZED');
  const payload=body===undefined?undefined:Buffer.isBuffer(body)?body:Buffer.from(JSON.stringify(body));
  const evidence={method,path:routeName(path),status:null,elapsedMs:null};
  active?.requests.push(evidence);const start=performance.now();
  let result;
  try{
    result=await new Promise((resolve,reject)=>{
      const req=request(new URL(path,origin),{method,ca,rejectUnauthorized:true,agent:false,minVersion:'TLSv1.2',signal:AbortSignal.timeout(65000),headers:{
        Accept:raw?'*/*':'application/json',Origin:origin,Connection:'close',...(payload?{'Content-Type':contentType,'Content-Length':payload.length}:{}),
        ...(auth&&session?{Cookie:session.cookie,'X-CSRF-Token':session.csrf}:{})
      }},res=>{
        const chunks=[];let size=0;res.on('data',chunk=>{size+=chunk.length;if(size>8*1024*1024){res.destroy(new Failure('RESPONSE_TOO_LARGE'));return}chunks.push(chunk)});
        res.on('error',reject);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,bytes:Buffer.concat(chunks)}));
      });req.on('error',reject);req.end(payload);
    });
  }catch(e){const code=e instanceof Failure?e.code:classifyTransport(e);evidence.code=code;throw new Failure(code)}
  finally{evidence.elapsedMs=Math.round(performance.now()-start)}
  evidence.status=result.status;
  let json;
  if(!raw){try{json=JSON.parse(result.bytes.toString('utf8'))}catch{throw new Failure('INVALID_GATEWAY_JSON')}}
  if(result.status!==expect){
    const code=stableCode(json?.code);
    evidence.code=code;
    if(typeof json?.correlationId==='string'&&/^[a-f0-9-]{36}$/i.test(json.correlationId))evidence.correlationId=json.correlationId;
    throw new Failure(code==='UNCLASSIFIED_ERROR'?'HTTP_'+result.status:code,result.status===503&&code==='UPSTREAM_NOT_CONFIGURED'?'BLOCKED':'FAIL');
  }
  return {...result,body:raw?result.bytes.toString('utf8'):json};
}
function validPage(x){requireThat(isObject(x)&&Array.isArray(x.items)&&Number.isSafeInteger(x.total)&&x.total>=x.items.length&&Number.isSafeInteger(x.offset)&&Number.isSafeInteger(x.limit)&&(x.nextOffset===null||Number.isSafeInteger(x.nextOffset)),'INVALID_PAGE');return x}
const page=async(p)=>validPage((await call(p)).body);
async function all(p){
  const out=[];let offset=0,total=null;
  for(let n=0;n<100;n++){
    const q=await page(p+(p.includes('?')?'&':'?')+'limit=100&offset='+offset);
    requireThat(q.offset===offset&&(total===null||q.total===total),'UNSTABLE_PAGINATION');total=q.total;out.push(...q.items);
    if(q.nextOffset===null){requireThat(out.length===total,'INCOMPLETE_PAGINATION');return out}
    requireThat(q.nextOffset>offset,'INVALID_PAGE');offset=q.nextOffset;
  }block('READ_LIMIT_EXCEEDED');
}
const decimal=x=>{requireThat(typeof x==='string'&&/^\d+(?:\.\d+)?$/.test(x)&&x.length<129,'INVALID_QUANTITY');const [a,b='']=x.split('.');return [a,b]};
function plus(a,b){const [i,f]=decimal(a),[j,g]=decimal(b),n=Math.max(f.length,g.length),s=(BigInt(i+f.padEnd(n,'0'))+BigInt(j+g.padEnd(n,'0'))).toString().padStart(n+1,'0');return n?s.slice(0,-n)+'.'+s.slice(-n):s}
const canonical=x=>{const [a,b]=decimal(x),i=a.replace(/^0+(?=\d)/,''),f=b.replace(/0+$/,'');return f?i+'.'+f:i};
function stockDistribution(rows,part){
  const map=new Map(),ids=new Set();
  for(const x of rows){requireThat(x.partId===part&&(x.locationId===null||safeId(x.locationId))&&Array.isArray(x.stockItemIds)&&x.stockItemIds.every(safeId)&&!map.has(x.locationId),'INVALID_STOCK_DTO');
    requireThat(x.stockItemIds.every(id=>!ids.has(id))&&new Set(x.stockItemIds).size===x.stockItemIds.length,'DUPLICATE_STOCK_ID');x.stockItemIds.forEach(id=>ids.add(id));map.set(x.locationId,{quantity:canonical(x.quantity),ids:[...x.stockItemIds].sort()})}
  return map;
}
// Real rendered label, not a 1px image or a text prompt pretending to be a photo.
const glyphs={Q:['01110','10001','10001','10001','10101','10010','01101'],A:['01110','10001','10001','11111','10001','10001','10001'],'2':['01110','10001','00001','00010','00100','01000','11111'],'0':['01110','10001','10011','10101','11001','10001','01110'],'3':['11110','00001','00001','01110','00001','00001','11110'],T:['11111','00100','00100','00100','00100','00100','00100'],Y:['10001','10001','01010','00100','00100','00100','00100'],P:['11110','10001','10001','11110','10000','10000','10000'],C:['01111','10000','10000','10000','10000','10000','01111'],S:['01111','10000','10000','01110','00001','00001','11110'],M:['10001','11011','10101','10101','10001','10001','10001'],N:['10001','11001','10101','10011','10001','10001','10001'],':':['00000','00100','00100','00000','00100','00100','00000'],' ':['00000','00000','00000','00000','00000','00000','00000']};
function labelPng(){
  const w=760,h=320,pixels=Buffer.alloc(w*h,255);
  const rect=(x,y,a,b)=>{for(let yy=y;yy<y+b;yy++)pixels.fill(0,yy*w+x,yy*w+x+a)};
  rect(16,16,w-32,3);rect(16,h-19,w-32,3);rect(16,16,3,h-32);rect(w-19,16,3,h-32);
  const text=(s,y,scale)=>{let x=40;for(const c of s){const g=glyphs[c];for(let j=0;j<7;j++)for(let i=0;i<5;i++)if(g[j][i]==='1')rect(x+i*scale,y+j*scale,scale,scale);x+=6*scale}};
  text('MPN: QA203',48,10);text('QTY: 3 PCS',188,10);
  const crc=buf=>{let v=0xffffffff;for(const b of buf){v^=b;for(let i=0;i<8;i++)v=(v>>>1)^((v&1)?0xedb88320:0)}return (v^0xffffffff)>>>0};
  const chunk=(type,data)=>{const a=Buffer.from(type),len=Buffer.alloc(4),c=Buffer.alloc(4);len.writeUInt32BE(data.length);c.writeUInt32BE(crc(Buffer.concat([a,data])));return Buffer.concat([len,a,data,c])};
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=0;
  const scan=Buffer.alloc((w+1)*h);for(let y=0;y<h;y++)pixels.copy(scan,y*(w+1)+1,y*w,(y+1)*w);
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(scan)),chunk('IEND',Buffer.alloc(0))]);
}
async function main(){
  const first=await lines.next();requireThat(!first.done,'INPUT_REQUIRED');options=JSON.parse(first.value.replace(/^\uFEFF/,''));
  await run('REAL-01-install',async()=>{
    if(process.platform!=='win32')block('WINDOWS_REQUIRED');
    const root=options.installDirectory;
    const manifest=JSON.parse(await readFile(join(root,'package-manifest.json'),'utf8').then(s=>s.replace(/^\uFEFF/,'')));
    const gateway=JSON.parse(await readFile(join(root,'app','gateway','package.json'),'utf8'));
    requireThat(manifest.architecture==='win-x64'&&manifest.node==='v'+process.versions.node&&/^OpenSSL 3\./.test(manifest.openssl)&&gateway.name==='smart-inventory-studio-gateway'&&/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(gateway.version),'INVALID_PACKAGE_MANIFEST');
    requireThat(process.arch==='x64'&&Number(process.versions.node.split('.')[0])===22&&Number(process.versions.node.split('.')[1])>=13,'UNSUPPORTED_RUNTIME');
    for(const f of ['runtime/node.exe','runtime/openssl/openssl.exe','app/gateway/src/server.mjs','app/web/dist/gateway-build.json','app/web/dist/index.html','app/web/dist/sw.js','app/web/dist/manifest.webmanifest'])requireThat((await stat(join(root,f))).isFile(),'PACKAGE_FILE_MISSING');
    return {packageVersion:gateway.version,runtimeVersion:process.versions.node,architecture:process.arch,osRelease:release(),packageManifestPresent:true};
  });
  await run('REAL-01-endpoint',async()=>{
    origin=originOf(options.gatewayUrl);const configured=(await readFile(join(options.dataDirectory,'gateway.endpoint.txt'),'utf8')).replace(/^\uFEFF/,'').trim();
    requireThat(originOf(configured)===origin,'INSTALLED_ENDPOINT_MISMATCH');return {matchesInstalledEndpoint:true};
  });
  await run('REAL-01-ca',async()=>{
    const bytes=await readFile(options.caCertificate);requireThat(bytes.length>0&&bytes.length<=65536,'INVALID_CA');
    const text=bytes.toString('utf8');if(text.includes('-----BEGIN'))requireThat((text.match(/-----BEGIN CERTIFICATE-----/g)??[]).length===1&&!text.includes('PRIVATE KEY'),'SINGLE_PUBLIC_CA_REQUIRED');
    const cert=new X509Certificate(bytes),expected=String(options.caSha256).replace(/:/g,'').toLowerCase();
    requireThat(/^[a-f0-9]{64}$/.test(expected)&&digest(cert.raw)===expected,'CA_FINGERPRINT_MISMATCH');
    requireThat(cert.ca&&cert.checkIssued(cert)&&cert.verify(cert.publicKey)&&Date.parse(cert.validFrom)<=Date.now()&&Date.parse(cert.validTo)>Date.now(),'INVALID_OR_EXPIRED_ROOT_CA');
    ca=cert.toString();return {rootFingerprintMatched:true,rootValid:true};
  });
  await run('REAL-01-tls-health',async()=>{
    const r=await call('/api/v1/health',{auth:false});
    requireThat(r.body.service==='smart-inventory-gateway'&&r.body.apiVersion===1&&r.body.status==='ok','INVALID_GATEWAY_HEALTH');healthy=true;
    return {tlsChainAndHostnameVerified:true,service:r.body.service,gatewayApiVersion:r.body.apiVersion,health:'ok'};
  },['REAL-01-endpoint','REAL-01-ca']);
  await run('REAL-01-pwa',async()=>{
    const home=await call('/',{raw:true,auth:false});requireThat(home.body.includes('<div id="root">')&&String(home.headers['content-security-policy']).includes("connect-src 'self'"),'INVALID_PWA_SHELL');
    const manifest=await call('/manifest.webmanifest',{raw:true,auth:false});requireThat(String(manifest.headers['content-type']).includes('manifest')&&isObject(JSON.parse(manifest.body)),'INVALID_PWA_MANIFEST');
    const worker=await call('/sw.js',{raw:true,auth:false});requireThat(worker.body.length>0,'INVALID_SERVICE_WORKER');
    return {shell:true,manifest:true,serviceWorker:true,sameOriginCsp:true};
  },['REAL-01-tls-health']);
  await run('REAL-02-auth',async()=>{
    const setup=await call('/api/v1/setup/status',{auth:false});if(setup.body.required===true)block('FIRST_RUN_SETUP_REQUIRED');
    requireThat(setup.body.required===false,'INVALID_SETUP_STATUS');
    await call('/api/v1/parts?limit=1',{auth:false,expect:401});
    requireThat(typeof options.password==='string'&&options.password.length>0&&options.password.length<=8192,'PASSWORD_REQUIRED');
    const login=await call('/api/v1/auth/login',{method:'POST',body:{password:options.password},auth:false});
    const cookie=login.headers['set-cookie']?.find(x=>x.startsWith('gateway_session='));
    requireThat(login.body.authenticated===true&&typeof login.body.csrfToken==='string'&&cookie&&/;\s*Secure(?:;|$)/i.test(cookie)&&/;\s*HttpOnly(?:;|$)/i.test(cookie),'INVALID_SESSION');
    session={cookie:cookie.split(';')[0],csrf:login.body.csrfToken};options.password=null;
    return {anonymousDenied:true,authenticated:true,secureSession:true};
  },['REAL-01-tls-health']);
  options.password=null;
  await run('REAL-02-config',async()=>{
    connections=(await call('/api/v1/admin/connections')).body;
    const c=connections.inventree;if(!c?.configured||!c.tokenConfigured)block('INVENTORY_NOT_CONFIGURED');
    requireThat(!Object.hasOwn(c,'token')&&!Object.hasOwn(connections.ai??{},'apiKey'),'SECRET_IN_RESPONSE');
    return {configured:true,tokenConfigured:true,transportMode:c.transportMode==='private-http'?'private-http':'https'};
  },['REAL-02-auth']);
  await run('REAL-02-version',async()=>{
    const result=(await call('/api/v1/admin/connections/inventree/test',{method:'POST',body:{}})).body;
    requireThat(result.verified==='inventory-read'&&result.writeEnabled===false&&result.capabilities?.read===true&&result.capabilities?.locations===true,'INVALID_INVENTORY_TEST');
    if(!result.inventoryVersion)block('EXACT_VERSION_DIAGNOSTIC_UNAVAILABLE');
    const v=result.inventoryVersion;requireThat(v.apiVersion===232&&v.softwareVersion==='0.16.7'||v.apiVersion===570&&v.softwareVersion==='1.7.4','UNSUPPORTED_INVENTORY_VERSION');invApi=v.apiVersion;
    if(options.expectedApiVersion)requireThat(invApi===options.expectedApiVersion,'INVENTORY_VERSION_MISMATCH');
    const caps=(await call('/api/v1/capabilities')).body;requireThat(caps.read===true&&caps.write===false,'READ_CAPABILITY_MISMATCH');
    return {apiVersion:invApi,softwareVersion:v.softwareVersion,schemaValidated:true,readVisibilityVerified:true,writeCapability:false};
  },['REAL-02-config']);
  await run('REAL-02-search',async()=>{
    const q=options.search??'';requireThat(typeof q==='string'&&q.length<=200,'INVALID_SEARCH');
    const result=await page('/api/v1/parts?limit=1&q='+encodeURIComponent(q));
    requireThat(result.items.every(x=>safeId(x.id)&&typeof x.name==='string'),'INVALID_PART_DTO');
    selectedPart=options.readPartId||result.items[0]?.id;
    return {queryCompleted:true,hasCandidate:result.items.length>0};
  },['REAL-02-config']);
  await run('REAL-02-detail',async()=>{
    if(!safeId(selectedPart))block('NO_PART_SELECTED');
    const p=(await call('/api/v1/parts/'+selectedPart)).body;
    requireThat(isObject(p)&&p.id===selectedPart&&Array.isArray(p.parameters),'INVALID_PART_DETAIL');
    // Detail DTO embeds the Part; distribution groups must reference the selected Part.
    const d=await all('/api/v1/stock?partId='+selectedPart);stockDistribution(d,selectedPart);
    return {detailRead:true,stockDistributionValidated:true};
  },['REAL-02-search']);
  await run('REAL-02-categories',async()=>{
    const c=await page('/api/v1/categories?limit=1'),p=await page('/api/v1/parameters?limit=1');
    requireThat(c.items.every(x=>safeId(x.id))&&p.items.every(x=>safeId(x.id)),'INVALID_CATALOG_DTO');return {categoriesRead:true,parameterTemplatesRead:true};
  },['REAL-02-config']);
  await run('REAL-02-locations',async()=>{
    const locs=await all('/api/v1/locations');
    requireThat(locs.every(x=>safeId(x.id)&&typeof x.structural==='boolean'),'INVALID_LOCATION_DTO');
    const leaves=locs.filter(x=>!x.structural&&!locs.some(y=>y.parentId===x.id));
    selectedLocation=options.readLocationId||leaves[0]?.id;
    if(!safeId(selectedLocation)||!leaves.some(x=>x.id===selectedLocation))block('NO_VALID_STORAGE_LEAF');
    const stock=await page('/api/v1/stock?locationId='+selectedLocation+'&limit=1');
    requireThat(stock.locationId===selectedLocation&&typeof stock.hasPositiveQuantity==='boolean','INVALID_LOCATION_STOCK');
    return {storageLeafRead:true,stockResponseValidated:true};
  },['REAL-02-config']);
  await run('REAL-03-config',async()=>{
    if(options.skipAI)block('AI_SKIPPED_BY_OPERATOR');
    if(!connections)connections=(await call('/api/v1/admin/connections')).body;
    const c=connections.ai;if(!c?.configured||!c.apiKeyConfigured||typeof c.model!=='string'||!c.model.trim())block('AI_NOT_CONFIGURED');
    requireThat(!Object.hasOwn(c,'apiKey'),'SECRET_IN_RESPONSE');
    return {configured:true,modelSha256:digest(c.model),transportMode:c.transportMode==='private-http'?'private-http':'https'};
  },['REAL-02-auth']);
  await run('REAL-03-text',async()=>{
    const a=(await call('/api/v1/admin/connections/ai/test',{method:'POST',body:{}})).body;
    requireThat(a.verified==='ai-text'&&a.writeEnabled===false&&a.photoVerified===false&&a.retrievalVerified===false,'INVALID_AI_TEXT_RESULT');
    return {textRoundTrip:true,writeEnabled:false};
  },['REAL-03-config']);
  let photo;
  await run('REAL-03-photo-dto',async()=>{
    const png=labelPng();
    if(options.syntheticLabelPath){try{await writeFile(options.syntheticLabelPath,png,{flag:'wx'})}catch{block('SYNTHETIC_LABEL_OUTPUT_UNAVAILABLE')}}
    const form=new FormData();form.append('photo',new File([png],'qa203-label.png',{type:'image/png'}));
    const req=new Request('https://gateway.invalid',{method:'POST',body:form});
    const a=(await call('/api/v1/photo-intake/recognize',{method:'POST',body:Buffer.from(await req.arrayBuffer()),contentType:req.headers.get('content-type')})).body;
    requireThat(a.requiresReview===true&&a.writeEnabled===false&&a.retrievalVerified===false&&isObject(a.evidence)&&isObject(a.evidence.draft)&&typeof a.evidence.rawText==='string'&&['package','bare','multiple','unknown'].includes(a.evidence.kind),'INVALID_AI_PHOTO_DTO');
    photo=a.evidence;return {syntheticLabelSha256:digest(png),draftReceived:true,requiresReview:true,writeEnabled:false,kind:photo.kind};
  },['REAL-03-config']);
  await run('REAL-03-photo-quality',async()=>{
    requireThat(photo.kind==='package'&&photo.rawText.toUpperCase().replace(/[^A-Z0-9]/g,'').includes('QA203')&&photo.quantity===3,'SYNTHETIC_LABEL_MISMATCH');
    return {expectedIdentityRecognized:true,expectedQuantityRecognized:true};
  },['REAL-03-photo-dto']);
  await run('REAL-02-disposable-write',async()=>{
    if(options.write!==true)block('EXPLICIT_DISPOSABLE_AUTHORIZATION_REQUIRED');
    if(['REAL-01-install','REAL-02-version','REAL-02-detail','REAL-02-locations','REAL-02-categories'].some(id=>!passed(id)))block('WRITE_PREREQUISITE_NOT_PASSED');
    const target=normalizeBase(options.disposableInventoryUrl);
    const current=(await call('/api/v1/admin/connections')).body.inventree;
    if(!current?.configured||normalizeBase(current.baseUrl)!==target)block('DISPOSABLE_TARGET_MISMATCH');
    const part=options.writePartId,location=options.writeLocationId,q=options.quantity;
    if(!safeId(part)||!safeId(location)||!Number.isSafeInteger(q)||q<1||q>100)block('EXPLICIT_TEST_PART_LOCATION_QUANTITY_REQUIRED');
    const before=stockDistribution(await all('/api/v1/stock?partId='+part),part);
    const id='qa203-'+randomUUID(),path='/api/v1/native/'+id;
    active.evidence={operationId:id,executeAttempted:false,journalState:'unconfirmed'};
    const p=(await call('/api/v1/native/prepare',{method:'POST',expect:201,body:{mode:'disposable',disposableConfirmed:true,input:{id,kind:'receive-existing-part',payload:{partId:part,locationId:location,quantity:q}}}})).body;
    // Do not approve a different target, version, part, location or quantity.
    const candidate=p.preparation?.prepared?.value?.candidate,scope=p.preparation?.scope;
    if(p.id!==id||p.mode!=='disposable'||p.executionAllowed!==false||scope!=='disposable:'+target||p.preparation?.input?.kind!=='receive-existing-part'||p.preparation.input.payload.partId!==part||p.preparation.input.payload.locationId!==location||p.preparation.input.payload.quantity!==q||(p.preparation.target?.apiVersion??570)!==invApi||!/^[a-f0-9]{64}$/.test(p.preparationSha256??'')){
      await call(path+'/stop',{method:'POST',body:{}}).catch(()=>{});block('REVIEW_BINDING_MISMATCH');
    }
    const challenge='WRITE '+id;
    const clean=x=>typeof x==='string'?x.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,160):'';
    output({type:'review',challenge,partId:part,partName:clean(candidate?.part?.name),partIpn:clean(candidate?.part?.ipn),locationId:location,locationPath:clean(candidate?.paths?.[location]?.map(x=>x.name).join(' / ')),quantity:q,operationId:id,inventoryOrigin:target,apiVersion:invApi});
    const answer=await lines.next();
    let approval;try{approval=answer.done?null:JSON.parse(answer.value)}catch{approval=null}
    if(approval?.confirmation!==challenge){
      const stopped=(await call(path+'/stop',{method:'POST',body:{}})).body;
      requireThat(stopped.state==='cancelled','UNSENT_STOP_NOT_CONFIRMED');active.evidence={operationId:id,journalState:'cancelled',executeAttempted:false};block('OPERATOR_DECLINED_WRITE');
    }
    active.evidence={operationId:id,executeAttempted:true,journalState:'unknown',neverRetry:true};operationAttempted=true;
    const a={preparationSha256:p.preparationSha256,disposableConfirmed:true,visibilityConfirmed:true,exclusiveConfirmed:true,identityAndPhysicalConfirmed:true,sourceAndMappingConfirmed:true,writeAuthorized:true};
    let executed;
    try{executed=(await call(path+'/execute',{method:'POST',body:{approval:a,disposableConfirmed:true}})).body}catch(e){
      // A transport failure may conceal a committed write. Only read the journal.
      try{const status=(await call(path)).body;active.evidence.journalState=knownState(status.state)}catch{}
      throw new Failure('WRITE_RESULT_UNCERTAIN');
    }
    active.evidence.journalState=knownState(executed.state);
    requireThat(executed.state==='verified'&&executed.result?.status==='verified','WRITE_NOT_VERIFIED');
    const journal=(await call(path)).body;
    requireThat(journal.state==='verified'&&typeof journal.ackBinding==='string'&&safeId(journal.ack?.stockId),'JOURNAL_NOT_VERIFIED');
    const after=stockDistribution(await all('/api/v1/stock?partId='+part),part),old=before.get(location)??{quantity:'0',ids:[]},fresh=after.get(location);
    requireThat(fresh&&fresh.quantity===canonical(plus(old.quantity,String(q)))&&fresh.ids.length===old.ids.length+1&&old.ids.every(i=>fresh.ids.includes(i))&&fresh.ids.includes(journal.ack.stockId)&&!old.ids.includes(journal.ack.stockId),'RECEIPT_READBACK_MISMATCH');
    for(const [loc,value] of before)if(loc!==location)requireThat(JSON.stringify(after.get(loc))===JSON.stringify(value),'UNRELATED_STOCK_CHANGED');
    for(const loc of after.keys())requireThat(loc===location||before.has(loc),'UNRELATED_STOCK_CHANGED');
    return {operationId:id,journalState:'verified',quantityAdded:q,exactIdentityReadback:true,otherDistributionsUnchanged:true,cleanup:'operator-disposes-test-instance'};
  },['REAL-02-auth']);
}
try{await main()}catch{if(active)mark(active.caseId,'FAIL','LOCAL_CHECK_ERROR')}
finally{
  await run('REAL-02-logout',async()=>{
    if(!session)block('NO_AUTHENTICATED_SESSION');
    const r=await call('/api/v1/auth/logout',{method:'POST',body:{}});requireThat(r.body.authenticated===false,'LOGOUT_NOT_CONFIRMED');
    await call('/api/v1/parts?limit=1',{expect:401});session=null;return {sessionRevoked:true};
  });
  if(options?.write!==true&&report.cases.find(c=>c.caseId==='REAL-02-disposable-write').status==='NOT RUN')mark('REAL-02-disposable-write','BLOCKED','EXPLICIT_DISPOSABLE_AUTHORIZATION_REQUIRED');
  report.finishedAt=new Date().toISOString();
  report.summary=Object.fromEntries(['PASS','FAIL','BLOCKED','NOT RUN'].map(s=>[s,report.cases.filter(c=>c.status===s).length]));
  report.exitCode=report.cases.some(c=>c.status==='FAIL')?1:report.cases.some(c=>c.required&&c.status!=='PASS')||options?.write===true&&!passed('REAL-02-disposable-write')?2:0;
  report.inventoryMutationAttempted=operationAttempted;
  output({type:'report',report});input.close();process.stdin.destroy();
}
