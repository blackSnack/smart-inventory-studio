import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeImportColumns,defaultNativeImportMapping,nativeImportPreview,nativeImportIpnExists,selectNativeImportRows} from '../dist/native-batch-import.js';
test('mapped CSV retains quoted fields, rejects duplicates and requires explicit unknown column mapping',()=>{
 const csv='PN,Name,description,extra\nA,one,"a,b",x\nD,two,,\nd,three,,\nB,,,\nE,five,,';
 const {headers}=nativeImportColumns(csv);
 assert.deepEqual(defaultNativeImportMapping(headers),['','name','description','']);
 assert.throws(()=>nativeImportPreview(csv,['ipn','name','description','']));
 const rows=nativeImportPreview(csv,['ipn','name','description','ignore']);
 assert.deepEqual(rows.map(r=>r.status),['unchecked','invalid','invalid','invalid','unchecked']);
 assert.equal(rows[0].description,'a,b');
 rows[0].status='available';rows[4].status='unknown';
 assert.deepEqual(selectNativeImportRows(rows,[2]),[{ipn:'A',name:'one',description:'a,b'}]);
 assert.throws(()=>selectNativeImportRows(rows,[2,6]));
 assert.throws(()=>selectNativeImportRows(rows,[2,2]));
});
test('exact IPN lookup distinguishes absence, existing and failed/malformed reads',async()=>{
 for(const api of [232,570]){
  const list=async(path,params)=>{assert.equal(path,'api/part/');assert.deepEqual(params,{IPN:'A'});return [{pk:api,IPN:'A'}]};
  assert.equal(await nativeImportIpnExists('A',list),true);
  assert.equal(await nativeImportIpnExists('A',async()=>[]),false);
  for(const rows of [[{pk:1,IPN:'B'}],[{pk:1,IPN:'A'},{pk:1,IPN:'A'}],[{IPN:'A'}]])await assert.rejects(nativeImportIpnExists('A',async()=>rows));
  await assert.rejects(nativeImportIpnExists('A',async()=>{throw Error('HTTP 503')}));
 }
});
