import {createLcscProvider,createLcscPublicProvider,fetchLcscImage,LcscError} from './lcsc-provider.mjs';

const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const searchPath='/api/v1/suppliers/lcsc/search';
const imagePath='/api/v1/suppliers/lcsc/image';
const testPath='/api/v1/admin/connections/lcsc/test';
const adminPath='/api/v1/admin/connections/lcsc';

function mapped(error){
  if(error instanceof LcscError)return {status:error.status,code:error.code,message:error.message};
  if(error?.code==='invalid LCSC configuration')return {status:400,code:'INVALID_CONFIGURATION',message:'Invalid LCSC API credentials'};
  return {status:502,code:'LCSC_UNAVAILABLE',message:'LCSC catalog request failed'};
}

export async function handleLcscRequest(req,res,{url,store,requireSession,readJson,send,requestId,providerFactory=createLcscProvider,publicProviderFactory=null,imageFetcher=fetchLcscImage}){
  const detail=url.pathname.match(/^\/api\/v1\/suppliers\/lcsc\/products\/(C[0-9]{2,12})$/i);
  if(![searchPath,imagePath,testPath,adminPath].includes(url.pathname)&&!detail)return false;
  const resolveProvider=()=>{
    const connection=store.connection('lcsc');
    if(connection)return providerFactory(connection);
    return publicProviderFactory?publicProviderFactory():null;
  };
  const abort=new AbortController(),close=()=>{if(!res.writableEnded)abort.abort()};
  res.once('close',close);
  try{
    if(url.pathname===imagePath){
      requireSession(req,store);
      if(url.hash){send(res,404,{code:'NOT_FOUND',message:'Not found',requestId});return true}
      if(req.method!=='GET'){send(res,405,{code:'METHOD_NOT_ALLOWED',message:'Use GET',requestId});return true}
      const params=[...url.searchParams.entries()];
      if(params.length!==1||params[0][0]!=='url'||!params[0][1]){send(res,400,{code:'LCSC_QUERY_INVALID',message:'Image url parameter required',requestId});return true}
      const image=await imageFetcher(params[0][1],{signal:abort.signal});
      if(!res.destroyed){
        res.writeHead(200,{
          'Content-Type':image.contentType,
          'Content-Length':image.body.length,
          'Cache-Control':'private, max-age=86400',
          'X-Content-Type-Options':'nosniff',
          'Referrer-Policy':'no-referrer',
          'Cross-Origin-Resource-Policy':'same-origin'
        });
        res.end(image.body);
      }
      return true;
    }
    if(url.search||url.hash){send(res,404,{code:'NOT_FOUND',message:'Not found',requestId});return true}
    if(url.pathname===adminPath){
      requireSession(req,store,true);
      if(req.method==='PUT'){
        const body=await readJson(req);
        if(!exact(body,['apiKey','apiSecret'])){send(res,400,{code:'INVALID_CONFIGURATION',message:'Invalid LCSC API credentials',requestId});return true}
        store.setLcscConnection(body.apiKey,body.apiSecret);
        send(res,200,{saved:true,connection:store.connectionStatus().lcsc});return true;
      }
      if(req.method==='DELETE'){
        store.deleteConnection('lcsc');
        send(res,200,{saved:true,connection:store.connectionStatus().lcsc});return true;
      }
      send(res,405,{code:'METHOD_NOT_ALLOWED',message:'Use PUT or DELETE',requestId});return true;
    }
    if(url.pathname===testPath){
      requireSession(req,store,true);
      if(req.method!=='POST'){send(res,405,{code:'METHOD_NOT_ALLOWED',message:'Use POST',requestId});return true}
      const body=await readJson(req);
      if(!exact(body,[])){send(res,400,{code:'INVALID_QUERY',message:'Connection test uses saved Gateway credentials only',requestId});return true}
      const provider=resolveProvider();
      if(!provider){send(res,503,{code:'UPSTREAM_NOT_CONFIGURED',message:'LCSC API is not configured',requestId});return true}
      if(!store.reserveLcscRequest()){send(res,429,{code:'LCSC_LOCAL_QUOTA',message:'LCSC request safety quota reached; retry later',requestId});return true}
      const result=await provider.test({signal:abort.signal});
      if(!res.destroyed)send(res,200,result);return true;
    }
    if(url.pathname===searchPath){
      requireSession(req,store,true);
      if(req.method!=='POST'){send(res,405,{code:'METHOD_NOT_ALLOWED',message:'Use POST',requestId});return true}
      const body=await readJson(req);
      if(!exact(body,['keyword'])||typeof body.keyword!=='string'||!body.keyword.trim()||body.keyword.trim().length>500||/[\u0000-\u001f]/.test(body.keyword)){
        send(res,400,{code:'LCSC_QUERY_INVALID',message:'Search keyword must be 1–500 printable characters',requestId});return true;
      }
      const provider=resolveProvider();
      if(!provider){send(res,503,{code:'UPSTREAM_NOT_CONFIGURED',message:'LCSC API is not configured',requestId});return true}
      if(!store.reserveLcscRequest()){send(res,429,{code:'LCSC_LOCAL_QUOTA',message:'LCSC request safety quota reached; retry later',requestId});return true}
      const products=await provider.search(body.keyword,{signal:abort.signal});
      if(!res.destroyed)send(res,200,{source:'LCSC',products});return true;
    }
    requireSession(req,store);
    if(req.method!=='GET'){send(res,405,{code:'METHOD_NOT_ALLOWED',message:'Use GET',requestId});return true}
    const provider=resolveProvider();
    if(!provider){send(res,503,{code:'UPSTREAM_NOT_CONFIGURED',message:'LCSC API is not configured',requestId});return true}
    if(!store.reserveLcscRequest()){send(res,429,{code:'LCSC_LOCAL_QUOTA',message:'LCSC request safety quota reached; retry later',requestId});return true}
    const product=await provider.product(detail[1].toUpperCase(),{signal:abort.signal});
    if(!res.destroyed)send(res,200,{source:'LCSC',product});return true;
  }catch(error){
    if(error?.status===401||error?.status===403){
      if(!res.destroyed&&!res.headersSent)send(res,error.status,{code:error.code??(error.status===401?'AUTH_REQUIRED':'FORBIDDEN'),message:error.message??'Gateway authorization required',requestId});
      return true;
    }
    const failure=mapped(error);
    if(!res.destroyed&&!res.headersSent)send(res,failure.status,{code:failure.code,message:failure.message,requestId});
  }finally{res.off('close',close)}
  return true;
}
