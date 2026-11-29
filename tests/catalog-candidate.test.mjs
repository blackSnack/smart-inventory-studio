import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {auditCatalogCandidate,reviewCandidateObservation} from '../dist/catalog-candidate.js';
import {validateCatalog,categoryPolicy} from '../dist/catalog.js';
import {canonicalFields} from '../dist/identity-resolution.js';
import {planParameterMapping,mapParameterValues} from '../dist/parameter-mapping.js';
import {reviewEnrichment,approvedEnrichment} from '../dist/enrichment-review.js';
import {catalogCoverage} from '../dist/catalog-coverage.js';
import {reviewCatalogFreeze} from '../dist/catalog-freeze-review.js';
import {authorizeProductionNativeTarget} from '../dist/native-production-authorization.js';
import {runAiDraftRoute} from '../gateway/src/ai-draft-routes.mjs';
const root=new URL('../catalog/',import.meta.url),folder=new URL('candidates/1.0.0-rc.1/',root);
const read=(path,dir=folder)=>JSON.parse(readFileSync(new URL(path,dir),'utf8'));
const hash=dir=>createHash('sha256').update(readFileSync(new URL('electronic-parts.json',dir))).digest('hex');
const base=read('electronic-parts.json',root),c=read('electronic-parts.json'),baseHash=hash(root),candidateHash=hash(folder);
test('candidate exact bytes and additive stable keys; active seed unchanged and isolated',async()=>{
 for(const dir of [root,folder])assert.equal(readFileSync(new URL('SHA256SUMS',dir),'utf8').trim(),hash(dir)+'  electronic-parts.json');
 const a=auditCatalogCandidate(base,baseHash,c),d=read('diff.json');
 assert.deepEqual(a.baseline,{categories:19,fields:111,pairs:191,semanticAnnotated:44});
 assert.deepEqual(a.candidate,{categories:24,fields:137,pairs:241,semanticAnnotated:137});
 assert.deepEqual(a.addedFields,d.addedFields);assert.deepEqual(a.addedCategories,d.addedCategories);assert.equal(d.candidateSha256,candidateHash);
 assert.equal(base.catalogVersion,'0.5.0-draft');assert.equal(c.catalogVersion,'1.0.0-rc.1');
 for(const cat of c.categories)assert.equal(categoryPolicy(validateCatalog(c),cat.key).genericPooling,false);
 await assert.rejects(authorizeProductionNativeTarget('https://inventory.example/',c,{},true),/freeze is required/);
});
test('candidate fails on removed keys, altered old unit/type, aliases, policy, stale hash, unsafe range rules or false approval',()=>{
 for(const change of [
  x=>delete x.fieldDefinitions.package,
  x=>x.fieldDefinitions.resistance.unit='kΩ',
  x=>x.fieldDefinitions.resistance.type='string',
  x=>x.fieldDefinitions.tvs_clamping_at_pulse.aliases.push('VRWM'),
  x=>x.fieldDefinitions.tvs_standoff_voltage.unit='mV',
  x=>x.fieldDefinitions.tvs_clamping_at_pulse.type='number',
  x=>x.candidate.valueRules.tvs_standoff_voltage.minimum='-1',
  x=>x.candidate.valueRules.extra={},
  x=>x.candidate.baselineSha256='0'.repeat(64),
  x=>x.candidate.productionApproval=true,
  x=>x.status='approved_for_production',
  x=>x.categories.at(-1).identityPolicy.genericPooling=true,
  x=>x.policies.unknownValue=0
 ]){const bad=structuredClone(c);change(bad);assert.throws(()=>auditCatalogCandidate(base,baseHash,bad))}
});
test('observation review keeps unknown, measurement, ratings and conditioned ranges distinct',()=>{
 const t=(key,o,cat='diode.tvs')=>reviewCandidateObservation(c,cat,key,o);
 assert.equal(t('tvs_standoff_voltage',{kind:'rating',rawValue:'16 V'}).standardValue,'16');
 assert.equal(t('tvs_standoff_voltage',{kind:'unknown',rawValue:null}).standardValue,null);
 assert.equal(t('tvs_standoff_voltage',{kind:'measured',rawValue:'15.8 V',conditions:'synthetic bench, 25°C'}).status,'measurement-only');
 assert.equal(t('tvs_standoff_voltage',{kind:'measured',rawValue:'15.8 V',conditions:'synthetic bench'}).standardValue,null);
 const raw='26 V @ 23.1 A, 10/1000 µs',conditioned=t('tvs_clamping_at_pulse',{kind:'conditioned',rawValue:raw,conditions:'pulse waveform and current'});
 assert.equal(conditioned.standardValue,raw);
 assert.equal(t('output_voltage_range',{kind:'conditioned',rawValue:'-12 V to -5 V',conditions:'synthetic load',limits:{lower:'-12',upper:'-5',unit:'V'}},'regulator.switching').status,'candidate');
 for(const o of [{kind:'unknown',rawValue:'0'},{kind:'rating',rawValue:'unknown'},{kind:'rating',rawValue:'16'},{kind:'rating',rawValue:'-16 V'},{kind:'rating',rawValue:'16 A'},{kind:'rating',rawValue:'16 V @ 25°C'},{kind:'rating',rawValue:'16 V',conditions:'test current'},{kind:'nominal',rawValue:'16 V'},{kind:'measured',rawValue:'16 V'}])assert.throws(()=>t('tvs_standoff_voltage',o));
 assert.throws(()=>t('tvs_clamping_at_pulse',{kind:'conditioned',rawValue:'26 V'}));
 assert.throws(()=>t('tvs_clamping_at_pulse',{kind:'rating',rawValue:'26 V'}));
 assert.throws(()=>t('led_wavelength_range',{kind:'conditioned',rawValue:'475–460 nm',conditions:'synthetic current',limits:{lower:'475',upper:'460',unit:'nm'}},'led.indicator'));
 assert.throws(()=>t('led_wavelength_range',{kind:'conditioned',rawValue:'460–475 nm',conditions:'synthetic current',limits:{lower:'460',upper:'475',unit:'V/invalid'}},'led.indicator'));
});
test('every candidate category resolves allowed keys, unknowns and explicit template mappings without alias auto-binding',()=>{
 for(const cat of c.categories){
  const key=cat.parameters[0],f=c.fieldDefinitions[key],remote=[{id:'100',name:f.labelEn,unit:f.unit,type:f.type}];
  const mapping={categoryKey:cat.key,remoteCategoryId:'1',templates:{}};
  const unknown=canonicalFields(cat.key,{},c);assert.equal(Object.keys(unknown).length,cat.parameters.length);assert.ok(Object.values(unknown).every(v=>v===null));
  assert.equal(planParameterMapping(c,mapping,remote).find(x=>x.key===key).status,'review');
  assert.equal(planParameterMapping(c,{...mapping,templates:{[key]:'100'}},remote).find(x=>x.key===key).status,'reuse');
  assert.equal(planParameterMapping(c,{...mapping,templates:{[key]:'100'}},[{...remote[0],unit:'bad'}]).find(x=>x.key===key).status,'review');
 }
 const cat='diode.tvs',key='tvs_standoff_voltage',f=c.fieldDefinitions[key],value=canonicalFields(cat,{[key]:'16 V',tvs_clamping_at_pulse:'26 V @ 23.1 A'},c);
 const remote=[{id:'5',name:'VRWM',unit:f.unit,type:f.type}],mapping={categoryKey:cat,remoteCategoryId:'1',templates:{}};
 assert.equal(value[key],'16');assert.equal(value.tvs_clamping_at_pulse,'26 V @ 23.1 A');
 assert.throws(()=>mapParameterValues(c,mapping,remote,{[key]:'16 V'}));
 assert.deepEqual(mapParameterValues(c,{...mapping,templates:{[key]:'5'}},remote,{[key]:'16 V'}),[{templateId:'5',value:'16 V'}]);
});
test('synthetic Gateway draft contract uses candidate allowed keys and strips fabricated retrieval evidence',async()=>{
 const input={name:'Synthetic TVS',category:'diode.tvs',manufacturer:'Fixture',mpn:'FIX-TVS',known:{tvs_standoff_voltage:null},allowedKeys:['tvs_standoff_voltage']};
 let calls=0;
 const transport={async request(path,options){
  calls++;assert.equal(path,'chat/completions');assert.equal(options.method,'POST');
  const context=JSON.parse(JSON.parse(options.body).messages[1].content);assert.deepEqual(context.allowedKeys,input.allowedKeys);assert.equal(context.partId,undefined);
  return Response.json({choices:[{message:{content:JSON.stringify({suggestions:[{key:'tvs_standoff_voltage',value:'16 V',evidence:[{url:'https://fabricated.example/a',locator:'table'}]}]})}}]});
 }};
 const run=(body,provider=transport)=>runAiDraftRoute({path:'/api/v1/enrichment/suggest',body:Buffer.from(JSON.stringify(body)),contentType:'application/json',catalog:c,baseUrl:'https://agent.example/v1/',model:'fixture',transport:provider});
 const result=await run(input);assert.equal(result.retrievalVerified,false);assert.equal(result.writeEnabled,false);assert.equal(result.retrievalSupported,false);
 assert.deepEqual(result.suggestions,[{key:'tvs_standoff_voltage',value:'16 V',evidence:[],sourceStatus:'unverified'}]);
 const reviewed=reviewEnrichment({},input.allowedKeys,result.suggestions);assert.equal(reviewed[0].status,'unsupported');assert.throws(()=>approvedEnrichment(reviewed,input.allowedKeys));
 await assert.rejects(run({...input,allowedKeys:['rated_voltage']}),e=>e.code==='INVALID_AI_INPUT');assert.equal(calls,1);
});
test('synthetic coverage counts are not actual inventory; full mapping cannot freeze candidate without field review',()=>{
 const aggregate={catalogVersion:c.catalogVersion,catalogSha256:candidateHash,categories:[...c.categories.map((cat,i)=>({categoryRef:'cat-'+(i+1),catalogKey:cat.key,partCount:1})),{categoryRef:'cat-25',catalogKey:null,partCount:3},{categoryRef:'cat-26',catalogKey:'not.a.category',partCount:2}]};
 const cov=catalogCoverage(c,candidateHash,aggregate);
 assert.equal(cov.mappedParts,24);assert.equal(cov.totalParts,29);assert.equal(cov.partCoveragePercent,82.75);assert.equal(cov.productionApproval,false);
 assert.throws(()=>catalogCoverage(c,candidateHash,{...aggregate,catalogSha256:baseHash}));
 const all={...aggregate,categories:aggregate.categories.slice(0,24)},review=reviewCatalogFreeze(c,candidateHash,{catalogVersion:c.catalogVersion,catalogSha256:candidateHash,visibilityConfirmed:true,coverage:all,fieldReviews:[],exclusions:[]});
 assert.equal(review.status,'incomplete');assert.equal(review.requiredFieldReviewCount,241);assert.equal(review.missingFields.length,241);assert.equal(review.productionApproval,false);
});
