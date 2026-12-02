import type {EnrichmentRequest} from './ai-enrichment-provider.js';
import type {Suggestion} from './enrichment-review.js';
import {liveLinkKeys} from './live-enrichment.js';

const isLink=(key:string)=>liveLinkKeys.some(k=>k===key);
export function canReviewManualEvidence(request:EnrichmentRequest,drafts:readonly Suggestion[],key:string):boolean{
 if(!request.allowedKeys.includes(key)||!Object.hasOwn(request.known,key))return false;
 const known=request.known[key];
 if(known!==null&&known.trim()!=='')return false;
 const draft=drafts.find(s=>s.key===key);
 // A link is entered independently by the operator, never copied from the model.
 // A scalar may only gain evidence for the exact nonempty, unverified draft value.
 return isLink(key)?!draft||draft.value===null:
  !!draft&&typeof draft.value==='string'&&!!draft.value.trim()&&draft.value.length<=4000&&
  !/https?:\/\//i.test(draft.value)&&draft.evidence.length===0;
}
export function reviewedManualEvidence(request:EnrichmentRequest,drafts:readonly Suggestion[],key:string,rawUrl:string,rawLocator:string,confirmed:boolean):Suggestion{
 if(confirmed!==true||!canReviewManualEvidence(request,drafts,key))throw Error('manual evidence requires an eligible missing field and explicit review');
 if(typeof rawUrl!=='string'||rawUrl.length>4000||typeof rawLocator!=='string'||!rawLocator.trim()||rawLocator.length>1000)throw Error('invalid manual evidence');
 const url=new URL(rawUrl.trim());
 if(url.protocol!=='https:'||url.username||url.password||url.href.length>4000)throw Error('manual evidence requires HTTPS');
 const value=isLink(key)?url.href:drafts.find(s=>s.key===key)!.value;
 return {key,value,evidence:[{url:url.href,locator:rawLocator.trim()}]};
}
// Original model suggestions remain separate; this projection is used only
// by the existing reviewed plan. It does not mark AI retrieval as verified.
export function withManualEvidence(drafts:readonly Suggestion[],manual:readonly Suggestion[]):Suggestion[]{
 const result=new Map(drafts.map(s=>[s.key,s]));
 for(const s of manual)result.set(s.key,s);
 return [...result.values()];
}
