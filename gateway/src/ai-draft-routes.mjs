import {readFile} from 'node:fs/promises';
import {validateCatalog} from '../../dist/catalog.js';
import {createUpstreamClient} from './upstream-client.mjs';
import {PhotoIntakeProvider,normalizeCodes} from '../../dist/photo-intake.js';
import {OpenAIEnrichmentProvider} from '../../dist/ai-enrichment-provider.js';
import {matchPhotoInventory} from '../../dist/photo-inventory-match.js';
import {InvenTreeReadAdapter} from '../../dist/inventory-provider.js';
import {InvenTreeCatalogReadAdapter} from '../../dist/inventree-catalog-read.js';
import {nativeApiVersion} from '../../dist/native-api-version.js';
import {adapterBridge,InventoryReadError} from './inventory-read-routes.mjs';

const MAX_PHOTO_BYTES=8*1024*1024;
export const MAX_MULTIPART_BYTES=MAX_PHOTO_BYTES+64*1024;
export const MAX_ENRICHMENT_BYTES=64*1024;
export class AiRouteError extends Error{
  constructor(status,code,message){super(message);this.status=status;this.code=code}
}
const invalid=()=>new AiRouteError(400,'INVALID_AI_INPUT','Invalid AI draft input');
const tooLarge=()=>new AiRouteError(413,'BODY_TOO_LARGE','AI request body exceeds its limit');
const badType=()=>new AiRouteError(415,'UNSUPPORTED_MEDIA_TYPE','Unsupported photo or request media type');
const badResponse=()=>new AiRouteError(502,'AI_INVALID_RESPONSE','AI response could not be validated');
const interrupted=signal=>signal.reason?.name==='TimeoutError'?new AiRouteError(504,'AI_TIMEOUT','AI request timed out'):new AiRouteError(408,'AI_CANCELLED','AI request cancelled');
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const boundedText=(value,max)=>typeof value==='string'&&value.trim().length>0&&value.length<=max;
export const isAiDraftPath=path=>path==='/api/v1/photo-intake/recognize'||path==='/api/v1/enrichment/suggest'||path==='/api/v1/photo-intake/match';

