import {lookup as dnsLookup} from 'node:dns/promises';
import {request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {BlockList,isIP} from 'node:net';
import {isPrivateOrLoopbackAddress} from './network-address.mjs';
import {authorizedNativeBase,assertProductionStockMerge} from '../../dist/native-production-authorization.js';

const MAX_BYTES=16*1024*1024;
const prohibitedV4=new BlockList(),prohibitedV6=new BlockList();
for(const [ip,bits] of [['0.0.0.0',8],['169.254.0.0',16],['100.64.0.0',10],['192.0.0.0',24],['168.63.129.16',32],['198.18.0.0',15],['224.0.0.0',4],['240.0.0.0',4]])prohibitedV4.addSubnet(ip,bits,'ipv4');
for(const [ip,bits] of [['::',128],['::ffff:0:0',96],['fe80::',10],['fd00:ec2::254',128],['ff00::',8],['64:ff9b::',96],['2002::',16],['2001::',32]])prohibitedV6.addSubnet(ip,bits,'ipv6');

export class UpstreamError extends Error {
  constructor(code,message){super(message);this.name='UpstreamError';this.code=code}
}
const failure=(code,message)=>new UpstreamError(code,message);
const blocked=()=>failure('UPSTREAM_POLICY','Upstream destination or operation is not permitted');
const hostname=url=>url.hostname.replace(/^\[|\]$/g,'');

export function normalizeUpstreamBase(value,allowInsecureHttpOnPrivateNetwork=false){
  if(typeof value!=='string'||value.length>2048||!value.trim()||typeof allowInsecureHttpOnPrivateNetwork!=='boolean')throw blocked();
  let url;
  try{url=new URL(value)}catch{throw blocked()}
  if(url.username||url.password||url.search||url.hash||!['https:','http:'].includes(url.protocol))throw blocked();
  if(url.protocol==='http:'&&!allowInsecureHttpOnPrivateNetwork)throw blocked();
  if(/%|\\/.test(url.pathname))throw blocked();
  const host=hostname(url);
  if(isIP(host)&&!allowedAddress(host,url.protocol==='http:'))throw blocked();
  url.pathname=url.pathname.replace(/\/+$/,'')+'/';
  return url.href;
}

function allowedAddress(address,privateOnly){
  const family=isIP(address);
  if(!family||(family===4?prohibitedV4:prohibitedV6).check(address,family===4?'ipv4':'ipv6'))return false;
  if(isPrivateOrLoopbackAddress(address))return true;
  if(privateOnly)return false;
  // Only global-unicast IPv6 outside the excluded transition ranges.
  return family===4||/^[23]/i.test(address);
}

export function verifyPeerAddress(peer,pinned,privateOnly){
  if(typeof peer!=='string'||!pinned||typeof pinned.address!=='string')return false;
  if(!allowedAddress(peer,privateOnly))return false;
  return peer.toLowerCase()===pinned.address.toLowerCase();
}

function active(signal){
  if(signal.aborted)throw failure(signal.reason?.name==='TimeoutError'?'UPSTREAM_TIMEOUT':'UPSTREAM_CANCELLED','Upstream request interrupted');
}
async function abortable(pending,signal){
  active(signal);
  let onAbort;
  try{return await Promise.race([pending,new Promise((_,reject)=>{
    onAbort=()=>{try{active(signal)}catch(e){reject(e)}};
    signal.addEventListener('abort',onAbort,{once:true});
    if(signal.aborted)onAbort();
  })])}finally{signal.removeEventListener('abort',onAbort)}
}
async function resolvePinned(url,resolve,signal){
  active(signal);
  const host=hostname(url),family=isIP(host);
  let answers;
  try{answers=family?[{address:host,family}]:await abortable(resolve(host,{all:true,verbatim:true}),signal)}
  catch(e){active(signal);throw failure('UPSTREAM_DNS','Upstream name resolution failed')}
  if(!Array.isArray(answers)||!answers.length||answers.length>64||answers.some(a=>!a||isIP(a.address)!==a.family||!allowedAddress(a.address,url.protocol==='http:')))throw blocked();
  // Never mix private and public destinations for one configured host.
  if(answers.some(a=>isPrivateOrLoopbackAddress(a.address)!==isPrivateOrLoopbackAddress(answers[0].address)))throw blocked();
  return answers[0];
}

const inventoryPaths=/^api\/(?:schema\/|user\/(?:me\/|roles\/)?|part\/(?:[1-9]\d{0,17}\/|category\/(?:parameters\/)?|parameter\/(?:template\/)?)?|parameter\/(?:template\/)?|company\/(?:[1-9]\d{0,17}\/|part\/(?:manufacturer\/)?)?|attachment\/|stock\/(?:location\/(?:[1-9]\d{0,17}\/(?:metadata\/)?)?|[1-9]\d{0,17}\/)?|metadata\/(?:stocklocation|stock\.stocklocation)\/[1-9]\d{0,17}\/)?$/;
// Native operations are a separate server-only capability; ordinary reads remain GET-only.
const nativeDetail=/^api\/(?:(?:part\/category|(?:part\/)?parameter\/template)\/[1-9]\d{0,17}\/|stock\/(?:test\/|[1-9]\d{0,17}\/metadata\/)|metadata\/stockitem\/[1-9]\d{0,17}\/|note\/)$/;
const nativePost=/^api\/(?:part\/|part\/category\/(?:parameters\/)?|(?:part\/)?parameter\/(?:template\/)?|company\/(?:|part\/(?:manufacturer\/)?)|attachment\/|stock\/(?:location\/|transfer\/|merge\/)?)$/;
const nativePatch=/^api\/(?:(?:part\/)?parameter\/[1-9]\d{0,17}\/|part\/category\/[1-9]\d{0,17}\/|stock\/location\/[1-9]\d{0,17}\/(?:metadata\/)?|metadata\/stocklocation\/[1-9]\d{0,17}\/)$/;
const nativeDelete=/^api\/stock\/location\/[1-9]\d{0,17}\/$/;
function allowedNative(method,path){
  return method==='GET'?(inventoryPaths.test(path)||nativeDetail.test(path)):method==='POST'?nativePost.test(path):method==='PATCH'?nativePatch.test(path):method==='DELETE'?nativeDelete.test(path):false;
}
function endpoint(base,provider,fixedPath,method,query,native=false){
  if(typeof fixedPath!=='string')throw blocked();
  const path=fixedPath.replace(/^\//,'');
  if(provider==='inventree'?(native?!allowedNative(method,path):method!=='GET'||!inventoryPaths.test(path)):(method!=='POST'||path!=='chat/completions'))throw blocked();
  if(native&&method!=='GET'&&query!==undefined&&[...(query instanceof URLSearchParams?query:Object.entries(query))].length)throw blocked();
  const url=new URL(path,base);
  if(query!==undefined){
    if(!(query instanceof URLSearchParams)&&(!query||typeof query!=='object'||Array.isArray(query)))throw blocked();
    const pairs=query instanceof URLSearchParams?[...query]:Object.entries(query);
    if(pairs.length>64||pairs.some(([k,v])=>typeof k!=='string'||!/^[a-zA-Z0-9_]+$/.test(k)||typeof v!=='string'||v.length>4096))throw blocked();
    for(const [k,v] of pairs)url.searchParams.append(k,v);
  }
  if(url.href.length>8192)throw blocked();
  return url;
}

/**
 * Server-only, read-only Inventory / draft-only AI transport.
 * Per request: resolve every answer, validate, pin one address and disable socket reuse/redirects.
 * Returns a bounded Response; non-2xx is preserved for the caller, never converted into empty data.
 * The resolver seam is for synthetic tests only; never supplied by a browser.
 */
export function createUpstreamClient(provider,connection,options={}){
  return createClient(provider,connection,options,false);
}
// This factory must only be used by the authoritative native workflow, never a browser proxy.
// Production requires the existing unforgeable reviewed target; HTTP production is still prohibited.
export function createNativeOperationClient(connection,{disposableConfirmed=false,productionTarget}={},options={}){
  if(!connection||(productionTarget?disposableConfirmed!==false:disposableConfirmed!==true))throw blocked();
  const base=normalizeUpstreamBase(connection.baseUrl,connection.allowInsecureHttpOnPrivateNetwork??false);
  if(productionTarget&&base.startsWith('http://')&&(!productionTarget.allowPrivateHttp||connection.allowInsecureHttpOnPrivateNetwork!==true))throw blocked();
  try{authorizedNativeBase(base,productionTarget)}catch{throw blocked()}
  const client=createClient('inventree',connection,options,true);
  return Object.freeze({async request(fixedPath,init){
    if(init?.method==='POST'&&fixedPath.replace(/^\//,'')==='api/stock/merge/'){
      try{assertProductionStockMerge(productionTarget)}catch{throw blocked()}
    }
    return client.request(fixedPath,init);
  }});
}
function createClient(provider,connection,{resolve=dnsLookup,timeoutMs=20000,maxResponseBytes=MAX_BYTES}={},native=false){
  if(!['inventree','ai'].includes(provider)||!connection||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000||
      !Number.isInteger(maxResponseBytes)||maxResponseBytes<1||maxResponseBytes>MAX_BYTES)throw blocked();
  const base=normalizeUpstreamBase(connection.baseUrl,connection.allowInsecureHttpOnPrivateNetwork??false);
  const secret=provider==='inventree'?connection.token:connection.apiKey;
  if(typeof secret!=='string'||!secret.trim()||secret.length>8192||!/^[\x21-\x7e]+$/.test(secret))throw blocked();
  return Object.freeze({async request(fixedPath,{method='GET',query,signal,body}={}){
    const url=endpoint(base,provider,fixedPath,method,query,native);
    if(provider==='inventree'&&(!native||method==='GET'||method==='DELETE')&&body!==undefined)throw blocked();
    if(native&&method!=='GET'&&method!=='DELETE'){
      if(typeof body!=='string'||Buffer.byteLength(body)>1024*1024)throw blocked();
      let value;try{value=JSON.parse(body)}catch{throw blocked()}
      if(!value||typeof value!=='object'||Array.isArray(value))throw blocked();
    }
    if(provider==='ai'&&(typeof body!=='string'||Buffer.byteLength(body)>MAX_BYTES))throw blocked();
    const deadline=AbortSignal.timeout(timeoutMs);
    const combined=signal?AbortSignal.any([signal,deadline]):deadline;
    const pinned=await resolvePinned(url,resolve,combined);
    active(combined);
    const secure=url.protocol==='https:',send=secure?httpsRequest:httpRequest;
    const headers={Accept:'application/json',Authorization:(provider==='inventree'?'Token ':'Bearer ')+secret};
    if(body!==undefined){headers['Content-Type']='application/json';headers['Content-Length']=Buffer.byteLength(body)}
    try{
      return await new Promise((resolveResponse,reject)=>{
        const req=send(url,{method,headers,agent:false,autoSelectFamily:false,signal:combined,
          ...(secure?{rejectUnauthorized:true,minVersion:'TLSv1.2'}:{}),
          lookup(_host,options,callback){
            if(options?.all)callback(null,[pinned]);else callback(null,pinned.address,pinned.family);
          }
        },res=>{
          const status=res.statusCode??502;
          if(status>=300&&status<400){res.destroy();reject(failure('UPSTREAM_REDIRECT','Upstream redirect refused'));return}
          const declared=Number(res.headers['content-length']);
          if(Number.isFinite(declared)&&declared>maxResponseBytes){res.destroy();reject(failure('UPSTREAM_RESPONSE_LIMIT','Upstream response exceeds limit'));return}
          const chunks=[];let size=0,exceeded=false;
          res.on('data',chunk=>{
            if(exceeded)return;
            size+=chunk.length;
            if(size>maxResponseBytes){exceeded=true;res.destroy();reject(failure('UPSTREAM_RESPONSE_LIMIT','Upstream response exceeds limit'));return}
            chunks.push(chunk);
          });
          res.on('error',reject);
          res.on('aborted',()=>{if(!exceeded)reject(failure('UPSTREAM_NETWORK','Upstream response interrupted'))});
          res.on('end',()=>{
            if(exceeded)return;
            try{
              const responseHeaders=new Headers();
              if(typeof res.headers['content-type']==='string')responseHeaders.set('content-type',res.headers['content-type']);
              resolveResponse(new Response([204,205,304].includes(status)?null:Buffer.concat(chunks),{status,headers:responseHeaders}));
            }catch{reject(failure('UPSTREAM_RESPONSE','Invalid upstream response'))}
          });
        });
        req.on('socket',socket=>{
          const verify=()=>{
            if(!verifyPeerAddress(socket.remoteAddress,pinned,!secure)){
              const error=blocked();
              req.destroy(error);
              reject(error);
            }
          };
          if(socket.connecting)socket.once('connect',verify);
          else verify();
        });
        req.on('error',reject);
        req.end(body);
      });
    }catch(error){
      active(combined);
      if(error instanceof UpstreamError)throw error;
      throw failure('UPSTREAM_NETWORK','Upstream request failed');
    }
  }});
}
