import {createHash,randomBytes} from 'node:crypto';
import {lookup as dnsLookup} from 'node:dns/promises';
import {request as httpsRequest} from 'node:https';
import {isIP} from 'node:net';
import {isPrivateOrLoopbackAddress} from './network-address.mjs';
import {verifyPeerAddress} from './upstream-client.mjs';

const HOST='ips.lcsc.com';
const PREFIX='/rest/wmsc2agent/';
const MAX_RESPONSE=1024*1024;
const SEARCH_PATH='search/product';
const DETAIL_PATH=/^product\/info\/(C[0-9]{2,12})$/;

export class LcscError extends Error {
  constructor(status,code,message){super(message);this.name='LcscError';this.status=status;this.code=code}
}
const fail=(code,message,status=502)=>new LcscError(status,code,message);
const own=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
const printable=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\r\n\0]/.test(v);
const first=(row,keys)=>{for(const key of keys){const value=row?.[key];if(typeof value==='string'&&value.trim())return value.trim()}return null};
function trustedUrl(value,kind){
  if(typeof value!=='string'||value.length>2048)return null;
  try{
    const url=new URL(value);
    if(url.protocol!=='https:'||url.username||url.password)return null;
    if((kind==='image'||kind==='product')&&url.hostname!=='lcsc.com'&&!url.hostname.endsWith('.lcsc.com'))return null;
    // Datasheet URLs are links only; the Gateway never fetches or stores their binary contents.
    return url.href;
  }catch{return null}
}
function normalizeProduct(row){
  if(!row||typeof row!=='object'||Array.isArray(row))throw fail('LCSC_RESPONSE_INVALID','LCSC product response is invalid');
  const productNumber=first(row,['productCode','product_number','productNumber','lcscPartNumber','lcsc_part_number','product_code','sku']);
  if(!productNumber||!/^C[0-9]{2,12}$/i.test(productNumber))throw fail('LCSC_RESPONSE_INVALID','LCSC product identity is missing');
  const productUrl=trustedUrl(first(row,['productUrl','product_url','detailUrl','detail_url']),'product')??'https://www.lcsc.com/search?q='+encodeURIComponent(productNumber.toUpperCase())+'&type=1';
  const imageCandidates=Array.isArray(row.productImages)?row.productImages.map(x=>typeof x==='string'?x:first(x,['url','imageUrl','image_url'])):[];
  const imageUrl=trustedUrl(first(row,['productImageUrlBig','productImageUrl','imageUrl','image_url','image'])??imageCandidates.find(x=>typeof x==='string'), 'image');
  const datasheetUrl=trustedUrl(first(row,['pdfUrl','pdfLinkUrl','datasheetUrl','datasheet_url','datasheet']), 'datasheet');
  return {
    productNumber:productNumber.toUpperCase(),
    name:first(row,['productNameEn','productName','product_name','name','productIntroEn','productIntroCn']),
    mpn:first(row,['productModel','mpn','manufacturerPartNumber','manufacturer_part_number','model']),
    manufacturer:first(row,['brandNameEn','brandName','manufacturerName','manufacturer','brand']),
    package:first(row,['encapStandard','packageName','package','package_code','packageCode']),
    description:first(row,['productIntroEn','productDescEn','description','productDescription']),
    productUrl,imageUrl,datasheetUrl
  };
}
function rowsFrom(result){
  if(Array.isArray(result))return result;
  if(!result||typeof result!=='object'||Array.isArray(result))throw fail('LCSC_RESPONSE_INVALID','LCSC search response is invalid');
  for(const key of ['dataList','productList','products','list','items','records','data']){
    if(Array.isArray(result[key]))return result[key];
  }
  if(first(result,['productCode','product_number','productNumber']))return [result];
  throw fail('LCSC_RESPONSE_INVALID','LCSC search result list is missing');
}
function unwrap(result){
  if(!result||typeof result!=='object'||Array.isArray(result))throw fail('LCSC_RESPONSE_INVALID','LCSC product details are invalid');
  for(const key of ['product','productInfo','data'])if(result[key]&&typeof result[key]==='object'&&!Array.isArray(result[key]))return result[key];
  return result;
}
export function lcscSignature({apiKey,apiSecret,nonce,timestamp}){
  if(!printable(apiKey,256)||!printable(apiSecret,256)||!printable(nonce,32)||!/^\d{1,12}$/.test(String(timestamp)))throw fail('LCSC_CONFIGURATION_INVALID','LCSC API credentials are invalid',400);
  const source='key='+apiKey+'&nonce='+nonce+'&secret='+apiSecret+'&timestamp='+timestamp;
  return createHash('sha1').update(source,'utf8').digest('hex');
}
async function abortable(pending,signal){
  let onAbort;
  try{
    return await Promise.race([pending,new Promise((_,reject)=>{
      onAbort=()=>reject(fail(signal.reason?.name==='TimeoutError'?'LCSC_TIMEOUT':'LCSC_CANCELLED','LCSC request interrupted',signal.reason?.name==='TimeoutError'?504:499));
      signal.addEventListener('abort',onAbort,{once:true});
      if(signal.aborted)onAbort();
    })]);
  }finally{if(onAbort)signal.removeEventListener('abort',onAbort)}
}
async function resolvePinned(resolve){
  let answers;
  try{answers=await resolve(HOST,{all:true,verbatim:true})}catch{throw fail('LCSC_NETWORK','LCSC name resolution failed')}
  if(!Array.isArray(answers)||!answers.length||answers.length>16||answers.some(a=>!a||isIP(a.address)!==a.family||isPrivateOrLoopbackAddress(a.address)||!verifyPeerAddress(a.address,a,false)))throw fail('LCSC_DESTINATION_REJECTED','LCSC destination is not permitted');
  return answers[0];
}
export function createLcscTransport({resolve=dnsLookup,timeoutMs=20000,maxResponseBytes=MAX_RESPONSE}={}){
  if(!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>30000||!Number.isInteger(maxResponseBytes)||maxResponseBytes<1024||maxResponseBytes>MAX_RESPONSE)throw fail('LCSC_CONFIGURATION_INVALID','LCSC transport limits are invalid',400);
  return async function request(path,query,signal){
    if(path!==SEARCH_PATH&&!DETAIL_PATH.test(path))throw fail('LCSC_PATH_REJECTED','LCSC API path is not permitted',400);
    if(!own(query,['key','nonce','signature','timestamp','keyword','current_page','page_size','is_available','is_pre_sale','match_type','currency','product_number']))throw fail('LCSC_QUERY_REJECTED','LCSC API query is not permitted',400);
    const url=new URL(PREFIX+path,'https://'+HOST);
    for(const [key,value] of Object.entries(query)){
      if(typeof value!=='string'||value.length>2048)throw fail('LCSC_QUERY_REJECTED','LCSC API query is not permitted',400);
      url.searchParams.set(key,value);
    }
    const deadline=AbortSignal.timeout(timeoutMs),active=signal?AbortSignal.any([signal,deadline]):deadline;
    if(active.aborted)throw fail(active.reason?.name==='TimeoutError'?'LCSC_TIMEOUT':'LCSC_CANCELLED','LCSC request interrupted',active.reason?.name==='TimeoutError'?504:499);
    const pinned=await abortable(resolvePinned(resolve),active);
    if(active.aborted)throw fail(active.reason?.name==='TimeoutError'?'LCSC_TIMEOUT':'LCSC_CANCELLED','LCSC request interrupted',active.reason?.name==='TimeoutError'?504:499);
    return await new Promise((resolveResponse,reject)=>{
      const req=httpsRequest(url,{method:'GET',headers:{Accept:'application/json'},agent:false,signal:active,rejectUnauthorized:true,minVersion:'TLSv1.2',
        lookup(_host,options,callback){if(options?.all)callback(null,[pinned]);else callback(null,pinned.address,pinned.family)}
      },res=>{
        const status=res.statusCode??502;
        if(status>=300&&status<400){res.destroy();reject(fail('LCSC_REDIRECT_REJECTED','LCSC redirect was refused'));return}
        const declared=Number(res.headers['content-length']);
        if(Number.isFinite(declared)&&declared>maxResponseBytes){res.destroy();reject(fail('LCSC_RESPONSE_LIMIT','LCSC response exceeds the configured limit'));return}
        const chunks=[];let size=0,exceeded=false;
        res.on('data',chunk=>{if(exceeded)return;size+=chunk.length;if(size>maxResponseBytes){exceeded=true;res.destroy();reject(fail('LCSC_RESPONSE_LIMIT','LCSC response exceeds the configured limit'));return}chunks.push(chunk)});
        res.on('error',()=>{if(!exceeded)reject(fail('LCSC_NETWORK','LCSC response was interrupted'))});
        res.on('aborted',()=>{if(!exceeded)reject(fail('LCSC_NETWORK','LCSC response was interrupted'))});
        res.on('end',()=>{
          if(exceeded)return;
          const type=String(res.headers['content-type']??'').toLowerCase();
          if(!type.includes('application/json')){reject(fail('LCSC_RESPONSE_INVALID','LCSC returned a non-JSON response'));return}
          resolveResponse({status,ok:status>=200&&status<300,async json(){try{return JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{throw fail('LCSC_RESPONSE_INVALID','LCSC returned invalid JSON')}}});
        });
      });
      req.on('socket',socket=>{
        const verify=()=>{if(!socket.remoteAddress||isPrivateOrLoopbackAddress(socket.remoteAddress)||!verifyPeerAddress(socket.remoteAddress,pinned,false)){req.destroy(fail('LCSC_DESTINATION_REJECTED','LCSC TLS peer address is not permitted'))}};
        if(socket.connecting)socket.once('secureConnect',verify);else verify();
      });
      req.on('error',error=>{
        if(error instanceof LcscError)reject(error);
        else if(active.aborted)reject(fail(active.reason?.name==='TimeoutError'?'LCSC_TIMEOUT':'LCSC_CANCELLED','LCSC request interrupted',active.reason?.name==='TimeoutError'?504:499));
        else reject(fail('LCSC_NETWORK','LCSC request failed'));
      });
      req.end();
    });
  };
}
function envelope(payload){
  if(!payload||typeof payload!=='object'||Array.isArray(payload)||payload.success===false||(payload.code!==undefined&&Number(payload.code)!==200)||(payload.success!==true&&Number(payload.code)!==200)){
    const code=Number(payload?.code);
    if(code===5003||code===4002||code===4003||code===4005||code===403)return fail('LCSC_AUTH_FAILED','LCSC API authorization failed',403);
    if(code===429||code===430)return fail('LCSC_RATE_LIMITED','LCSC API quota reached',429);
    if(Number.isFinite(code)&&code>=4000&&code<5000)return fail('LCSC_REQUEST_REJECTED','LCSC rejected the product request',400);
    return fail('LCSC_UNAVAILABLE','LCSC API is temporarily unavailable',502);
  }
  return payload.result;
}
export function createLcscProvider(connection,{transport=createLcscTransport(),now=Date.now,nonce=()=>randomBytes(8).toString('hex')}={}){
  if(!connection||connection.baseUrl!=='https://ips.lcsc.com/rest/wmsc2agent/'||!printable(connection.apiKey,256)||!printable(connection.apiSecret,256))throw fail('LCSC_CONFIGURATION_INVALID','LCSC official API connection is not configured',400);
  async function call(path,params={},signal){
    const timestamp=String(Math.floor(now()/1000)),random=nonce();
    if(!/^[a-f0-9]{16}$/i.test(random))throw fail('LCSC_CONFIGURATION_INVALID','LCSC request nonce is invalid',400);
    const query={...params,key:connection.apiKey,nonce:random,timestamp,signature:lcscSignature({apiKey:connection.apiKey,apiSecret:connection.apiSecret,nonce:random,timestamp})};
    const response=await transport(path,query,signal);
    if(!response.ok)throw fail(response.status===401||response.status===403?'LCSC_AUTH_FAILED':response.status===429?'LCSC_RATE_LIMITED':'LCSC_UNAVAILABLE','LCSC API request failed',response.status===401||response.status===403?403:response.status===429?429:502);
    return envelope(await response.json());
  }
  return Object.freeze({
    async search(keyword,{signal}={}){
      if(typeof keyword!=='string'||!keyword.trim()||keyword.trim().length>500)throw fail('LCSC_QUERY_INVALID','Search keyword must be 1–500 characters',400);
      const result=await call(SEARCH_PATH,{keyword:keyword.trim(),current_page:'1',page_size:'30',is_available:'false',is_pre_sale:'false',match_type:'exact'},signal);
      return rowsFrom(result).slice(0,30).map(normalizeProduct);
    },
    async product(productNumber,{signal}={}){
      if(typeof productNumber!=='string'||!/^C[0-9]{2,12}$/i.test(productNumber))throw fail('LCSC_PRODUCT_INVALID','LCSC product number is invalid',400);
      const code=productNumber.toUpperCase();
      const result=await call('product/info/'+code,{product_number:code},signal);
      const product=normalizeProduct(unwrap(result));
      if(product.productNumber!==code)throw fail('LCSC_RESPONSE_INVALID','LCSC product identity did not match the request');
      return product;
    },
    async test({signal}={}){
      await call(SEARCH_PATH,{keyword:'C000000',current_page:'1',page_size:'1',is_available:'false',is_pre_sale:'false',match_type:'exact'},signal);
      return {provider:'lcsc',verified:'lcsc-api',writeEnabled:false};
    }
  });
}
