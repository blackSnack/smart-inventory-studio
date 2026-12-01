import {appendFileSync} from 'node:fs';
import {loadConfig} from '../gateway/src/config.mjs';
import {createGateway} from '../gateway/src/server.mjs';
import {createLcscProvider,lcscSignature} from '../gateway/src/lcsc-provider.mjs';

const configPath=process.argv[2];
if(!configPath)throw new Error('test Gateway config path required');
const evidencePath=process.env.STUDIO_LCSC_EVIDENCE;
function record(method,path,status,query){
  if(evidencePath)appendFileSync(evidencePath,JSON.stringify({
    method,path,status,keyword:query.keyword??null,
    signatureValid:query.signature===lcscSignature({apiKey:'synthetic-lcsc-key',apiSecret:'synthetic-lcsc-secret',nonce:query.nonce,timestamp:query.timestamp}),
    secretInQuery:Object.hasOwn(query,'secret')
  })+'\n',{mode:0o600});
}
const product=code=>({
  productCode:code,productModel:'FIX-10K',brandNameEn:'Fixture Maker',
  productNameEn:'Synthetic LCSC capacitor',encapStandard:'0603',
  productImageUrlBig:'https://assets.lcsc.com/images/lcsc/900x900/synthetic-fixture.jpg',
  pdfUrl:'https://datasheet.lcsc.com/synthetic-fixture.pdf',
  productUrl:'https://www.lcsc.com/product-detail/'+code+'.html'
});
const config=await loadConfig(configPath);
const server=await createGateway(config,{lcscProviderFactory:connection=>{
  if(connection.apiKey!=='synthetic-lcsc-key'||connection.apiSecret!=='synthetic-lcsc-secret')throw new Error('synthetic LCSC credentials were not read from encrypted Gateway storage');
  return createLcscProvider(connection,{transport:async(path,query,signal)=>{
    if(signal?.aborted)throw signal.reason;
    const upstreamPath='/rest/wmsc2agent/'+path;
    record('GET',upstreamPath,200,query);
    const result=path==='search/product'
      ? {dataList:[product('C123456')]}
      : product('C123456');
    return {ok:true,status:200,json:async()=>({success:true,code:200,message:'synthetic fixture',result})};
  }});
}});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(config.port,config.host,resolve)});
function stop(){server.closeAllConnections();server.close(()=>process.exit(0))}
process.once('SIGTERM',stop);process.once('SIGINT',stop);
