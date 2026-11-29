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
import {InvenTreeAssociationReader} from '../dist/inventree-association-read.js';
import {photoInheritanceFields,planPhotoInheritance} from '../dist/photo-create-inheritance.js';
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
  const mapping={categoryKey:cat.key,remoteCategoryId:'1',templates:{}};
  const unknown=canonicalFields(cat.key,{},c);assert.equal(Object.keys(unknown).length,cat.parameters.length);assert.ok(Object.values(unknown).every(v=>v===null));
  const remote=cat.parameters.map((key,i)=>{const f=c.fieldDefinitions[key];return {id:String(i+100),name:f.labelEn,unit:f.unit,type:f.type}});
  const confirmed=Object.fromEntries(cat.parameters.map((key,i)=>[key,remote[i].id]));
  assert.ok(planParameterMapping(c,mapping,remote).every(x=>x.status==='review'));
  assert.ok(planParameterMapping(c,{...mapping,templates:confirmed},remote).every(x=>x.status==='reuse'));
  for(const [i,key] of cat.parameters.entries()){
   const wrong=remote.map((r,j)=>i===j?{...r,unit:'bad'}:r);
   assert.equal(planParameterMapping(c,{...mapping,templates:confirmed},wrong).find(x=>x.key===key).status,'review');
  }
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

test('candidate public vocabulary ledger covers every new pair but grants no review',()=>{
 const e=read('source-evidence.json'),added=new Set(read('diff.json').addedCategories);
 assert.equal(e.catalogVersion,c.catalogVersion);assert.equal(e.catalogSha256,candidateHash);assert.equal(e.productionApproval,false);
 const expected=c.categories.filter(cat=>added.has(cat.key)).flatMap(cat=>cat.parameters.map(k=>cat.key+'/'+k)).sort();
 assert.equal(expected.length,50);
 assert.deepEqual(e.fieldPairs.map(p=>p.categoryKey+'/'+p.fieldKey).sort(),expected);
 for(const p of e.fieldPairs){assert.equal(p.reviewed,false);assert.ok(['vocabulary-observed','proposed-not-observed'].includes(p.status));assert.equal(p.sourceUrl,c.categories.find(cat=>cat.key===p.categoryKey).source.url)}
 assert.ok(e.fieldPairs.some(p=>p.fieldKey==='rated_ac_voltage'&&p.status==='proposed-not-observed'));
});
test('232 and 570 association adapters preserve candidate scalar types only with explicit review; photo inheritance needs evidence',async()=>{
 for(const apiVersion of [232,570]){
  const legacy=apiVersion===232,cat=c.categories.find(x=>x.key==='diode.tvs'),categoryId='1';
  const keys=['tvs_standoff_voltage','tvs_clamping_at_pulse'],defs=keys.map(k=>c.fieldDefinitions[k]);
  const templatePath=legacy?'/api/part/parameter/template/':'/api/parameter/template/';
  const templates=defs.map((f,i)=>({pk:i+10,name:f.labelEn,units:f.unit??'',checkbox:false,choices:'',...(legacy?{}:{model_type:'part.part',enabled:true,selectionlist:null})}));
  const relationRows=templates.map((t,i)=>({pk:i+1,category:1,[legacy?'parameter_template':'template']:t.pk}));
  const schema={openapi:'3.0.0',paths:{'/api/part/category/':{get:{}},[templatePath]:{get:{}},'/api/part/category/parameters/':{get:{}}}};
  const requests=[];
  const request=async(input,init)=>{
   const u=new URL(input),path=u.pathname;requests.push([path,u.search]);
   assert.equal(init?.method??'GET','GET');
   if(path==='/api/schema/')return Response.json(schema);
   if(path==='/api/part/category/')return Response.json([{pk:1,name:cat.labelZh,parent:null}]);
   if(path===templatePath){assert.equal(u.searchParams.get('for_model'),legacy?null:'part.part');return Response.json(templates)}
   if(path==='/api/part/category/parameters/')return Response.json(relationRows);
   throw Error('unexpected synthetic endpoint '+path);
  };
  const reader=await InvenTreeAssociationReader.open('https://inventory.example/','synthetic',request),scope='synthetic-'+apiVersion;
  const before=await reader.readCandidate(scope);
  assert.equal(before.complete,false);assert.ok(before.templates.every(t=>t.type==='unknown'));
  const mapping={categoryKey:cat.key,remoteCategoryId:categoryId,templates:Object.fromEntries(keys.map((k,i)=>[k,String(templates[i].pk)]))};
  assert.ok(planParameterMapping(c,mapping,before.templates).filter(p=>keys.includes(p.key)).every(p=>p.status==='review'));
  const scalarReviews=defs.map((f,i)=>({templateId:String(templates[i].pk),name:f.labelEn,unit:f.unit,type:f.type,confirmed:true}));
  const after=await reader.readCandidate(scope,scalarReviews);
  assert.equal(after.complete,false);
  assert.ok(planParameterMapping(c,mapping,after.templates).filter(p=>keys.includes(p.key)).every(p=>p.status==='reuse'));
  await assert.rejects(reader.readCandidate(scope,[{...scalarReviews[0],unit:'A'}]));
  const draft={name:'Synthetic TVS',manufacturer:null,mpn:null,supplier:null,sku:null,category:cat.key,parameters:{tvs_standoff_voltage:'16 V',tvs_clamping_at_pulse:'26 V @ 23.1 A'},sourceUrls:[],datasheetUrl:null,imageUrl:null};
  const fields=photoInheritanceFields(c,draft,categoryId,before);
  assert.deepEqual(fields.map(f=>f.choices.map(t=>t.templateId)),[['10'],['11']]);
  const reviews=keys.map((key,i)=>({key,include:true,templateId:String(i+10)}));
  assert.throws(()=>planPhotoInheritance('created','FIX',categoryId,cat.key,fields,reviews,()=>crypto.randomUUID()));
  const proposals=planPhotoInheritance('created','FIX',categoryId,cat.key,fields,reviews.map(r=>({...r,evidence:[{url:'https://example.test/synthetic',locator:'Synthetic fixture only'}]})),()=>crypto.randomUUID());
  assert.equal(proposals.length,2);assert.ok(proposals.every(p=>p.kind==='after-part-enrichment'&&p.createId==='created'));
  assert.ok(requests.some(([path])=>path===templatePath));
 }
});
