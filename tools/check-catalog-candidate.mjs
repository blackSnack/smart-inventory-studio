// Explicit offline checker. No host discovery, network, inventory or catalog writes.
import {readFileSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {auditCatalogCandidate} from '../dist/catalog-candidate.js';
import {catalogCoverage} from '../dist/catalog-coverage.js';
import {reviewCatalogFreeze} from '../dist/catalog-freeze-review.js';
import {nativeCatalogHash} from '../dist/native-production-authorization.js';
const read=(url)=>JSON.parse(readFileSync(url,'utf8'));
const root=new URL('../catalog/',import.meta.url),dir=new URL('candidates/1.0.0-rc.1/',root);
function catalogAt(folder){
 const raw=readFileSync(new URL('electronic-parts.json',folder)),hash=createHash('sha256').update(raw).digest('hex');
 if(readFileSync(new URL('SHA256SUMS',folder),'utf8').trim()!==hash+'  electronic-parts.json')throw Error('catalog checksum mismatch');
 return {catalog:JSON.parse(raw),hash};
}
try{
 const base=catalogAt(root),candidate=catalogAt(dir),audit=auditCatalogCandidate(base.catalog,base.hash,candidate.catalog);
 const diff=read(new URL('diff.json',dir));
 for(const k of ['baseline','candidate','addedCategories','addedFields'])if(JSON.stringify(diff[k])!==JSON.stringify(audit[k]))throw Error('stale candidate diff');
 if([...diff.annotatedFields].sort().join(',')!==[...audit.annotatedFields].sort().join(',')||diff.candidateSha256!==candidate.hash||diff.baselineSha256!==base.hash||diff.privateCoverage!==null||diff.productionApproval!==false)throw Error('stale candidate diff');
 const ledger=read(new URL('source-evidence.json',dir));
 const expected=candidate.catalog.categories.filter(c=>audit.addedCategories.includes(c.key)).flatMap(c=>c.parameters.map(k=>c.key+'/'+k)).sort();
 if(ledger.catalogVersion!==candidate.catalog.catalogVersion||ledger.catalogSha256!==candidate.hash||ledger.productionApproval!==false||!Array.isArray(ledger.fieldPairs)||JSON.stringify(ledger.fieldPairs.map(p=>p.categoryKey+'/'+p.fieldKey).sort())!==JSON.stringify(expected)||ledger.fieldPairs.some(p=>p.reviewed!==false||!['vocabulary-observed','proposed-not-observed'].includes(p.status)||p.sourceUrl!==candidate.catalog.categories.find(c=>c.key===p.categoryKey)?.source.url))throw Error('invalid candidate source ledger');
 const result={version:candidate.catalog.catalogVersion,byteSha256:candidate.hash,logicalSha256:await nativeCatalogHash(candidate.catalog),...audit,publicVocabularyPairs:ledger.fieldPairs.length,publicVocabularyObserved:ledger.fieldPairs.filter(p=>p.status==='vocabulary-observed').length,independentFieldReviews:0,privateCoverage:null,freezeStatus:'BLOCKED',requiresIndependentSourceReview:true};
 const args=process.argv.slice(2);
 if(args.length){
  if(args.length!==2||!['--coverage','--freeze-review'].includes(args[0])||statSync(args[1]).size>32*1024*1024)throw Error('explicit private review or coverage file required');
  const input=read(args[1]);
  if(args[0]==='--coverage'){result.privateCoverage=catalogCoverage(candidate.catalog,candidate.hash,input);if(result.privateCoverage.status!=='fully_mapped')process.exitCode=2}
  else {result.freezeReview=reviewCatalogFreeze(candidate.catalog,candidate.hash,input);if(result.freezeReview.status!=='proposal-ready')process.exitCode=2}
 }
 console.log(JSON.stringify(result,null,2));
}catch{console.error('Candidate check failed: inspect candidate hashes, stable keys, value rules, and private input schema. No approval or inventory mutation.');process.exitCode=1}
