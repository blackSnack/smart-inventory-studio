import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureGatewayConfig} from '../docker-entrypoint.mjs';

test('ensureGatewayConfig initializes valid defaults once and preserves existing config',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'gateway-docker-cfg-'));
  t.after(async()=>{await rm(dir,{recursive:true,force:true})});
  const configPath=join(dir,'gateway.config.json');

  const first=await ensureGatewayConfig({configPath,env:{GATEWAY_HOST:'192.168.1.200',GATEWAY_PORT:'8443'}});
  assert.equal(first.created,true);
  const saved=JSON.parse(await readFile(configPath,'utf8'));
  assert.equal(saved.host,'192.168.1.200');
  assert.equal(saved.port,8443);
  assert.equal(saved.tls.mode,'local-ca');
  assert.equal(saved.tls.renewBeforeDays,30);

  await writeFile(configPath,JSON.stringify({host:'127.0.0.1',port:9443,dataDir:'./custom',tls:{mode:'local-ca',renewBeforeDays:15}}));
  const second=await ensureGatewayConfig({configPath,env:{GATEWAY_HOST:'192.168.1.99',GATEWAY_PORT:'8443'}});
  assert.equal(second.created,false);
  const preserved=JSON.parse(await readFile(configPath,'utf8'));
  assert.equal(preserved.port,9443);
  assert.equal(preserved.host,'127.0.0.1');
});

test('ensureGatewayConfig rejects wildcard 0.0.0.0 host and validates provided TLS files',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'gateway-docker-bad-'));
  t.after(async()=>{await rm(dir,{recursive:true,force:true})});

  await assert.rejects(
    ()=>ensureGatewayConfig({configPath:join(dir,'a.json'),env:{GATEWAY_HOST:'0.0.0.0'}}),
    /Invalid GATEWAY_HOST/
  );
  await assert.rejects(
    ()=>ensureGatewayConfig({configPath:join(dir,'b.json'),env:{GATEWAY_TLS_MODE:'provided'}}),
    /GATEWAY_TLS_CERT/
  );

  const okProvided=await ensureGatewayConfig({
    configPath:join(dir,'c.json'),
    env:{GATEWAY_HOST:'10.0.0.12',GATEWAY_PORT:'8443',GATEWAY_TLS_MODE:'provided',GATEWAY_TLS_CERT:'/data/tls/fullchain.pem',GATEWAY_TLS_KEY:'/data/tls/privkey.pem'},
  });
  assert.equal(okProvided.created,true);
  assert.deepEqual(okProvided.config.tls,{mode:'provided',cert:'/data/tls/fullchain.pem',key:'/data/tls/privkey.pem'});
});
