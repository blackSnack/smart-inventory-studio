import test from 'node:test';
import assert from 'node:assert/strict';
import {canReviewManualEvidence,reviewedManualEvidence,withManualEvidence} from '../dist/manual-enrichment-evidence.js';
import {reviewEnrichment} from '../dist/enrichment-review.js';

const request={allowedKeys:['rated_power','datasheetUrl'],known:{rated_power:null,datasheetUrl:null}};
const draft=[{key:'rated_power',value:'0.1W',evidence:[]}];
const url='https://example.test/datasheet.pdf';
test('unverified AI draft stays unsupported until independent manual evidence; raw draft is immutable',()=>{
 assert.equal(reviewEnrichment(request.known,request.allowedKeys,draft)[0].status,'unsupported');
 assert.throws(()=>reviewedManualEvidence(request,draft,'rated_power',url,'Table 1',false));
 const scalar=reviewedManualEvidence(request,draft,'rated_power',url,'Table 1',true);
 const link=reviewedManualEvidence(request,draft,'datasheetUrl',url,'Document title',true);
 assert.equal(scalar.value,'0.1W');
 assert.equal(link.value,url);
 assert.deepEqual(reviewEnrichment(request.known,request.allowedKeys,withManualEvidence(draft,[scalar,link])).map(x=>x.status),['missing','missing']);
 assert.deepEqual(draft,[{key:'rated_power',value:'0.1W',evidence:[]}]);
});
test('reject invalid links, missing locator, unrequested and existing fields, and model-generated link reuse',()=>{
 for(const bad of ['http://example.test/a','https://user:secret@example.test/a','javascript:alert(1)'])assert.throws(()=>reviewedManualEvidence(request,draft,'datasheetUrl',bad,'Table 1',true));
 assert.throws(()=>reviewedManualEvidence(request,draft,'rated_power',url,' ',true));
 assert.throws(()=>reviewedManualEvidence(request,draft,'resistance',url,'Table 1',true));
 assert.equal(canReviewManualEvidence({...request,known:{...request.known,rated_power:'0.25W'}},draft,'rated_power'),false);
 assert.equal(canReviewManualEvidence(request,[...draft,{key:'datasheetUrl',value:url,evidence:[]}],'datasheetUrl'),false);
 assert.equal(canReviewManualEvidence(request,[],'rated_power'),false);
});
