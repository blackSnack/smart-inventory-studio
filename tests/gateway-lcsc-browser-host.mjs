import {appendFileSync} from 'node:fs';
import {loadConfig} from '../gateway/src/config.mjs';
import {createGateway} from '../gateway/src/server.mjs';

const configPath=process.argv[2];
if(!configPath)throw new Error('test Gateway config path required');
const evidencePath=process.env.STUDIO_LCSC_EVIDENCE;
function record(method,path,status,keyword){
  if(evidencePath)appendFileSync(evidencePath,JSON.stringify({method,path,status,...(keyword?{keyword}:{})})+'\n',{mode:0o600});
}
const product=code=>({
  productNumber:code,name:'Synthetic LCSC capacitor',mpn:'FIX-10K',manufacturer:'Fixture Maker',
  package:'0603',description:'Synthetic supplier fixture',
  productUrl:'https://www.lcsc.com/product-detail/'+code+'.html',
  imageUrl:'https://assets.lcsc.com/images/lcsc/900x900/synthetic-fixture.jpg',
  datasheetUrl:'https://datasheet.lcsc.com/synthetic-fixture.pdf'
});
const config=await loadConfig(configPath);
const server=await createGateway(config,{lcscProviderFactory:connection=>{
  if(connection.apiKey!=='synthetic-lcsc-key'||connection.apiSecret!=='synthetic-lcsc-secret')throw new Error('synthetic LCSC credentials were not read from encrypted Gateway storage');
  return {
  async search(keyword){
    record('GET','/rest/wmsc2agent/search/product',200,keyword);
    return [product('C123456')];
  },
  async product(code){
    record('GET','/rest/wmsc2agent/product/info/'+code,200);
    return product(code);
  },
  async test(){
    record('GET','/rest/wmsc2agent/search/product',200,'C000000');
    return {provider:'lcsc',verified:'lcsc-api',writeEnabled:false};
  }
  };
}});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(config.port,config.host,resolve)});
function stop(){server.closeAllConnections();server.close(()=>process.exit(0))}
process.once('SIGTERM',stop);process.once('SIGINT',stop);