export async function readBoundedAiBody(req,maxBytes,signal){
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1)throw invalid();
  const declared=req.headers['content-length'];
  if(declared!==undefined&&(!/^\d+$/.test(String(declared))||Number(declared)>maxBytes))throw tooLarge();
  if(signal?.aborted)throw interrupted(signal);
  const chunks=[];let size=0;
  // IncomingMessage is a bounded server request stream, not a local file or URL.
  for await(const chunk of req){
    if(signal?.aborted)throw interrupted(signal);
    size+=chunk.length;
    if(size>maxBytes)throw tooLarge();
    chunks.push(chunk);
  }
  if(signal?.aborted)throw interrupted(signal);
  return Buffer.concat(chunks,size);
}
function imageSignature(buffer,type){
  if(type==='image/jpeg')return buffer.length>=4&&buffer[0]===0xff&&buffer[1]===0xd8&&buffer[2]===0xff;
  if(type==='image/png')return buffer.length>=8&&buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if(type==='image/webp')return buffer.length>=12&&buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP';
  return false;
}
export async function parsePhotoMultipart(body,contentType,signal){
  if(!Buffer.isBuffer(body)||body.length>MAX_MULTIPART_BYTES)throw tooLarge();
  if(typeof contentType!=='string'||contentType.length>256||!/^\s*multipart\/form-data\s*;/i.test(contentType))throw badType();
  if(signal?.aborted)throw interrupted(signal);
  let form;
  try{form=await new Request('https://gateway.invalid/photo',{method:'POST',headers:{'Content-Type':contentType},body}).formData()}catch{throw invalid()}
  if(signal?.aborted)throw interrupted(signal);
  const entries=[...form.entries()];
  if(entries.length<1||entries.length>2||entries.some(([key])=>key!=='photo'&&key!=='codes')||form.getAll('photo').length!==1||form.getAll('codes').length>1)throw invalid();
  const file=form.get('photo');
  if(typeof file==='string'||!file||typeof file.arrayBuffer!=='function')throw invalid();
  if(file.size<1||file.size>MAX_PHOTO_BYTES)throw tooLarge();
  if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw badType();
  const bytes=Buffer.from(await file.arrayBuffer());
  if(!imageSignature(bytes,file.type))throw badType();
  let codes=[];
  if(form.has('codes')){
    const raw=form.get('codes');
    if(typeof raw!=='string'||raw.length>16384)throw invalid();
    try{const parsed=JSON.parse(raw);if(!Array.isArray(parsed)||parsed.length>32||parsed.some(v=>!object(v)||!boundedText(v.format,64)||!boundedText(v.raw,2048)||Object.keys(v).some(k=>!['format','raw'].includes(k))))throw invalid();codes=normalizeCodes(parsed)}catch{throw invalid()}
  }
  if(signal?.aborted)throw interrupted(signal);
  return {imageDataUrl:'data:'+file.type+';base64,'+bytes.toString('base64'),codes};
}
function aiFetch(baseUrl,transport,active){
  const base=new URL(baseUrl.endsWith('/')?baseUrl:baseUrl+'/');
  if(!['https:','http:'].includes(base.protocol)||base.username||base.password||base.search||base.hash||typeof transport?.request!=='function')throw invalid();
  const endpoint=new URL('chat/completions',base);
  let failure=null,calls=0;
  const remember=error=>{failure??=error;return error};
  return {base:base.href,fetch:async(input,init={})=>{
    if(++calls!==1||new URL(input).href!==endpoint.href||init.method!=='POST'||typeof init.body!=='string')throw remember(badResponse());
    const signal=init.signal?AbortSignal.any([active,init.signal]):active;
    let response;
    try{if(signal.aborted)throw interrupted(signal);response=await transport.request('chat/completions',{method:'POST',body:init.body,signal});if(signal.aborted)throw interrupted(signal)}
    catch(error){
      if(signal.aborted)throw remember(interrupted(signal));
      if(error instanceof AiRouteError)throw remember(error);
      if(error?.code==='UPSTREAM_TIMEOUT')throw remember(new AiRouteError(504,'AI_TIMEOUT','AI request timed out'));
      if(error?.code==='UPSTREAM_CANCELLED')throw remember(new AiRouteError(408,'AI_CANCELLED','AI request cancelled'));
      throw remember(new AiRouteError(502,'AI_UNAVAILABLE','AI service is unavailable'));
    }
    if(!(response instanceof Response))throw remember(badResponse());
    if(!response.ok)throw remember(response.status===401||response.status===403?new AiRouteError(403,'AI_PERMISSION_DENIED','AI credentials lack required access'):response.status===429?new AiRouteError(503,'AI_RATE_LIMITED','AI service is rate limited'):new AiRouteError(502,'AI_HTTP_ERROR','AI service request failed'));
    return response;
  },assertComplete(){if(failure)throw failure}};
}
function enrichmentInput(body,catalog){
  if(!object(body)||Object.keys(body).some(k=>!['name','category','manufacturer','mpn','supplier','sku','known','allowedKeys','sourceUrls'].includes(k))||!boundedText(body.name,4000)||!boundedText(body.category,128)||!object(body.known)||!Array.isArray(body.allowedKeys)||!body.allowedKeys.length||body.allowedKeys.length>100)throw invalid();
  const category=catalog.categories.find(c=>c.key===body.category);
  if(!category)throw invalid();
  // No link suggestions from an unverified retrieval provider. Only catalog scalar fields.
  const allowed=new Set(category.parameters);
  if(new Set(body.allowedKeys).size!==body.allowedKeys.length||body.allowedKeys.some(k=>typeof k!=='string'||!allowed.has(k))||Object.keys(body.known).some(k=>!allowed.has(k)))throw invalid();
  for(const [k,v] of Object.entries(body.known))if(v!==null&&(typeof v!=='string'||v.length>4000))throw invalid();
  for(const key of ['manufacturer','mpn','supplier','sku'])if(body[key]!==undefined&&!boundedText(body[key],4000))throw invalid();
  if(!(body.manufacturer&&body.mpn||body.supplier&&body.sku))throw invalid();
  const urls=body.sourceUrls??[];
  if(!Array.isArray(urls)||urls.length>20||urls.some(s=>{try{const u=new URL(s);return !boundedText(s,4000)||u.protocol!=='https:'||!!u.username||!!u.password}catch{return true}}))throw invalid();
  // Core omits partId from the remote context; no stock or internal inventory identifiers.
  return {partId:'draft',name:body.name,category:body.category,manufacturer:body.manufacturer,mpn:body.mpn,supplier:body.supplier,sku:body.sku,
    known:body.known,allowedKeys:body.allowedKeys,sourceUrls:urls};
}

