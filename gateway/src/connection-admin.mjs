import {request} from 'node:https';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

const MAX=64*1024;
const own=(v,keys,required=keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k))&&required.every(k=>Object.hasOwn(v,k));
function endpoint(config){
  const host=config.host.includes(':')?'['+config.host+']':config.host;
  return new URL('https://'+host+':'+config.port);
}
export async function readAdminInput(stream){
  const chunks=[];let size=0;
  for await(const chunk of stream){const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);size+=bytes.length;if(size>MAX)throw Error('Gateway admin input too large');chunks.push(bytes)}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,'').trim())}catch{throw Error('Invalid Gateway admin input')}
}
function call(origin,ca,path,method,body,session){
  const payload=body===undefined?undefined:Buffer.from(JSON.stringify(body));
  return new Promise((resolve,reject)=>{
    const req=request(new URL(path,origin),{method,ca,rejectUnauthorized:true,agent:false,signal:AbortSignal.timeout(20000),headers:{
      Origin:origin.origin,Accept:'application/json',...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:{}),
      ...(session?{Cookie:session.cookie,'X-CSRF-Token':session.csrf}: {})
    }},res=>{
      const chunks=[];let size=0;
      res.on('data',chunk=>{size+=chunk.length;if(size>MAX){res.destroy(Error('Gateway response too large'));return}chunks.push(chunk)});
      res.on('error',()=>reject(Error('Gateway admin request failed')));
      res.on('end',()=>{
        let result;try{result=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{reject(Error('Invalid Gateway admin response'));return}
        if(!res.statusCode||res.statusCode<200||res.statusCode>=300){reject(Error('Gateway admin request rejected (HTTP '+res.statusCode+').'));return}
        resolve({result,headers:res.headers});
      });
    });
    req.on('error',()=>reject(Error('Gateway HTTPS request failed; check the configured endpoint and trusted CA.')));
    req.end(payload);
  });
}
function validate(action,provider,input){
  if(!['status','set','remove','test'].includes(action)||action==='status'&&provider!==undefined||action!=='status'&&!['inventree','ai','lcsc'].includes(provider))throw Error('Invalid connection command');
  if(!own(input,['password','connection'],['password'])||typeof input.password!=='string'||!input.password||input.password.length>8192)throw Error('Administrator password required on stdin');
  if(action!=='set'){if(Object.hasOwn(input,'connection'))throw Error('Unexpected connection input');return}
  const keys=provider==='lcsc'?['apiKey','apiSecret']:provider==='ai'?['baseUrl','apiKey','model','allowInsecureHttpOnPrivateNetwork']:['baseUrl','token','allowInsecureHttpOnPrivateNetwork'];
  if(!own(input.connection,keys,keys.filter(k=>k!=='allowInsecureHttpOnPrivateNetwork'))||Object.entries(input.connection).some(([k,v])=>k==='allowInsecureHttpOnPrivateNetwork'?typeof v!=='boolean':typeof v!=='string'||!v.trim()))throw Error('Invalid connection input');
}
function redacted(status){
  const project=(row,ai)=>({configured:row?.configured===true,baseUrl:typeof row?.baseUrl==='string'?row.baseUrl:'',...(ai?{model:row?.model??'',apiKeyConfigured:row?.apiKeyConfigured===true}:{tokenConfigured:row?.tokenConfigured===true}),transportMode:row?.transportMode??'unconfigured',allowInsecureHttpOnPrivateNetwork:row?.allowInsecureHttpOnPrivateNetwork===true,risk:row?.risk??null});
  return {inventree:project(status.inventree,false),ai:project(status.ai,true),lcsc:{configured:status.lcsc?.configured===true,baseUrl:status.lcsc?.baseUrl??'https://ips.lcsc.com/rest/wmsc2agent/',apiKeyConfigured:status.lcsc?.apiKeyConfigured===true,apiSecretConfigured:status.lcsc?.apiSecretConfigured===true,transportMode:status.lcsc?.transportMode??'unconfigured',allowInsecureHttpOnPrivateNetwork:false,risk:null}};
}
/** Uses the same session, CSRF, TLS and connection policy as the settings UI.
 * No direct database access, upstream probe, or secret in argv/stdout. */
export async function administerConnections(config,{action,provider,input,caPath}){
  validate(action,provider,input);
  const ca=await readFile(caPath??(config.tls.mode==='local-ca'?join(config.dataDir,'tls','root-ca.crt'):config.tls.cert));
  const origin=endpoint(config),login=await call(origin,ca,'/api/v1/auth/login','POST',{password:input.password});
  const cookie=login.headers['set-cookie']?.find(v=>v.startsWith('gateway_session='))?.split(';')[0];
  const csrf=login.result?.csrfToken;
  if(!cookie||typeof csrf!=='string'||login.result.authenticated!==true)throw Error('Invalid Gateway login response');
  const session={cookie,csrf};
  try{
    if(action==='set')await call(origin,ca,'/api/v1/admin/connections/'+provider,'PUT',input.connection,session);
    if(action==='remove')await call(origin,ca,'/api/v1/admin/connections/'+provider,'DELETE',undefined,session);
    if(action==='test'){const response=await call(origin,ca,'/api/v1/admin/connections/'+provider+'/test','POST',{},session);return {provider,verified:response.result.verified,writeEnabled:false};}
    const status=await call(origin,ca,'/api/v1/admin/connections','GET',undefined,session);
    return redacted(status.result);
  }finally{await call(origin,ca,'/api/v1/auth/logout','POST',{},session).catch(()=>{})}
}
