import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const rootDir=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const pwaScript=join(rootDir,'web','scripts','pwa.mjs');

test('pwa.mjs emits POSIX forward-slash URLs and excludes sw.js and version.json on all platforms',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'studio-pwa-sw-'));
  t.after(async()=>{await rm(dir,{recursive:true,force:true})});
  await mkdir(join(dir,'dist','assets'),{recursive:true});
  await writeFile(join(dir,'package.json'),JSON.stringify({version:'0.3.40'}));
  await writeFile(join(dir,'release-history.json'),JSON.stringify([{version:'0.3.40',title:'Synthetic test release',changes:['Verify POSIX SW paths']}]));
  await writeFile(join(dir,'dist','index.html'),'<!doctype html><html><body>Studio</body></html>');
  await writeFile(join(dir,'dist','assets','app.js'),'console.log("ok");\n');
  await writeFile(join(dir,'dist','sw.js'),'// stale worker\n');

  execFileSync(process.execPath,[pwaScript,'--gateway'],{cwd:dir,stdio:'pipe',windowsHide:true});

  const sw=await readFile(join(dir,'dist','sw.js'),'utf8');
  const match=sw.match(/const URLS=(\[[^\]]*\])/);
  assert.ok(match,'URLS array should be present in generated sw.js');
  const urls=JSON.parse(match[1]);
  assert.ok(urls.includes('./assets/app.js'));
  assert.ok(urls.includes('./icons/icon-192.png'));
  assert.ok(urls.includes('./icons/icon-512.png'));
  assert.ok(urls.includes('./index.html'));
  assert.ok(urls.includes('./gateway-build.json'));
  assert.equal(urls.some(u=>u.includes('\\')),false,'URLS must not contain backslashes');
  assert.equal(urls.includes('./version.json'),false,'version.json must not be precached');
  assert.equal(urls.includes('./sw.js'),false,'sw.js must not be precached');
});
