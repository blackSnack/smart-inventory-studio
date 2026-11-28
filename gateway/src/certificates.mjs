import {randomUUID, createPrivateKey, X509Certificate} from 'node:crypto';
import {lstat, mkdir, open, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {isIP} from 'node:net';
import {isPrivateOrLoopbackAddress} from './network-address.mjs';
import {join, resolve} from 'node:path';
import {runOpenSsl} from './openssl.mjs';
import {securePrivateDirectory,writePrivateFile} from './private-storage.mjs';

const SERVER_AUTH = '1.3.6.1.5.5.7.3.1';
const CA_DAYS = 3650;
const LEAF_DAYS = 397;


function fingerprint(cert) {
  return cert.fingerprint256.replaceAll(':', '').toUpperCase();
}

function validNow(cert, now) {
  return Date.parse(cert.validFrom) <= now && now < Date.parse(cert.validTo);
}

function validateCa(certBytes, keyBytes, now) {
  let cert;
  try {
    cert = new X509Certificate(certBytes);
    if (!cert.ca || !cert.checkPrivateKey(createPrivateKey(keyBytes)) || !cert.verify(cert.publicKey) ||
        !validNow(cert, now)) throw new Error('invalid CA');
  } catch {
    throw new Error('Local CA is corrupt, mismatched or expired; refusing silent replacement. Explicit recovery is required.');
  }
  return cert;
}

function validateLeaf(certBytes, keyBytes, ca, host, now) {
  try {
    const leaf = new X509Certificate(certBytes);
    const key = createPrivateKey(keyBytes);
    const sanMatches = isIP(host) ? !!leaf.checkIP(host) : !!leaf.checkHost(host);
    if (leaf.ca || !sanMatches || !leaf.checkPrivateKey(key) || !leaf.verify(ca.publicKey) ||
        !validNow(leaf, now) || (leaf.keyUsage && !leaf.keyUsage.includes(SERVER_AUTH))) return null;
    return leaf;
  } catch {
    return null;
  }
}


async function createRoot(directory, tlsConfig) {
  const temporary = join(directory, '.root-' + randomUUID());
  await mkdir(temporary, {mode: 0o700});
  try {
    await runOpenSsl(tlsConfig.opensslPath, ['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:3072','-out','root-ca.key'], temporary,tlsConfig.opensslConfigPath);
    await runOpenSsl(tlsConfig.opensslPath, ['req','-x509','-new','-key','root-ca.key','-sha256','-days',String(CA_DAYS),
      '-out','root-ca.crt','-subj','/CN=Smart Inventory Local Gateway Root CA',
      '-addext','basicConstraints=critical,CA:TRUE,pathlen:0',
      '-addext','keyUsage=critical,keyCertSign,cRLSign',
      '-addext','subjectKeyIdentifier=hash'], temporary, tlsConfig.opensslConfigPath);
    const key = await readFile(join(temporary,'root-ca.key'));
    const cert = await readFile(join(temporary,'root-ca.crt'));
    validateCa(cert,key,Date.now());
    await writePrivateFile(join(directory,'root-ca.key'),key);
    await writeFile(join(directory,'root-ca.crt'),cert,{flag:'wx'});
  } finally {
    await rm(temporary,{recursive:true,force:true});
  }
}

async function createLeaf(directory, tlsConfig, host) {
  const temporary = join(directory, '.leaf-' + randomUUID());
  await mkdir(temporary,{mode:0o700});
  try {
    const san = isIP(host) ? 'IP.1 = ' + host : 'DNS.1 = ' + host;
    const extension = [
      '[server_cert]',
      'basicConstraints=critical,CA:FALSE',
      'keyUsage=critical,digitalSignature,keyEncipherment',
      'extendedKeyUsage=serverAuth',
      'subjectKeyIdentifier=hash',
      'authorityKeyIdentifier=keyid,issuer',
      'subjectAltName=@alt_names',
      '[alt_names]',
      san,
      ''
    ].join('\n');
    await writeFile(join(temporary,'server.ext'),extension,{flag:'wx'});
    await runOpenSsl(tlsConfig.opensslPath,['genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-out','server.key'],temporary,tlsConfig.opensslConfigPath);
    await runOpenSsl(tlsConfig.opensslPath,['req','-new','-key','server.key','-out','server.csr','-subj','/CN='+host],temporary,tlsConfig.opensslConfigPath);
    await runOpenSsl(tlsConfig.opensslPath,['x509','-req','-in','server.csr','-CA',join(directory,'root-ca.crt'),
      '-CAkey',join(directory,'root-ca.key'),'-CAcreateserial','-out','server.crt','-days',String(LEAF_DAYS),
      '-sha256','-extfile','server.ext','-extensions','server_cert'],temporary,tlsConfig.opensslConfigPath);
    const cert = await readFile(join(temporary,'server.crt'));
    const key = await readFile(join(temporary,'server.key'));
    const ca = new X509Certificate(await readFile(join(directory,'root-ca.crt')));
    if (!validateLeaf(cert,key,ca,host,Date.now())) throw new Error('Generated TLS server certificate failed validation');
    await writePrivateFile(join(directory,'server.key.next'),key,{exclusive:false});
    await writeFile(join(directory,'server.crt.next'),cert,{flag:'w'});
    await rename(join(directory,'server.key.next'),join(directory,'server.key'));
    await rename(join(directory,'server.crt.next'),join(directory,'server.crt'));
  } finally {
    await rm(temporary,{recursive:true,force:true});
    await rm(join(directory,'server.key.next'),{force:true});
    await rm(join(directory,'server.crt.next'),{force:true});
  }
}

async function withCertificateLock(directory, action) {
  const lockPath = join(directory,'.certificate.lock');
  const started = Date.now();
  let handle;
  while (!handle) {
    try {
      handle = await open(lockPath,'wx',0o600);
    } catch (error) {
      // Windows can return EPERM/EBUSY while another initializer releases
      // its lock. Never treat these errors as ownership or remove its lock.
      const busy=error?.code==='EEXIST'||process.platform==='win32'&&['EPERM','EBUSY'].includes(error?.code);
      if (!busy) throw error;
      if (Date.now()-started > 30000) {
        throw new Error('Gateway certificate lock is busy or stale; confirm no Gateway process is running before removing .certificate.lock',{cause:error});
      }
      await new Promise(resolve=>setTimeout(resolve,100));
    }
  }
  try {
    try { await handle.writeFile(JSON.stringify({pid:process.pid,createdAt:new Date().toISOString()})); }
    finally { await handle.close(); }
    return await action();
  } finally { await rm(lockPath,{force:true}); }
}

export async function ensureLocalCertificates(config, now) {
  const host = config.host;
  if (!isPrivateOrLoopbackAddress(host)) throw new Error('TLS certificate host must be a private or loopback IP address');
  const directory = resolve(config.dataDir,'tls');
  await securePrivateDirectory(directory);
  return withCertificateLock(directory,async()=>{
  const caCertPath = join(directory,'root-ca.crt');
  const caKeyPath = join(directory,'root-ca.key');
  const serverCertPath = join(directory,'server.crt');
  const serverKeyPath = join(directory,'server.key');
  const [hasCaCert,hasCaKey] = await Promise.all([caCertPath,caKeyPath].map(async path => {
    try { await lstat(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  }));
  if (hasCaCert !== hasCaKey) throw new Error('Local CA is incomplete; refusing silent replacement. Explicit recovery is required.');
  if (!hasCaCert) await createRoot(directory,config.tls);

  // Capture wall-clock time after waiting for the lock and after first-time CA creation.
  // Capturing it at function entry can predate the freshly issued certificate's notBefore.
  const validationTime = now ?? Date.now();
  const ca = validateCa(await readFile(caCertPath),await readFile(caKeyPath),validationTime);
  let leaf = null;
  try {
    const [cert,key] = await Promise.all([readFile(serverCertPath),readFile(serverKeyPath)]);
    leaf = validateLeaf(cert,key,ca,host,validationTime);
  } catch {}
  const renewBeforeDays = config.tls.renewBeforeDays ?? 30;
  if (!leaf || Date.parse(leaf.validTo) - validationTime <= renewBeforeDays * 86400000) {
    await createLeaf(directory,config.tls,host);
    leaf = new X509Certificate(await readFile(serverCertPath));
  }
  return {caCertPath,caKeyPath,caFingerprint:fingerprint(ca),certPath:serverCertPath,keyPath:serverKeyPath,
    leafFingerprint:fingerprint(leaf),leafValidTo:leaf.validTo};
  });
}

export async function exportLocalCa({caCertPath,outDir}) {
  const ca = new X509Certificate(await readFile(caCertPath));
  if (!ca.ca) throw new Error('Refusing to export a non-CA certificate');
  const directory = resolve(outDir);
  await mkdir(directory,{recursive:true});
  const certificatePath = join(directory,'smart-inventory-local-ca.crt');
  const profilePath = join(directory,'smart-inventory-local-ca.mobileconfig');
  const uuid = randomUUID().toUpperCase();
  const escapeXml = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;')
    .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&apos;");
  const data = ca.raw.toString('base64').match(/.{1,64}/g).join('\n');
  const profile = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadCertificateFileName</key><string>SmartInventoryLocalCA.cer</string>
      <key>PayloadContent</key><data>
${data}
      </data>
      <key>PayloadDescription</key><string>${escapeXml('Local CA certificate. Verify the SHA-256 fingerprint with the Gateway administrator before installation.')}</string>
      <key>PayloadDisplayName</key><string>Smart Inventory Local CA</string>
      <key>PayloadIdentifier</key><string>com.smartinventory.gateway.rootca</string>
      <key>PayloadType</key><string>com.apple.security.root</string>
      <key>PayloadUUID</key><string>${uuid}</string>
      <key>PayloadVersion</key><integer>1</integer>
    </dict>
  </array>
  <key>PayloadDescription</key><string>Installs the Smart Inventory local root CA. Full trust must be enabled manually in iOS Settings.</string>
  <key>PayloadDisplayName</key><string>Smart Inventory Gateway CA</string>
  <key>PayloadIdentifier</key><string>com.smartinventory.gateway.ca.profile</string>
  <key>PayloadOrganization</key><string>Smart Inventory Studio</string>
  <key>PayloadRemovalDisallowed</key><false/>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadUUID</key><string>${randomUUID().toUpperCase()}</string>
  <key>PayloadVersion</key><integer>1</integer>
</dict>
</plist>
`;
  await writeFile(certificatePath,await readFile(caCertPath),{flag:'w'});
  await writeFile(profilePath,profile,{flag:'w'});
  return {certificatePath,profilePath,fingerprint:fingerprint(ca)};
}
