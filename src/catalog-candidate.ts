// Offline candidate review only. Never imported by Gateway or production authorization.
import {validateCatalog, type Catalog, type CatalogField} from './catalog.js';
import {normalizeSI} from './domain.js';
import {snapshotKey} from './approved-snapshot.js';

const record=(x:unknown):Record<string,unknown>=>{if(!x||typeof x!=='object'||Array.isArray(x))throw Error('invalid candidate record');return x as Record<string,unknown>};
const nonblank=(x:unknown,max=4000):x is string=>typeof x==='string'&&!!x.trim()&&x.length<=max&&!/[\u0000-\u001f]/.test(x);
const labels=(s:string)=>s.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
const siUnits=['Ω','F','H','V','W','A'] as const;
const units=new Set([null,...siUnits,'ppm/°C','°C','h','mm','Hz','C','ppm','pF','µW','V AC','V/µs','dB','AWG','mm²']);
const same=(a:unknown,b:unknown)=>snapshotKey(a)===snapshotKey(b);
export function candidateValueRule(f:CatalogField){
 if(f.type==='number')return {representation:'unsigned_decimal',minimum:'0',maximum:null,explicitUnit:true,signedValues:'requires_review'};
 if(f.semantics==='conditioned')return {representation:'raw_with_conditions',conditionRequired:true,scalarComparison:false};
 if(f.type==='enum')return {representation:'raw_classification',allowedValues:null,requiresVocabularyReview:true};
 return {representation:'raw_text',scalarComparison:false};
}
export function auditCatalogCandidate(rawBase:unknown,baseHash:string,rawCandidate:unknown){
 const base=validateCatalog(rawBase),candidate=validateCatalog(rawCandidate),meta=record(record(rawCandidate).candidate),rules=record(meta.valueRules);
 if(!/^[a-f0-9]{64}$/.test(baseHash)||meta.baselineSha256!==baseHash||meta.baselineVersion!==base.catalogVersion||meta.reviewStatus!=='unreviewed_candidate'||meta.productionApproval!==false||candidate.status!=='seed_not_approved_for_production'||!/^1\.0\.0-rc\.[1-9]\d*$/.test(candidate.catalogVersion))throw Error('candidate is stale or not isolated');
 if(!same(record(rawBase).policies,record(rawCandidate).policies)||!same(record(rawBase).storagePolicy,record(rawCandidate).storagePolicy))throw Error('candidate changed operational policies');
 for(const [key,f] of Object.entries(base.fieldDefinitions)){
  const next=candidate.fieldDefinitions[key];
  if(!next||Object.entries(f).some(([k,v])=>!same(v,record(next)[k])))throw Error('existing field changed: '+key);
 }
 for(const cat of base.categories){if(!same(cat,candidate.categories.find(x=>x.key===cat.key)))throw Error('existing category changed: '+cat.key)}
 const used=new Set<string>();
 const pairCount=candidate.categories.reduce((n,cat)=>n+cat.parameters.length,0);
 for(const cat of candidate.categories){
  if(cat.identityPolicy.genericPooling||cat.source.provider!=='LCSC'||new URL(cat.source.url).hostname!=='www.lcsc.com')throw Error('invalid candidate category scope');
  const claimed=new Map<string,string>();
  for(const key of cat.parameters){
   used.add(key);
   const f=candidate.fieldDefinitions[key];
   for(const label of [f.labelZh,f.labelEn,...f.aliases??[]]){
    if(!nonblank(label,250))throw Error('invalid field label');
    const norm=labels(label),existing=claimed.get(norm);
    if(existing&&existing!==key)throw Error('category alias collision: '+cat.key+'/'+key);
    claimed.set(norm,key);
   }
  }
 }
 for(const f of Object.values(candidate.fieldDefinitions)){
  if(!used.has(f.key)||!f.semantics||f.nullable!==true||!units.has(f.unit)||!same(rules[f.key],candidateValueRule(f)))throw Error('unreviewable field: '+f.key);
  if(f.type==='number'&&!([...siUnits,'mm'] as (string|null)[]).includes(f.unit))throw Error('unsupported scalar unit');
  if(f.semantics==='conditioned'&&f.type!=='string')throw Error('conditioned scalar prohibited');
 }
 if(Object.keys(rules).length!==Object.keys(candidate.fieldDefinitions).length)throw Error('unexpected value rule');
 const counts=(c:Catalog)=>({categories:c.categories.length,fields:Object.keys(c.fieldDefinitions).length,pairs:c.categories.reduce((n,cat)=>n+cat.parameters.length,0),semanticAnnotated:Object.values(c.fieldDefinitions).filter(f=>f.semantics).length});
 return {baseline:counts(base),candidate:counts(candidate),pairCount,addedCategories:candidate.categories.filter(cat=>!base.categories.some(c=>c.key===cat.key)).map(cat=>cat.key),addedFields:Object.keys(candidate.fieldDefinitions).filter(k=>!Object.hasOwn(base.fieldDefinitions,k)),annotatedFields:Object.values(candidate.fieldDefinitions).filter(f=>Object.hasOwn(base.fieldDefinitions,f.key)&&!base.fieldDefinitions[f.key].semantics).map(f=>f.key),productionApproval:false as const};
}
type Kind='unknown'|'rating'|'nominal'|'classification'|'conditioned'|'measured';
type Limits={lower:string;upper:string;unit:string};
export type CandidateObservation={kind:Kind;rawValue:string|null;conditions?:string;limits?:Limits};
const unknownToken=/^(?:-|—|n\/a|na|unknown|null|未知|无资料|未识别)$/i;
const decimal=/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
function compareDecimal(a:string,b:string){
 const scale=Math.max(a.split('.')[1]?.length??0,b.split('.')[1]?.length??0);
 const integer=(s:string)=>{const negative=s.startsWith('-'),[whole,frac='']=s.replace(/^-/,'').split('.');const value=BigInt(whole+frac.padEnd(scale,'0'));return negative?-value:value};
 return integer(a)<=integer(b);
}
function checkedLimits(l:Limits){
 if(!l||!nonblank(l.lower,64)||!nonblank(l.upper,64)||!decimal.test(l.lower)||!decimal.test(l.upper)||!nonblank(l.unit,20)||(!units.has(l.unit)&&!['%','%RH','nm','mcd','°','hPa','A²s','V DC','V rms','s'].includes(l.unit))||!compareDecimal(l.lower,l.upper))throw Error('invalid ordered limits');
 return structuredClone(l);
}
// A raw observation is a review candidate, not an approved inventory parameter.
// Measured values are separate evidence and cannot feed the standard mapping.
export function reviewCandidateObservation(catalog:Catalog,categoryKey:string,fieldKey:string,o:CandidateObservation){
 const category=catalog.categories.find(c=>c.key===categoryKey);
 if(!category?.parameters.includes(fieldKey))throw Error('unmapped candidate field');
 const f=catalog.fieldDefinitions[fieldKey];if(!f.semantics)throw Error('unreviewed semantics');
 if(!o||!['unknown','rating','nominal','classification','conditioned','measured'].includes(o.kind))throw Error('invalid observation kind');
 if(o.kind==='unknown'){
  if(o.rawValue!==null||o.conditions!==undefined||o.limits!==undefined||!f.nullable)throw Error('unknown must be null');
  return {status:'unknown',standardValue:null,rawValue:null,requiresReview:true,productionApproval:false} as const;
 }
 if(!nonblank(o.rawValue)||unknownToken.test(o.rawValue.trim()))throw Error('explicit known raw value required');
 if(o.conditions!==undefined&&!nonblank(o.conditions,2000))throw Error('invalid conditions');
 const limits=o.limits===undefined?undefined:checkedLimits(o.limits);
 if(o.kind==='measured'){
  if(!o.conditions)throw Error('measured observation requires conditions');
  return {status:'measurement-only',standardValue:null,rawValue:o.rawValue,conditions:o.conditions,limits,requiresReview:true,productionApproval:false} as const;
 }
 if(o.kind!==f.semantics||o.kind==='conditioned'&&!o.conditions||limits&&o.kind!=='conditioned')throw Error('observation semantics mismatch or missing conditions');
 let value=o.rawValue.trim();
 if(f.type==='number'){
  // Current runtime normalizer is unsigned. Signed or qualified ratings are
  // intentionally blocked for review, not coerced or stripped of polarity.
  if(o.conditions)throw Error('qualified scalar requires semantic review');
  if(siUnits.includes(f.unit as typeof siUnits[number]))value=normalizeSI(value,f.unit as typeof siUnits[number]);
  else if(f.unit==='mm'){
   if(!/^\+?(?:\d+(?:\.\d+)?|\.\d+)\s*mm$/.test(value))throw Error('invalid dimensional scalar');
   // Match existing runtime mapping: keep explicit dimension text.
  }else throw Error('unsupported scalar unit');
 }
 return {status:f.type==='enum'?'vocabulary-review':'candidate',standardValue:value,rawValue:o.rawValue,conditions:o.conditions,limits,requiresReview:true,productionApproval:false} as const;
}
