import {assertLocalOperationContext,type LocalOperationContext} from './local-operation-context.js';
import {fixtureEvidenceFor,type FixtureEvidenceConfig,type FixtureEvidenceStore} from './fixture-operation-evidence.js';
import {probeSchema} from './provider-schema.js';
import {InvenTreeReadProvider} from './domain.js';
import type {Operation,OperationTransport,Observation} from './operation-journal.js';

type Row=Record<string,unknown>;
type Kind='create-company'|'create-manufacturer-part'|'create-supplier-part';
type ParsedCompany={kind:'create-company';name:string;role:'manufacturer'|'supplier'|'both';currency:string;website:string;description:string};
type ParsedManufacturerPart={kind:'create-manufacturer-part';partId:string;companyId:string;mpn:string;link:string;description:string};
type ParsedSupplierPart={kind:'create-supplier-part';partId:string;companyId:string;sku:string;link:string;description:string;manufacturerPartId?:string;packaging?:string;packQuantity?:string};
type Definition=ParsedCompany|ParsedManufacturerPart|ParsedSupplierPart;

const obj=(x:unknown):Row=>{if(!x||typeof x!=='object'||Array.isArray(x))throw Error('invalid company relation record');return x as Row};
const id=(x:unknown):string=>{const s=typeof x==='number'&&Number.isSafeInteger(x)?String(x):x;if(typeof s!=='string'||!(/^[1-9][0-9]{0,15}$/).test(s)||!Number.isSafeInteger(Number(s)))throw Error('invalid company relation ID');return s};
const text=(x:unknown,max:number,empty=false):string=>{if(typeof x!=='string'||x.length>max||(!empty&&!x.trim())||/[\u0000-\u001f]/.test(x))throw Error('invalid company relation text');return x};
const norm=(s:string)=>s.normalize('NFKC').trim().toLowerCase();
function https(x:unknown,max=2000){const value=text(x,max);let url:URL;try{url=new URL(value)}catch{throw Error('source URL must be HTTPS')}if(url.protocol!=='https:'||url.username||url.password||url.hash)throw Error('source URL must be HTTPS');return value}
function parse(op:Operation):Definition{
 if(typeof op.id!=='string'||!op.id.trim()||op.id.length>128)throw Error('invalid company relation operation ID');
 const p=obj(op.payload);
 if(p.expectedAbsent!==true||p.sourceReviewed!==true)throw Error('explicit absence and source review required');
 if(op.kind==='create-company'){
  if(p.identityConfirmed!==true)throw Error('company identity confirmation required');
  if(!['manufacturer','supplier','both'].includes(String(p.role)))throw Error('invalid company role');
  const role=p.role as ParsedCompany['role'],currency=text(p.currency,3);
  if(!/^[A-Z]{3}$/.test(currency))throw Error('explicit ISO currency required');
  return {kind:op.kind,name:text(p.name,100),role,currency,website:https(p.website),description:text(p.description,250,true)};
 }
 if(op.kind==='create-manufacturer-part'){
  return {kind:op.kind,partId:id(p.partId),companyId:id(p.manufacturerId),mpn:text(p.mpn,100),link:https(p.link),description:text(p.description,250,true)};
 }
 if(op.kind==='create-supplier-part'){
  const manufacturerPartId=p.manufacturerPartId===undefined||p.manufacturerPartId===null||p.manufacturerPartId===''?undefined:id(p.manufacturerPartId);
  const packaging=p.packaging===undefined?'':text(p.packaging,100,true);
  const packQuantity=p.packQuantity===undefined?'':text(p.packQuantity,100,true);
  if(packQuantity&&!/^\d+(?:\.\d+)?(?:\s*[A-Za-zµμΩ°][A-Za-z0-9µμΩ°./^*-]*)?$/.test(packQuantity))throw Error('invalid explicit pack quantity');
  return {kind:op.kind,partId:id(p.partId),companyId:id(p.supplierId),sku:text(p.sku,100),link:https(p.link),description:text(p.description,250,true),...(manufacturerPartId?{manufacturerPartId}:{}),...(packaging?{packaging}:{}),...(packQuantity?{packQuantity}:{})};
 }
 throw Error('unsupported company relation operation');
}
function route(d:Definition){return d.kind==='create-company'?'api/company/':d.kind==='create-manufacturer-part'?'api/company/part/manufacturer/':'api/company/part/'}
function expectedBody(d:Definition){
 if(d.kind==='create-company')return {name:d.name,currency:d.currency,is_manufacturer:d.role!=='supplier',is_supplier:d.role!=='manufacturer',website:d.website,description:d.description};
 if(d.kind==='create-manufacturer-part')return {part:Number(d.partId),manufacturer:Number(d.companyId),MPN:d.mpn,link:d.link,description:d.description};
 return {part:Number(d.partId),supplier:Number(d.companyId),SKU:d.sku,link:d.link,description:d.description,...(d.manufacturerPartId?{manufacturer_part:Number(d.manufacturerPartId)}:{}),...(d.packaging?{packaging:d.packaging}:{}),...(d.packQuantity?{pack_quantity:d.packQuantity}:{})};
}
function rowMatches(raw:unknown,d:Definition,ackId:string){
 const r=obj(raw);if(id(r.pk)!==ackId)return false;
 if(d.kind==='create-company')return norm(text(r.name,100))===norm(d.name)&&String(r.currency).toUpperCase()===d.currency&&r.is_manufacturer===(d.role!=='supplier')&&r.is_supplier===(d.role!=='manufacturer')&&r.website===d.website;
 if(d.kind==='create-manufacturer-part')return id(r.part)===d.partId&&id(r.manufacturer)===d.companyId&&r.MPN===d.mpn&&r.link===d.link;
 return id(r.part)===d.partId&&id(r.supplier)===d.companyId&&r.SKU===d.sku&&r.link===d.link&&(d.manufacturerPartId===undefined||id(r.manufacturer_part)===d.manufacturerPartId)&&(d.packaging===undefined||r.packaging===d.packaging)&&(d.packQuantity===undefined||String(r.pack_quantity)===d.packQuantity);
}
export class NativeCompanyRelationsTransport implements OperationTransport{
 private constructor(private evidence:FixtureEvidenceStore,private base:URL,private token:string,private request:typeof fetch,private read:InvenTreeReadProvider){}
 static async open(config:{base:string;token:string;fixtureOnly:true}&FixtureEvidenceConfig,request:typeof fetch){
  const evidence=fixtureEvidenceFor(config),base=new URL(config.base.endsWith('/')?config.base:config.base+'/');
  if(config.fixtureOnly!==true||base.protocol!=='https:'||!base.hostname.endsWith('.test')||base.username||base.password||base.search||base.hash||!config.token.trim())throw Error('isolated company relation fixture required');
  return NativeCompanyRelationsTransport.openTransport(base,config.token,request,evidence);
 }
 static async openLocalAcceptance(ctx:LocalOperationContext,evidence:FixtureEvidenceStore){
  assertLocalOperationContext(ctx,evidence);
  return NativeCompanyRelationsTransport.openTransport(new URL(ctx.base),ctx.token,ctx.request,evidence);
 }
 private static async openTransport(base:URL,token:string,request:typeof fetch,evidence:FixtureEvidenceStore){
  const required:{key:string;path:string;method:'get'|'post'}[]=[
   {key:'company-list',path:'/api/company/',method:'get'},
   {key:'company-create',path:'/api/company/',method:'post'},
   {key:'manufacturer-part-list',path:'/api/company/part/manufacturer/',method:'get'},
   {key:'manufacturer-part-create',path:'/api/company/part/manufacturer/',method:'post'},
   {key:'supplier-part-list',path:'/api/company/part/',method:'get'},
   {key:'supplier-part-create',path:'/api/company/part/',method:'post'}
  ];
  const schema=await probeSchema(base.href,token,required,request);
  if(schema.operations.some(o=>!o.declared))throw Error('company relation API not declared');
  return new NativeCompanyRelationsTransport(evidence,base,token,request,new InvenTreeReadProvider(base.href,token,request));
 }
 private async rows(d:Definition){return (await this.read.list(route(d))).map(obj)}
 private async company(companyId:string,role:'manufacturer'|'supplier'){
  const rows=(await this.read.list('api/company/')).map(obj);
  const found=rows.find(r=>id(r.pk)===companyId);
  if(!found)throw Error('company identity not found');
  if(role==='manufacturer'&&found.is_manufacturer!==true)throw Error('selected company is not a manufacturer');
  if(role==='supplier'&&found.is_supplier!==true)throw Error('selected company is not a supplier');
  return found;
 }
 private async part(partId:string){const rows=(await this.read.list('api/part/')).map(obj),row=rows.find(r=>id(r.pk)===partId);if(!row)throw Error('Part identity not found');if(row.purchaseable===false)throw Error('Part is not purchaseable');return row}
 async send(operation:Operation){
  const op=structuredClone(operation),d=parse(op);
  if(!await this.evidence.claim(op))throw Error('company relation already attempted; observe only');
  const rows=await this.rows(d);
  if(d.kind==='create-company'){
   const matches=rows.filter(r=>norm(text(r.name,100))===norm(d.name));
   if(matches.length)throw Error('duplicate company identity already exists; select and review the existing identity');
  }else{
   await this.part(d.partId);
   await this.company(d.companyId,d.kind==='create-manufacturer-part'?'manufacturer':'supplier');
   if(d.kind==='create-manufacturer-part'){
    const matches=rows.filter(r=>id(r.part)===d.partId&&id(r.manufacturer)===d.companyId&&r.MPN===d.mpn);
    if(matches.length)throw Error('duplicate manufacturer part identity');
   }else{
    if(d.manufacturerPartId){
     const manufacturerParts=(await this.read.list('api/company/part/manufacturer/')).map(obj);
     const mp=manufacturerParts.find(r=>id(r.pk)===d.manufacturerPartId);
     if(!mp||id(mp.part)!==d.partId)throw Error('manufacturer part does not belong to selected Part');
    }
    const matches=rows.filter(r=>id(r.part)===d.partId&&id(r.supplier)===d.companyId&&r.SKU===d.sku);
    if(matches.length)throw Error('duplicate supplier SKU identity');
   }
  }
  const response=await this.request(new URL(route(d),this.base),{
   method:'POST',headers:{Authorization:'Token '+this.token,Accept:'application/json','Content-Type':'application/json'},
   cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000),body:JSON.stringify(expectedBody(d))
  });
  if(response.status!==201)throw Error('company relation create was not acknowledged');
  const ack=obj(await response.json()),ackId=id(ack.pk);
  if(!rowMatches(ack,d,ackId))throw Error('company relation acknowledgement mismatch');
  if(rows.some(r=>id(r.pk)===ackId))throw Error('existing record ID returned by create');
  await this.evidence.record(op,{id:ackId});
 }
 async observe(operation:Operation):Promise<Observation>{
  try{
   const op=structuredClone(operation),d=parse(op),ack=await this.evidence.read<{id:string}>(op);
   if(!ack)return {status:'unknown',evidence:'No correlated company relation acknowledgement; no replay'};
   const rows=await this.rows(d),matches=rows.filter(r=>rowMatches(r,d,ack.id));
   if(matches.length!==1)return {status:'blocked',evidence:'Company relation identity or acknowledgement changed'};
   if(d.kind==='create-company'){
    const sameName=rows.filter(r=>norm(text(r.name,100))===norm(d.name));
    if(sameName.length!==1||id(sameName[0].pk)!==ack.id)return {status:'blocked',evidence:'Company identity is ambiguous'};
   }else if(d.kind==='create-manufacturer-part'){
    const duplicates=rows.filter(r=>id(r.part)===d.partId&&id(r.manufacturer)===d.companyId&&r.MPN===d.mpn);
    if(duplicates.length!==1)return {status:'blocked',evidence:'Manufacturer MPN duplicate detected'};
   }else{
    const duplicates=rows.filter(r=>id(r.part)===d.partId&&id(r.supplier)===d.companyId&&r.SKU===d.sku);
    if(duplicates.length!==1)return {status:'blocked',evidence:'Supplier SKU duplicate detected'};
   }
   return {status:'verified',evidence:'Correlated company identity or supplier/manufacturer relationship read back'};
  }catch{return {status:'unknown',evidence:'Company relation readback unavailable'}}
 }
}
