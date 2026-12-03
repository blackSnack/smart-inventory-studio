export type Provider='inventree'|'ai'|'lcsc';
export type GatewaySession={authenticated:true;csrfToken:string;expiresAt:number};
export type LcscProduct={productNumber:string;name:string|null;mpn:string|null;manufacturer:string|null;package:string|null;description:string|null;productUrl:string;cnProductUrl?:string;imageUrl:string|null;datasheetUrl:string|null;catalogName?:string|null;parentCatalogs?:string[];parameters?:Array<{name:string;nameEn?:string|null;value:string;valueEn?:string|null;isMain?:boolean}>};
export function lcscImageSrc(url:string|null|undefined,gatewayMode=__GATEWAY_BUILD__):string|null{
 if(!url)return null;
 if(!gatewayMode||url.startsWith('data:')||url.startsWith('blob:')||url.startsWith('/'))return url;
 try{
  const host=new URL(url).hostname.toLowerCase();
  if(host==='assets.lcsc.com'||host.endsWith('.lcsc.com')||host.endsWith('.szlcsc.com')){
   return '/api/v1/suppliers/lcsc/image?url='+encodeURIComponent(url);
  }
 }catch{/**/}
 return url;
}
export type ConnectionStatus={configured:boolean;baseUrl:string;model?:string;tokenConfigured?:boolean;apiKeyConfigured?:boolean;apiSecretConfigured?:boolean;allowInsecureHttpOnPrivateNetwork:boolean;transportMode:'https'|'private-http'|'unconfigured';risk:string|null;updatedAt?:number};
export type Connections=Record<Provider,ConnectionStatus>;
export class GatewayError extends Error{constructor(public status:number,public code:string,public correlationId?:string){super('Gateway request failed (HTTP '+status+')')}}
const root='/api/v1';
export class GatewayClient{
 private session:GatewaySession|null=null;
 onAuthLost?:()=>void;
 private resuming:Promise<GatewaySession|null>|null=null;
 constructor(private transport:typeof fetch=(input,init)=>fetch(input,init)){}
 async request<T>(path:string,method='GET',body?:unknown,signal?:AbortSignal):Promise<T>{
  if(!path.startsWith(root+'/')||path.includes('#')||!new URL(path,'https://gateway.invalid').pathname.startsWith(root+'/')||new URL(path,'https://gateway.invalid').origin!=='https://gateway.invalid')throw Error('invalid Gateway API route');
  const headers:Record<string,string>={Accept:'application/json'};
  if(this.session&&method!=='GET')headers['X-CSRF-Token']=this.session.csrfToken;
  if(body!==undefined&&!(body instanceof FormData))headers['Content-Type']='application/json';
  // AI server requests have their own bounded 60 s deadline. Allow a short
  // transport grace period so the browser can receive the sanitized 504.
  const deadline=AbortSignal.timeout(path===root+'/photo-intake/recognize'||path===root+'/enrichment/suggest'?65000:60000);
  const response=await this.transport(path,{method,headers,credentials:'same-origin',cache:'no-store',redirect:'error',signal:signal?AbortSignal.any([signal,deadline]):deadline,...(body===undefined?{}:{body:body instanceof FormData?body:JSON.stringify(body)})});
  const data=await response.json().catch(()=>null);
  if(!response.ok){if(response.status===401){const wasAuthenticated=!!this.session;this.session=null;if(wasAuthenticated)this.onAuthLost?.()}throw new GatewayError(response.status,typeof data?.code==='string'?data.code:'GATEWAY_REQUEST_FAILED',data?.correlationId??data?.requestId)}
  if(data===null)throw Error('invalid Gateway response');return data as T;
 }
 async detect(signal?:AbortSignal){const h=await this.request<{service:string;apiVersion:number}>(root+'/health','GET',undefined,signal);return h.service==='smart-inventory-gateway'&&h.apiVersion===1}
 setupStatus(){return this.request<{required:boolean}>(root+'/setup/status')}
 resume(){if(!this.resuming)this.resuming=this.request<GatewaySession|{authenticated:false}>(root+'/auth/session').then(session=>this.session=session.authenticated?session:null).finally(()=>{this.resuming=null});return this.resuming}
 async login(password:string){const s=await this.request<GatewaySession>(root+'/auth/login','POST',{password});this.session=s;return s}
 async setup(setupToken:string,password:string){const s=await this.request<GatewaySession>(root+'/setup','POST',{setupToken,password});this.session=s;return s}
 async logout(){await this.request(root+'/auth/logout','POST',{});this.session=null}
 connections(){return this.request<Connections>(root+'/admin/connections')}
 testConnection(provider:Provider){return this.request<{verified:'inventory-read'|'ai-text'|'lcsc-api'|'lcsc-public';writeEnabled:false}>(root+'/admin/connections/'+provider+'/test','POST',{})}
 async saveConnection(provider:Provider,baseUrl:string,secret:string,model:string,allowHttp:boolean){
  const body={baseUrl,allowInsecureHttpOnPrivateNetwork:allowHttp,...(provider==='inventree'?{token:secret}:{apiKey:secret,model})};
  await this.request(root+'/admin/connections/'+provider,'PUT',body);return this.connections();
 }
 async saveLcscConnection(apiKey:string,apiSecret:string){
  await this.request(root+'/admin/connections/lcsc','PUT',{apiKey,apiSecret});return this.connections();
 }
 searchLcsc(keyword:string,signal?:AbortSignal){return this.request<{source:'LCSC';products:LcscProduct[]}>(root+'/suppliers/lcsc/search','POST',{keyword},signal)}
 lcscProduct(productNumber:string,signal?:AbortSignal){if(!/^C[0-9]{2,12}$/i.test(productNumber))throw Error('invalid LCSC product number');return this.request<{source:'LCSC';product:LcscProduct}>(root+'/suppliers/lcsc/products/'+productNumber.toUpperCase(),'GET',undefined,signal)}
 async removeConnection(provider:Provider){await this.request(root+'/admin/connections/'+provider,'DELETE');return this.connections()}
 async all<T>(route:string,query:Record<string,string>={},signal?:AbortSignal):Promise<T[]>{
  const result:T[]=[];let offset=0,total:number|undefined;
  for(let page=0;page<100;page++){
   const q=new URLSearchParams({...query,offset:String(offset),limit:'100'});
   const data=await this.request<{items:T[];nextOffset:number|null;total:number}>(root+'/'+route+'?'+q,'GET',undefined,signal);
   if(!Array.isArray(data.items)||!Number.isSafeInteger(data.total)||data.total<0)throw Error('invalid Gateway page');
   if(total!==undefined&&total!==data.total)throw Error('Gateway pagination changed');total=data.total;result.push(...data.items);if(data.nextOffset===null){if(result.length!==data.total)throw Error('incomplete Gateway page');return result}
   if(data.nextOffset!==offset+data.items.length||data.nextOffset<=offset)throw Error('invalid Gateway pagination');offset=data.nextOffset;
  }
  throw Error('Gateway pagination limit exceeded');
 }
}
export const gatewayClient=new GatewayClient();
