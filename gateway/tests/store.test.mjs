import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GatewayStore} from '../src/gateway-store.mjs';
import {DatabaseSync} from 'node:sqlite';

async function fixture(t) {
  const directory=await mkdtemp(join(tmpdir(),'gateway-store-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  return {directory};
}

test('first-run setup token, password authentication, CSRF and sessions survive restart',async t=>{
  const f=await fixture(t);
  let store=await GatewayStore.open(f.directory);
  assert.equal(store.setupRequired(),true);
  const setupToken=(await readFile(store.setupTokenPath,'utf8')).trim();
  assert.ok(setupToken.length>=40);
  await assert.rejects(store.setup('wrong-token','long-enough-password'),/setup token/);
  await assert.rejects(store.setup(setupToken,'short'),/credentials/);
  const session=await store.setup(setupToken,'a-long-local-admin-password');
  assert.equal(store.setupRequired(),false);
  assert.equal(await readFile(store.setupTokenPath,'utf8').then(()=>true,()=>false),false);
  const authenticated=store.authenticate(session.sessionToken);
  assert.ok(authenticated);
  assert.equal(store.verifyCsrf(authenticated,session.csrfToken),true);
  assert.equal(store.verifyCsrf(authenticated,'wrong-csrf'),false);
  await assert.rejects(store.setup(setupToken,'another-long-password'),/already initialized/);
  store.close();

  store=await GatewayStore.open(f.directory);
  assert.ok(store.authenticate(session.sessionToken));
  const login=store.login('a-long-local-admin-password');
  assert.ok(store.authenticate(login.sessionToken));
  assert.throws(()=>store.login('incorrect-password'),/invalid credentials/);
  store.logout(session.sessionToken);
  assert.equal(store.authenticate(session.sessionToken),null);
  store.close();
});

test('upstream secrets are encrypted at rest and never returned by status',async t=>{
  const f=await fixture(t);
  const store=await GatewayStore.open(f.directory);
  const setupToken=(await readFile(store.setupTokenPath,'utf8')).trim();
  await store.setup(setupToken,'a-long-local-admin-password');
  const inventorySecret='inventree-token-never-store-plaintext';
  const aiSecret='ai-key-never-store-plaintext';
  store.setConnection('inventree','https://inventory.example/api',inventorySecret);
  store.setConnection('ai','https://agent.example/v1',aiSecret,'vision-model');
  const status=store.connectionStatus();
  assert.equal(status.inventree.configured,true);
  assert.equal(status.inventree.tokenConfigured,true);
  assert.equal(status.inventree.token,undefined);
  assert.equal(status.ai.model,'vision-model');
  assert.equal(status.ai.apiKeyConfigured,true);
  assert.equal(status.ai.apiKey,undefined);
  assert.deepEqual(store.connection('inventree'),{baseUrl:'https://inventory.example/api/',token:inventorySecret,allowInsecureHttpOnPrivateNetwork:false});
  assert.deepEqual(store.connection('ai'),{baseUrl:'https://agent.example/v1/',model:'vision-model',apiKey:aiSecret,allowInsecureHttpOnPrivateNetwork:false});
  const database=await readFile(join(f.directory,'gateway.sqlite'));
  assert.equal(database.includes(Buffer.from(inventorySecret)),false);
  assert.equal(database.includes(Buffer.from(aiSecret)),false);
  store.deleteConnection('ai');
  assert.equal(store.connection('ai'),null);
  store.close();
});

test('LCSC official API key and secret are encrypted, redacted and quota is durable',async t=>{
  const f=await fixture(t);
  let store=await GatewayStore.open(f.directory);
  const apiKey='synthetic-lcsc-api-key',apiSecret='synthetic-lcsc-api-secret';
  store.setLcscConnection(apiKey,apiSecret);
  const status=store.connectionStatus().lcsc;
  assert.equal(status.configured,true);
  assert.equal(status.apiKeyConfigured,true);
  assert.equal(status.apiSecretConfigured,true);
  assert.equal(status.allowInsecureHttpOnPrivateNetwork,false);
  assert.equal(status.transportMode,'https');
  assert.equal(status.apiKey,undefined);
  assert.equal(status.apiSecret,undefined);
  assert.deepEqual(store.connection('lcsc'),{
    baseUrl:'https://ips.lcsc.com/rest/wmsc2agent/',apiKey,apiSecret,
    allowInsecureHttpOnPrivateNetwork:false
  });
  const database=Buffer.concat([await readFile(join(f.directory,'gateway.sqlite')),await readFile(join(f.directory,'gateway.sqlite-wal')).catch(()=>Buffer.alloc(0))]);
  assert.equal(database.includes(Buffer.from(apiKey)),false);
  assert.equal(database.includes(Buffer.from(apiSecret)),false);
  const start=Date.UTC(2026,11,1,1,0,0);
  for(let i=0;i<180;i++)assert.equal(store.reserveLcscRequest(start+i),true);
  assert.equal(store.reserveLcscRequest(start+181),false);
  store.close();

  store=await GatewayStore.open(f.directory);
  try{
    assert.equal(store.connection('lcsc').apiSecret,apiSecret);
    assert.equal(store.reserveLcscRequest(start+30000),false);
    assert.equal(store.reserveLcscRequest(start+60000),true);
    store.deleteConnection('lcsc');
    assert.equal(store.connection('lcsc'),null);
    assert.equal(store.connectionStatus().lcsc.configured,false);
  }finally{store.close()}
});

test('missing first-run setup token fails closed instead of silently issuing a replacement',async t=>{
  const f=await fixture(t);
  const store=await GatewayStore.open(f.directory);
  await rm(store.setupTokenPath,{force:true});
  store.close();
  await assert.rejects(GatewayStore.open(f.directory),/setup token file is missing/);
});

test('login attempts are throttled by a hashed client identity',async t=>{
  const f=await fixture(t),store=await GatewayStore.open(f.directory);
  const setupToken=(await readFile(store.setupTokenPath,'utf8')).trim();
  await store.setup(setupToken,'a-long-local-admin-password');
  for(let i=0;i<4;i++)assert.throws(()=>store.login('wrong-password','test-client'),/invalid credentials/);
  assert.throws(()=>store.login('wrong-password','test-client'),/login rate limited/);
  assert.throws(()=>store.login('a-long-local-admin-password','test-client'),/login rate limited/);
  assert.ok(store.login('a-long-local-admin-password','different-client'));
  store.close();
});

test('missing encryption key for an existing database fails closed',async t=>{
  const f=await fixture(t),store=await GatewayStore.open(f.directory);
  const setupToken=(await readFile(store.setupTokenPath,'utf8')).trim();
  await store.setup(setupToken,'a-long-local-admin-password');
  store.setConnection('inventree','https://inventory.example/api','saved-inventory-secret');
  store.close();
  const keyPath=join(f.directory,'secret.key');
  await rm(keyPath);
  await assert.rejects(GatewayStore.open(f.directory),/missing while an existing database is present/);
  assert.equal(await readFile(keyPath).then(()=>true,()=>false),false);
});

test('corrupt encryption key fails closed without replacing it',async t=>{
  const f=await fixture(t);
  const store=await GatewayStore.open(f.directory);
  store.close();
  const keyPath=join(f.directory,'secret.key');
  const original=await readFile(keyPath);
  await (await import('node:fs/promises')).writeFile(keyPath,'bad');
  await assert.rejects(GatewayStore.open(f.directory),/encryption key is corrupt/);
  assert.equal((await readFile(keyPath)).toString(),'bad');
  assert.equal(original.length,32);
});


test('v1 database migrates to HTTPS defaults; explicit private HTTP consent is provider-specific and not inherited',async t=>{
  const f=await fixture(t);
  let store=await GatewayStore.open(f.directory);
  const setupToken=(await readFile(store.setupTokenPath,'utf8')).trim();
  const session=await store.setup(setupToken,'a-long-local-admin-password');
  store.setConnection('inventree','https://inventory.example/api','synthetic-inventory-token');
  store.setConnection('ai','https://agent.example/v1','synthetic-ai-key','fixture');
  store.close();
  // Reconstruct the prior schema using a disposable database; preserve all encrypted data.
  const db=new DatabaseSync(join(f.directory,'gateway.sqlite'));
  db.exec('ALTER TABLE gateway_connections DROP COLUMN allow_private_http; PRAGMA user_version=1');
  db.close();

  store=await GatewayStore.open(f.directory);
  try{
    assert.ok(store.authenticate(session.sessionToken));
    assert.equal(store.connection('inventree').token,'synthetic-inventory-token');
    assert.equal(store.connection('inventree').allowInsecureHttpOnPrivateNetwork,false);
    assert.equal(store.connectionStatus().ai.transportMode,'https');
    assert.throws(()=>store.setConnection('inventree','http://192.168.1.25','synthetic-token'),/not permitted/);
    assert.throws(()=>store.setConnection('inventree','http://8.8.8.8','synthetic-token','',true),/not permitted/);
    store.setConnection('inventree','http://192.168.1.25','synthetic-token','',true);
    assert.equal(store.connectionStatus().inventree.transportMode,'private-http');
    assert.match(store.connectionStatus().inventree.risk,/unencrypted/);
    assert.equal(store.connectionStatus().ai.allowInsecureHttpOnPrivateNetwork,false);
    assert.equal(store.connectionStatus().inventree.token,undefined);
    assert.throws(()=>store.setConnection('inventree','http://192.168.1.26','synthetic-token'),/not permitted/);
    assert.equal(store.connection('inventree').baseUrl,'http://192.168.1.25/');
  }finally{store.close()}
  store=await GatewayStore.open(f.directory);
  try{
    assert.equal(store.connection('inventree').allowInsecureHttpOnPrivateNetwork,true);
    store.setConnection('inventree','https://inventory.example','synthetic-token');
    assert.equal(store.connection('inventree').allowInsecureHttpOnPrivateNetwork,false);
    assert.equal(store.connectionStatus().inventree.risk,null);
    store.deleteConnection('inventree');
    assert.equal(store.connectionStatus().inventree.transportMode,'unconfigured');
  }finally{store.close()}
});
