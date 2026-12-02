// Standalone browser fixture host for issue #200. Uses the real Gateway and real TLS.
// stdin is a local snapshot command channel, not an HTTP endpoint.
import {createInterface} from 'node:readline';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {X509Certificate,createHash} from 'node:crypto';
import {createGateway} from '../gateway/src/server.mjs';
import {loadConfig} from '../gateway/src/config.mjs';
import {inventoryFixture,aiFixture} from '../gateway/tests/issue200/fixtures.mjs';

const api=Number(process.argv[2]);
const scenario=process.argv[3]??'default';
if(![232,570].includes(api))throw Error('Explicit API 232 or 570 required');
const cleanup=[],fixtureScope={after:fn=>cleanup.push(fn)};
const directory=await mkdtemp(join(tmpdir(),'studio-issue200-browser-'));
try{
  const inv=await inventoryFixture(fixtureScope,api,scenario),ai=await aiFixture(fixtureScope,scenario);
  const configPath=join(directory,'config.json');
  await writeFile(configPath,JSON.stringify({host:'127.0.0.1',port:8443,dataDir:'./data',tls:{mode:'local-ca'}}));
  const config=await loadConfig(configPath);
  let server=await createGateway(config);
  cleanup.push(async()=>{server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve))});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  const port=server.address().port;
  const tls=join(config.dataDir,'tls'),certificate=join(tls,'server.crt');
  const pin=createHash('sha256').update(new X509Certificate(await readFile(certificate)).publicKey.export({type:'spki',format:'der'})).digest('base64');
  console.log(JSON.stringify({origin:'https://127.0.0.1:'+port,inventory:inv.url,ai:ai.url+'/v1',dataDir:config.dataDir,certificate,key:join(tls,'server.key'),ca:join(tls,'root-ca.crt'),pin}));
  for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
    if(line==='stop')break;
    if(line==='mutate-stock'){inv.mutateStock();console.log(JSON.stringify({mutated:true}));continue;}
    if(line.startsWith('fail-inventory ')){
      const [,path,status]=line.split(' ');
      inv.fail(path,Number(status));
      console.log(JSON.stringify({faultSet:true}));
      continue;
    }
    if(line==='clear-inventory-fault'){inv.clear();console.log(JSON.stringify({faultCleared:true}));continue;}
    if(line==='restart-gateway'){
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
      server=await createGateway(config);
      await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve)});
      console.log(JSON.stringify({restarted:true}));
      continue;
    }
    if(line!=='snapshot')throw Error('Unknown fixture command');
    console.log(JSON.stringify({state:inv.snapshot(),inventory:inv.events,ai:ai.events.map(e=>({method:e.method,path:e.path,query:e.query,status:e.status,model:e.body?.model,hasImage:Array.isArray(e.body?.messages?.at(-1)?.content)})),violations:[...inv.violations,...ai.violations].map(({method,path})=>({method,path}))}));
  }
}finally{
  for(const fn of cleanup.reverse())await fn();
  await rm(directory,{recursive:true,force:true});
}
