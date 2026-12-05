// Production authorization is a locally reviewed operator gate, not server permission or cryptographic attestation.
// No native writer may use a non-loopback origin without a validated target authorization.
import {validateCatalog} from './catalog.js';
import {snapshotKey} from './approved-snapshot.js';
import {contractWrites,contractWrites232} from './inventree-contract-evidence.js';
const authorized=new WeakSet<object>();
const mergeAuthorized=new WeakSet<object>();
export interface ProductionNativeTarget {readonly base:string;readonly allowPrivateHttp?:boolean;readonly apiVersion:232|570;readonly softwareVersion:'0.16.7'|'1.7.4';readonly actorId:string;readonly schemaSha256:string;readonly catalogSha256:string;readonly approvalId:string;readonly evidenceSha256:string}
const obj=(x:unknown):Record<string,unknown>=>{if(!x||typeof x!=='object'||Array.isArray(x))throw Error('invalid private deployment evidence');return x as Record<string,unknown>};
const hex=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export const nativeCatalogHash=async(catalog:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(snapshotKey(validateCatalog(catalog))))),b=>b.toString(16).padStart(2,'0')).join('');
export const productionEvidenceHash=async(e:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(snapshotKey(e)))),b=>b.toString(16).padStart(2,'0')).join('');
function productionBase(base:string,allowPrivateHttp=false){const u=new URL(base);const protocolOk=u.protocol==='https:'||(allowPrivateHttp===true&&u.protocol==='http:');if(!protocolOk||u.username||u.password||u.search||u.hash||u.pathname!=='/'||['127.0.0.1','[::1]','localhost'].includes(u.hostname))throw Error('production requires explicit HTTPS origin');return u}
export const productionEvidenceKeys=['environment','backupRestore','catalogFreeze','isolatedAcceptance','permissionsVisibility','referencesAndAudit'] as const;
export async function authorizeProductionNativeTarget(base:string,rawCatalog:unknown,rawEvidence:unknown,explicitApproval:boolean):Promise<ProductionNativeTarget>{
 const c=validateCatalog(structuredClone(rawCatalog));
 if(c.status!=='approved_for_production'||!/^1\.0(?:\.0)?$/.test(c.catalogVersion))throw Error('catalog v1.0 freeze is required before production writes');
 if(explicitApproval!==true)throw Error('separate production activation approval required');
 const e=obj(structuredClone(rawEvidence)),allowPrivateHttp=e.allowPrivateHttp===true,u=productionBase(base,allowPrivateHttp),catalogSha256=await nativeCatalogHash(c),refs=obj(e.evidence),permissions=obj(e.operationPermissions);
 const apiVersion=e.softwareVersion==='0.16.7'&&e.apiVersion===232?232:e.softwareVersion==='1.7.4'&&e.apiVersion===570?570:null;
 if(e.version!==1||e.targetBase!==u.href||e.catalogVersion!==c.catalogVersion||e.catalogSha256!==catalogSha256||apiVersion===null||typeof e.actorId!=='string'||!(/^[1-9][0-9]{0,15}$/).test(e.actorId)||!Number.isSafeInteger(Number(e.actorId))||!hex(e.schemaSha256)||typeof e.approvalId!=='string'||!e.approvalId.trim()||e.approvalId.length>128||e.productionWriteAuthorized!==true||e.exclusiveWindowConfirmed!==true||productionEvidenceKeys.some(k=>!hex(refs[k]))||(apiVersion===232?contractWrites232:contractWrites).some(w=>permissions[w.key]!==true))throw Error('incomplete or stale operator-reviewed production evidence');
 const target=Object.freeze({base:u.href,...(allowPrivateHttp?{allowPrivateHttp:true}:{}),apiVersion,softwareVersion:apiVersion===232?'0.16.7' as const:'1.7.4' as const,actorId:e.actorId,schemaSha256:e.schemaSha256,catalogSha256,approvalId:e.approvalId,evidenceSha256:await productionEvidenceHash(e)});
 // Merge deletes stock identities; a general production write profile is not sufficient.
 if(e.stockMergeAuthorization!==undefined){
  const merge=obj(e.stockMergeAuthorization);
  if(permissions['stock-merge']!==true||merge.version!==1||merge.apiVersion!==apiVersion||merge.schemaSha256!==e.schemaSha256||merge.actorId!==e.actorId||merge.approvalId!==e.approvalId||merge.targetBase!==u.href||merge.catalogSha256!==catalogSha256||merge.historyLossReviewed!==true||!hex(merge.contractSha256)||!hex(merge.permissionsSha256)||!hex(merge.referencesAndAuditSha256)||!hex(merge.isolatedAcceptanceSha256))throw Error('incomplete or stale production stock merge authorization');
  mergeAuthorized.add(target);
 }
 authorized.add(target);return target;
}
export function authorizedNativeBase(base:string,production?:ProductionNativeTarget){
 if(production){const u=productionBase(base,production.allowPrivateHttp===true);if(!authorized.has(production)||production.base!==u.href)throw Error('production authority scope mismatch');return u}
 const u=new URL(base);if(!['http:','https:'].includes(u.protocol)||!['127.0.0.1','[::1]'].includes(u.hostname)||!u.port||u.username||u.password||u.search||u.hash||u.pathname!=='/')throw Error('explicit loopback disposable instance with port required');return u;
}
export function assertNativeTarget(production:ProductionNativeTarget|undefined,actorId:string,schemaSha256:string){if(production&&(!authorized.has(production)||production.actorId!==actorId||production.schemaSha256!==schemaSha256))throw Error('approved production actor or schema changed')}
export function assertNativeMode(production:ProductionNativeTarget|undefined,approval:Record<string,unknown>){if(production){if(!authorized.has(production)||approval.productionOperationConfirmed!==true||approval.productionEvidenceSha256!==production.evidenceSha256)throw Error('exact production operation approval required')}else if(approval.disposableInstanceConfirmed!==true)throw Error('disposable instance confirmation required')}

// Only the validated, immutable target issued above can carry merge authority.
export function productionStockMergeAuthorized(target:ProductionNativeTarget|undefined):boolean{return !!target&&authorized.has(target)&&mergeAuthorized.has(target)}
export function assertProductionStockMerge(target:ProductionNativeTarget|undefined){if(target&&!productionStockMergeAuthorized(target))throw Error('production stock merge authorization required')}
