import {request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {lookup as dnsLookup} from 'node:dns/promises';
import {
  TRANSPORT_HTTPS,TRANSPORT_PRIVATE_HTTP,hostnameAddress,normalizeUpstreamBase,validateResolvedAddresses
} from './upstream-policy.mjs';
import {isPrivateOrLoopbackAddress} from './network-address.mjs';

const METHODS=new Set(['GET','POST','PUT','PATCH','DELETE','OPTIONS']);
const REQUEST_HEADERS=new Set(['accept','content-type']);
const DEFAULT_TIMEOUT=20000;
const DEFAULT_MAX_RESPONSE=4*1024*1024;
const MAX_REQUEST_BODY=16*1024*1024;

const MESSAGES={
  UPSTREAM_INVALID_REQUEST:'Upstream request rejected by Gateway policy',
  UPSTREAM_ADDRESS_REJECTED:'Upstream destination is not an approved private or loopback address',
  UPSTREAM_DNS_FAILED:'Upstream host name could not be resolved',
  UPSTREAM_UNREACHABLE:'Upstream service is unreachable',
  UPSTREAM_TLS_FAILED:'Upstream TLS certificate validation failed',
  UPSTREAM_TIMEOUT:'Upstream request timed out',
  UPSTREAM_CANCELLED:'Upstream request was cancelled',
  UPSTREAM_REDIRECT_REJECTED:'Upstream redirect rejected',
  UPSTREAM_RESPONSE_TOO_LARGE:'Upstream response exceeds the Gateway limit'
};

/** Sanitized upstream failure: fixed message, never URL, headers, body or credentials. */
export class UpstreamError extends Error {
  constructor(code) {super(MESSAGES[code]??MESSAGES.UPSTREAM_UNREACHABLE);this.name='UpstreamError';this.code=MESSAGES[code]?code:'UPSTREAM_UNREACHABLE'}
}

const fail=code=>{throw new UpstreamError(code)};

// Fixed, provider-defined relative paths only: no scheme, authority, traversal, encoding or query.
const SEGMENT=/^[A-Za-z0-9._~-]+$/;
function resolvePath(base,path) {
  if(typeof path!=='string'||!path||path.length>512||path.startsWith('/'))fail('UPSTREAM_INVALID_REQUEST');
  const segments=path.endsWith('/')?path.slice(0,-1).split('/'):path.split('/');
  if(segments.some(segment=>!SEGMENT.test(segment)||segment==='.'||segment==='..'))fail('UPSTREAM_INVALID_REQUEST');
  const url=new URL(path,base);
  if(url.origin!==base.origin||!url.pathname.startsWith(base.pathname))fail('UPSTREAM_INVALID_REQUEST');
  return url;
}

function applyQuery(url,query) {
  if(query===undefined)return;
  if(!query||typeof query!=='object'||Array.isArray(query))fail('UPSTREAM_INVALID_REQUEST');
  for(const [key,value] of Object.entries(query)) {
    const values=Array.isArray(value)?value:[value];
    for(const item of values) {
      if(!['string','number','boolean'].includes(typeof item))fail('UPSTREAM_INVALID_REQUEST');
      url.searchParams.append(key,String(item));
    }
  }
}

function errorCode(error,signals) {
  if(error instanceof UpstreamError)return error.code;
  if(signals.timeout.aborted)return 'UPSTREAM_TIMEOUT';
  if(signals.caller?.aborted)return 'UPSTREAM_CANCELLED';
  const code=String(error?.code??'');
  if(/CERT|TLS|SSL|ALTNAME|VERIFY|ISSUER|SIGNATURE/.test(code))return 'UPSTREAM_TLS_FAILED';
  return 'UPSTREAM_UNREACHABLE';
}

/**
 * Creates a client bound to one operator-configured upstream base.
 * - Callers can only address fixed relative paths below the base; no per-request URLs.
 * - HTTPS always validates certificates (`ca` may add a trust anchor, never disables checks).
 * - HTTP requires the stored opt-in. Every DNS answer is validated, the connection is pinned
 *   to the validated address and the socket peer is re-checked; each request uses a fresh
 *   connection, so reconnects are always re-resolved and re-validated.
 * - Redirects are never followed. Credentials are attached only to the configured origin.
 */
export function createUpstreamClient({
  baseUrl,allowInsecureHttpOnPrivateNetwork=false,authorization,timeoutMs=DEFAULT_TIMEOUT,
  maxResponseBytes=DEFAULT_MAX_RESPONSE,lookup=(host)=>dnsLookup(host,{all:true,verbatim:true}),ca
}) {
  const policy=normalizeUpstreamBase(baseUrl,{allowInsecureHttpOnPrivateNetwork});
  if(authorization!==undefined&&(typeof authorization!=='string'||/[\r\n]/.test(authorization)))throw Error('invalid upstream configuration');
  const base=new URL(policy.baseUrl);

  async function pin() {
    const literal=hostnameAddress(base.hostname);
    if(literal) {
      if(policy.transport===TRANSPORT_PRIVATE_HTTP&&!isPrivateOrLoopbackAddress(literal))fail('UPSTREAM_ADDRESS_REJECTED');
      return null;
    }
    if(policy.transport!==TRANSPORT_PRIVATE_HTTP)return null;
    let answers;
    try {answers=await lookup(base.hostname)} catch {fail('UPSTREAM_DNS_FAILED')}
    if(!validateResolvedAddresses(answers))fail('UPSTREAM_ADDRESS_REJECTED');
    return {address:answers[0].address,family:answers[0].family};
  }

  async function request(path,{method='GET',query,headers={},body,json,signal}={}) {
    if(!METHODS.has(method))fail('UPSTREAM_INVALID_REQUEST');
    const url=resolvePath(base,path);
    applyQuery(url,query);
    if(!headers||typeof headers!=='object'||Array.isArray(headers))fail('UPSTREAM_INVALID_REQUEST');
    const outgoing={};
    for(const [name,value] of Object.entries(headers)) {
      if(!REQUEST_HEADERS.has(name.toLowerCase())||typeof value!=='string'||/[\r\n]/.test(value))fail('UPSTREAM_INVALID_REQUEST');
      outgoing[name.toLowerCase()]=value;
    }
    let payload;
    if(json!==undefined) {
      if(body!==undefined)fail('UPSTREAM_INVALID_REQUEST');
      payload=Buffer.from(JSON.stringify(json));outgoing['content-type']='application/json';
    } else if(body!==undefined) {
      if(typeof body!=='string'&&!Buffer.isBuffer(body))fail('UPSTREAM_INVALID_REQUEST');
      payload=Buffer.from(body);
    }
    if(payload&&payload.length>MAX_REQUEST_BODY)fail('UPSTREAM_INVALID_REQUEST');
    if(payload)outgoing['content-length']=String(payload.length);
    if(authorization)outgoing.authorization=authorization;

    const signals={timeout:AbortSignal.timeout(timeoutMs),caller:signal};
    const combined=signal?AbortSignal.any([signal,signals.timeout]):signals.timeout;
    try {
      if(combined.aborted)throw combined.reason;
      const pinned=await pin();
      if(combined.aborted)throw combined.reason;
      return await new Promise((resolve,reject)=>{
        const options={
          method,protocol:url.protocol,hostname:url.hostname.replace(/^\[|\]$/g,''),port:url.port||undefined,
          path:url.pathname+url.search,headers:outgoing,agent:false,signal:combined
        };
        if(pinned) {
          options.lookup=(_host,opts,callback)=>{
            if(opts?.all)callback(null,[pinned]);else callback(null,pinned.address,pinned.family);
          };
        }
        if(url.protocol==='https:'){options.rejectUnauthorized=true;if(ca)options.ca=ca}
        const req=(url.protocol==='https:'?httpsRequest:httpRequest)(options,res=>{
          if(res.statusCode>=300&&res.statusCode<400){res.resume();req.destroy();reject(new UpstreamError('UPSTREAM_REDIRECT_REJECTED'));return}
          const declared=Number(res.headers['content-length']);
          if(Number.isFinite(declared)&&declared>maxResponseBytes){res.resume();req.destroy();reject(new UpstreamError('UPSTREAM_RESPONSE_TOO_LARGE'));return}
          const chunks=[];let size=0,exceeded=false;
          res.on('data',chunk=>{
            if(exceeded)return;
            size+=chunk.length;
            if(size>maxResponseBytes){exceeded=true;reject(new UpstreamError('UPSTREAM_RESPONSE_TOO_LARGE'));req.destroy();return}
            chunks.push(chunk);
          });
          res.on('error',reject);
          res.on('end',()=>{
            if(exceeded)return;
            const content=Buffer.concat(chunks);
            resolve({
              status:res.statusCode,
              contentType:String(res.headers['content-type']??''),
              body:content,
              json(){try{return JSON.parse(content.toString('utf8'))}catch{throw new UpstreamError('UPSTREAM_UNREACHABLE')}}
            });
          });
        });
        req.on('socket',socket=>{
          if(policy.transport!==TRANSPORT_PRIVATE_HTTP)return;
          socket.once('connect',()=>{
            const peer=socket.remoteAddress;
            if(typeof peer!=='string'||!isPrivateOrLoopbackAddress(peer)||(pinned&&peer!==pinned.address)){
              req.destroy(new UpstreamError('UPSTREAM_ADDRESS_REJECTED'));
            }
          });
        });
        req.on('error',reject);
        if(payload)req.write(payload);
        req.end();
      });
    } catch(error) {
      throw new UpstreamError(errorCode(error,signals));
    }
  }

  return Object.freeze({transport:policy.transport,request});
}

export {TRANSPORT_HTTPS,TRANSPORT_PRIVATE_HTTP};
