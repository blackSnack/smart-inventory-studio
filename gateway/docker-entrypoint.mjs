import {access,mkdir,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {isPrivateOrLoopbackAddress} from './src/network-address.mjs';

const HERE=dirname(fileURLToPath(import.meta.url));
const SERVER_PATH=resolve(HERE,'src','server.mjs');
const CLI_PATH=resolve(HERE,'src','cli.mjs');

async function fileExists(path){
  try{await access(path);return true}catch{return false}
}

export async function ensureGatewayConfig({configPath='/data/gateway.config.json',env=process.env}={}){
  const resolvedConfig=resolve(configPath);
  await mkdir(dirname(resolvedConfig),{recursive:true});
  if(await fileExists(resolvedConfig)){
    return {created:false,configPath:resolvedConfig};
  }
  const host=(env.GATEWAY_HOST??'127.0.0.1').trim();
  if(!isPrivateOrLoopbackAddress(host)){
    throw new Error(`Invalid GATEWAY_HOST "${host}": must be a private or loopback IP address (0.0.0.0 is not permitted)`);
  }
  const portRaw=env.GATEWAY_PORT??'8443';
  const port=Number(portRaw);
  if(!Number.isInteger(port)||port<1||port>65535){
    throw new Error(`Invalid GATEWAY_PORT "${portRaw}": must be an integer between 1 and 65535`);
  }
  const dataDir=resolve(dirname(resolvedConfig),(env.GATEWAY_DATA_DIR??'/data/state').trim()||'/data/state');
  const tlsMode=(env.GATEWAY_TLS_MODE??'local-ca').trim();
  if(tlsMode!=='local-ca'&&tlsMode!=='provided'){
    throw new Error(`Invalid GATEWAY_TLS_MODE "${tlsMode}": expected "local-ca" or "provided"`);
  }
  let tls;
  if(tlsMode==='provided'){
    const cert=(env.GATEWAY_TLS_CERT??'').trim();
    const key=(env.GATEWAY_TLS_KEY??'').trim();
    if(!cert||!key)throw new Error('GATEWAY_TLS_CERT and GATEWAY_TLS_KEY are required when GATEWAY_TLS_MODE=provided');
    tls={mode:'provided',cert,key};
  }else{
    const renewBeforeDays=Number(env.GATEWAY_TLS_RENEW_DAYS??'30');
    tls={mode:'local-ca',renewBeforeDays:Number.isInteger(renewBeforeDays)&&renewBeforeDays>=1&&renewBeforeDays<=90?renewBeforeDays:30};
  }
  const config={host,port,dataDir,tls};
  await writeFile(resolvedConfig,JSON.stringify(config,null,2)+'\n',{mode:0o600,flag:'wx'});
  return {created:true,configPath:resolvedConfig,config};
}

async function main(){
  const env=process.env;
  const configPath=resolve(env.GATEWAY_CONFIG||'/data/gateway.config.json');
  const args=process.argv.slice(2);
  if(args[0]==='ca'||args[0]==='connections'){
    await ensureGatewayConfig({configPath,env});
    const forwarded=args.includes('--config')?args:[...args,'--config',configPath];
    process.argv=[process.execPath,CLI_PATH,...forwarded];
    await import(pathToFileURL(CLI_PATH).href);
    return;
  }
  if(args.length>0){
    process.argv=[process.execPath,SERVER_PATH,...args];
    await import(pathToFileURL(SERVER_PATH).href);
    return;
  }
  await ensureGatewayConfig({configPath,env});
  process.argv=[process.execPath,SERVER_PATH,'--config',configPath];
  await import(pathToFileURL(SERVER_PATH).href);
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  main().catch(error=>{console.error(error?.message??String(error));process.exitCode=1});
}