/** Draft-only API logic. No inventory adapters, writes, external URL fetches or persistence.
 * Server auth and real transport registration follow #171; injected transport is tested here.
 */
export async function runAiDraftRoute({path,body,contentType,catalog,baseUrl,model,transport,signal}){
  if(!isAiDraftPath(path))return null;
  if(!boundedText(model,256)||!catalog?.categories)throw invalid();
  const deadline=AbortSignal.timeout(60000),active=signal?AbortSignal.any([signal,deadline]):deadline;
  const bridge=aiFetch(baseUrl,transport,active);
  const placeholder='server-owned';
  try{
    if(path==='/api/v1/photo-intake/recognize'){
      const photo=await parsePhotoMultipart(body,contentType,active);
      const provider=new PhotoIntakeProvider(bridge.base,placeholder,model,bridge.fetch);
      const evidence=await provider.extract(photo.imageDataUrl,catalog,photo.codes,active);
      bridge.assertComplete();
      return {evidence,requiresReview:true,retrievalSupported:false,retrievalVerified:false,writeEnabled:false};
    }
    if(!Buffer.isBuffer(body)||body.length>MAX_ENRICHMENT_BYTES)throw tooLarge();
    if(typeof contentType!=='string'||contentType.split(';')[0].trim().toLowerCase()!=='application/json')throw badType();
    let raw;try{raw=JSON.parse(body.toString('utf8'))}catch{throw invalid()}
    const input=enrichmentInput(raw,catalog);
    const provider=new OpenAIEnrichmentProvider(bridge.base,placeholder,model,bridge.fetch);
    const result=await provider.enrich(input,active);
    bridge.assertComplete();
    if(result.suggestions.some(s=>!input.allowedKeys.includes(s.key)))throw badResponse();
    // Chat Completions alone does not prove retrieval or source locators. Do not expose
    // model-generated citations or links as evidence. Retain only explicitly unverified drafts.
    const suggestions=result.suggestions.filter(s=>s.value!==null&&!input.known[s.key]&&!/https?:\/\//i.test(s.value)).map(s=>({key:s.key,value:s.value,evidence:[],sourceStatus:'unverified'}));
    return {suggestions,requiresReview:true,retrievalSupported:false,retrievalVerified:false,writeEnabled:false,
      limitation:'This provider has no independently verified source retrieval capability. Suggestions are unverified drafts; no source links are returned.'};
  }catch(error){
    bridge.assertComplete();
    if(error instanceof AiRouteError)throw error;
    if(active.aborted)throw interrupted(active);
    throw badResponse();
  }
}


/** Only reviewed identity fields enter the read-only inventory match. No AI call or write. */
export async function matchInventoryDraft({body,contentType,catalog,baseUrl,transport,signal}){
  if(!Buffer.isBuffer(body)||body.length>MAX_ENRICHMENT_BYTES)throw tooLarge();
  if(typeof contentType!=='string'||contentType.split(';')[0].trim().toLowerCase()!=='application/json')throw badType();
  let raw;try{raw=JSON.parse(body.toString('utf8'))}catch{throw invalid()}
  const keys=['name','manufacturer','mpn','supplier','sku','category'];
  if(!object(raw)||Object.keys(raw).some(k=>!keys.includes(k)))throw invalid();
  const draft={};
  for(const k of keys){const v=raw[k]??null;if(v!==null&&!boundedText(v,k==='category'?128:4000))throw invalid();draft[k]=v}
  if(draft.category!==null&&!catalog.categories.some(c=>c.key===draft.category))throw invalid();
  const deadline=AbortSignal.timeout(20000),active=signal?AbortSignal.any([signal,deadline]):deadline;
  const bridge=adapterBridge(baseUrl,transport,active);
  const request=bridge.fetchAdapter,token='server-owned';
  const norm=v=>v.normalize('NFKC').trim().toLowerCase();
  try{
    if(active.aborted)throw interrupted(active);
    if(!(draft.manufacturer&&draft.mpn||draft.supplier&&draft.sku))return {result:{decision:'insufficient',ids:[]},parts:[],categoryId:null,categoryStatus:'not-requested',requiresReview:true,writeEnabled:false};
    const version=await request(new URL('api/',bridge.base),{method:'GET'});
    nativeApiVersion(await version.json());
    const result=await matchPhotoInventory(bridge.base,token,request,draft);
    const all=await new InvenTreeReadAdapter(bridge.base,token,request).searchParts('');
    const ids=new Set(result.ids);
    const candidates=all.filter(p=>ids.has(p.id)||[draft.sku,draft.mpn].some(v=>v&&p.ipn&&norm(v)===norm(p.ipn))||result.decision==='new'&&draft.name&&norm(p.name)===norm(draft.name));
    if(result.ids.some(id=>!candidates.some(p=>p.id===id))||candidates.length>100)throw badResponse();
    const effective=candidates.some(p=>!ids.has(p.id))?{decision:result.decision==='conflict'?'conflict':'candidate',ids:candidates.map(p=>p.id)}:result;
    // Identity verification must have completed without any suppressed failure.
    bridge.assertComplete();
    let categoryId=null,categoryStatus='not-requested';
    if(effective.decision==='new'&&draft.category){
      // Classification is optional and separate from the verified identity decision.
      // A missing catalog capability or failed optional read never selects a category.
      const classification=adapterBridge(baseUrl,transport,active);
      try{
        const cats=await (await InvenTreeCatalogReadAdapter.open(classification.base,token,classification.fetchAdapter)).getCategories();
        classification.assertComplete();
        const label=catalog.categories.find(c=>c.key===draft.category)?.labelZh;
        const possible=cats.filter(c=>label&&norm(c.name)===norm(label)&&!cats.some(x=>x.parentId===c.id));
        if(possible.length===1){categoryId=possible[0].id;categoryStatus='mapped'}
        else categoryStatus='unmapped';
      }catch{categoryId=null;categoryStatus='unavailable'}
    }
    if(active.aborted)throw interrupted(active);
    return {result:effective,parts:candidates,categoryId,categoryStatus,requiresReview:true,writeEnabled:false};
  }catch(error){
    bridge.assertComplete();
    if(error instanceof InventoryReadError||error instanceof AiRouteError)throw error;
    if(active.aborted)throw interrupted(active);
    throw new AiRouteError(502,'INVENTORY_MATCH_FAILED','Inventory identity could not be verified; do not treat it as a new part');
  }
}

export async function handleAiDraftRequest(req,res,{url,store,requireSession,send,requestId}){
  if(!isAiDraftPath(url.pathname))return false;
  const controller=new AbortController();
  const close=()=>{if(!res.writableEnded)controller.abort()};
  res.once('close',close);
  try{
    requireSession(req,store,true);
    if(req.method!=='POST')throw new AiRouteError(405,'METHOD_NOT_ALLOWED','AI drafts require POST');
    if(url.search||url.hash)throw invalid();
    const matching=url.pathname==='/api/v1/photo-intake/match';
    const provider=matching?'inventree':'ai';
    const connection=store.connection(provider);
    if(!connection)throw new AiRouteError(503,matching?'UPSTREAM_NOT_CONFIGURED':'AI_NOT_CONFIGURED','Required upstream connection is not configured');
    const transport=createUpstreamClient(provider,connection,{timeoutMs:matching?20000:60000,...(matching?{}:{maxResponseBytes:512*1024})});
    const catalog=validateCatalog(JSON.parse(await readFile(new URL('../../catalog/electronic-parts.json',import.meta.url),'utf8')));
    const body=await readBoundedAiBody(req,url.pathname==='/api/v1/photo-intake/recognize'?MAX_MULTIPART_BYTES:MAX_ENRICHMENT_BYTES,controller.signal);
    const args={path:url.pathname,body,contentType:req.headers['content-type'],catalog,baseUrl:connection.baseUrl,model:connection.model,transport,signal:controller.signal};
    const result=matching?await matchInventoryDraft(args):await runAiDraftRoute(args);
    if(!res.destroyed)send(res,200,result);
  }catch(error){
    const authMessages={AUTH_REQUIRED:[401,'Administrator authentication required'],ORIGIN_REJECTED:[403,'Same-origin request required'],CSRF_REJECTED:[403,'Invalid CSRF token']};
    const auth=Object.hasOwn(authMessages,error?.code)?authMessages[error.code]:null;
    const mapped=error instanceof AiRouteError||error instanceof InventoryReadError?error:auth?new AiRouteError(auth[0],error.code,auth[1]):new AiRouteError(502,'AI_UNAVAILABLE','AI draft service is unavailable');
    if(!res.destroyed&&!res.headersSent)send(res,mapped.status,{code:mapped.code,message:mapped.message,correlationId:requestId});
  }finally{res.off('close',close)}
  return true;
}
