import {authorizedNativeBase,assertNativeTarget,assertNativeMode,type ProductionNativeTarget} from './native-production-authorization.js';
// Explicit local disposable-instance acceptance only. Never used by the PWA.
import {InvenTreeReadProvider} from './domain.js';
import {inspectSchema,type RequiredOperation} from './provider-schema.js';
import {snapshotKey} from './approved-snapshot.js';
import {nativeApiVersion,parameterPath,parameterFilters,parameterOwner,matchesPreparedApi,type NativeApiVersion} from './native-api-version.js';
import type {NativeReceiptEvidence} from './native-receipt-acceptance.js';
type Evidence={url:string;locator:string};
type Input={kind:'source';partId:string;ipn:string;url:string;comment:string}|{kind:'parameter';partId:string;ipn:string;templateId:string;templateName:string;units:string;value:string;evidence:Evidence[]}|{kind:'manufacturer-part';partId:string;ipn:string;manufacturerId:string;manufacturerName:string;mpn:string;link:string|null;description:string}|{kind:'supplier-part';partId:string;ipn:string;supplierId:string;supplierName:string;sku:string;manufacturerPartId:string|null;link:string|null;description:string;packaging:string};
type Attachment={id:string;link:string|null;comment:string;attachment:string|null};
type Value={id:string;value:string;note:string|null};
type ManufacturerPart={id:string;partId:string;manufacturerId:string;mpn:string;link:string|null;description:string};
type SupplierPart={id:string;partId:string;supplierId:string;sku:string;manufacturerPartId:string|null;link:string|null;description:string;packaging:string};
type Baseline={kind:'source';rows:Attachment[]}|{kind:'parameter';before:Value|null}|{kind:'manufacturer-part';rows:ManufacturerPart[]}|{kind:'supplier-part';rows:SupplierPart[]};
type Prepared={kind:'native-enrichment';base:string;instanceId:string;schemaSha256:string;apiVersion?:232;input:Input;baseline:Baseline;executionAllowed:false};
const obj=(x:unknown):Record<string,unknown>=>{if(!x||typeof x!=='object'||Array.isArray(x))throw Error('invalid enrichment record');return x as Record<string,unknown>};
const id=(x:unknown):string=>{const s=typeof x==='number'&&Number.isSafeInteger(x)?String(x):x;if(typeof s!=='string'||!(/^[1-9][0-9]{0,15}$/).test(s)||!Number.isSafeInteger(Number(s)))throw Error('invalid native ID');return s};
const str=(x:unknown,max=4000,empty=false):string=>{if(typeof x!=='string'||x.length>max||!empty&&!x.trim())throw Error('invalid enrichment text');return x};
const url=(x:unknown)=>{const u=new URL(str(x));if(u.protocol!=='https:'||u.username||u.password)throw Error('invalid source URL');return u.href};
const optionalUrl=(x:unknown):string|null=>x===null||x===undefined||x===''?null:url(x);
function company(raw:unknown,expected:{id:string;name:string;role:'manufacturer'|'supplier'}){
 const r=obj(raw),flag=expected.role==='manufacturer'?'is_manufacturer':'is_supplier';
 if(id(r.pk)!==expected.id||r.name!==expected.name||r[flag]!==true||r.active!==true)throw Error('reviewed company identity or permission changed');
 return r;
}
function manufacturerPart(raw:unknown,p:Extract<Input,{kind:'manufacturer-part'}>):ManufacturerPart{
 const r=obj(raw);if(id(r.part)!==p.partId||id(r.manufacturer)!==p.manufacturerId||r.MPN!==p.mpn)throw Error('manufacturer part scope changed');
 return {id:id(r.pk),partId:p.partId,manufacturerId:p.manufacturerId,mpn:str(r.MPN,100),link:optionalUrl(r.link),description:str(r.description,4000,true)};
}
function supplierPart(raw:unknown,p:Extract<Input,{kind:'supplier-part'}>):SupplierPart{
 const r=obj(raw),manufacturerPartId=r.manufacturer_part===null||r.manufacturer_part===undefined?null:id(r.manufacturer_part);
 if(id(r.part)!==p.partId||id(r.supplier)!==p.supplierId||r.SKU!==p.sku||manufacturerPartId!==p.manufacturerPartId)throw Error('supplier part scope changed');
 return {id:id(r.pk),partId:p.partId,supplierId:p.supplierId,sku:str(r.SKU,100),manufacturerPartId,link:optionalUrl(r.link),description:str(r.description,4000,true),packaging:str(r.packaging,1000,true)};
}
const sha=async(s:string|Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',typeof s==='string'?new TextEncoder().encode(s):new Uint8Array(s))),b=>b.toString(16).padStart(2,'0')).join('');
export const nativeEnrichmentPreparationHash=(p:Prepared)=>sha(snapshotKey(p));
const result=(status:'verified'|'unknown'|'blocked',reason:string)=>({status,reason,serverAuditRequired:true as const,productionWriteAllowed:false as const});
function parse(raw:unknown):Input{
 const r=obj(raw),partId=id(r.partId),ipn=str(r.ipn,100);
 if(r.kind==='source'){
  const expected=['kind','partId','ipn','url','comment'];if(Object.keys(r).length!==expected.length||expected.some(k=>!Object.hasOwn(r,k)))throw Error('unexpected enrichment fields');
  return {kind:'source',partId,ipn,url:url(r.url),comment:str(r.comment,250)};
 }
 if(r.kind==='parameter'){
  const expected=['kind','partId','ipn','templateId','templateName','units','value','evidence'];if(Object.keys(r).length!==expected.length||expected.some(k=>!Object.hasOwn(r,k)))throw Error('unexpected enrichment fields');
  if(!Array.isArray(r.evidence)||!r.evidence.length||r.evidence.length>20)throw Error('reviewed parameter evidence required');
  return {kind:'parameter',partId,ipn,templateId:id(r.templateId),templateName:str(r.templateName,100),units:str(r.units,100,true),value:str(r.value),evidence:r.evidence.map(x=>{const e=obj(x);if(Object.keys(e).length!==2||!Object.hasOwn(e,'url')||!Object.hasOwn(e,'locator'))throw Error('unexpected parameter evidence');return {url:url(e.url),locator:str(e.locator,1000)}})};
 }
 if(r.kind==='manufacturer-part'){
  const expected=['kind','partId','ipn','manufacturerId','manufacturerName','mpn','link','description'];if(Object.keys(r).length!==expected.length||expected.some(k=>!Object.hasOwn(r,k)))throw Error('unexpected manufacturer part fields');
  return {kind:'manufacturer-part',partId,ipn,manufacturerId:id(r.manufacturerId),manufacturerName:str(r.manufacturerName,200),mpn:str(r.mpn,100),link:optionalUrl(r.link),description:str(r.description,4000,true)};
 }
 if(r.kind==='supplier-part'){
  const expected=['kind','partId','ipn','supplierId','supplierName','sku','manufacturerPartId','link','description','packaging'];if(Object.keys(r).length!==expected.length||expected.some(k=>!Object.hasOwn(r,k)))throw Error('unexpected supplier part fields');
  return {kind:'supplier-part',partId,ipn,supplierId:id(r.supplierId),supplierName:str(r.supplierName,200),sku:str(r.sku,100),manufacturerPartId:r.manufacturerPartId===null?null:id(r.manufacturerPartId),link:optionalUrl(r.link),description:str(r.description,4000,true),packaging:str(r.packaging,1000,true)};
 }
 throw Error('unsupported enrichment kind');
}
function attachment(raw:unknown,partId:string):Attachment{
 const r=obj(raw);if(r.model_type!=='part'||id(r.model_id)!==partId)throw Error('attachment scope changed');
 return {id:id(r.pk),link:r.link===null?null:str(r.link,4000,true),comment:str(r.comment,4000,true),attachment:r.attachment===null?null:str(r.attachment,4000,true)};
}
function parameter(raw:unknown,p:Extract<Input,{kind:'parameter'}>,api:NativeApiVersion):Value{
 const r=obj(raw);if((api===232?id(r.part)!==p.partId:r.model_type!=='part.part'||id(r.model_id)!==p.partId)||id(r.template)!==p.templateId)throw Error('parameter scope changed');
 return {id:id(r.pk),value:str(r.data,4000,true),note:api===232?null:str(r.note,4000,true)};
}
function sameUrl(r:Attachment,u:string){try{return r.link!==null&&url(r.link)===u}catch{return false}}
export class NativeEnrichmentAcceptance{
 private read:InvenTreeReadProvider;
 private constructor(private base:URL,private token:string,private request:typeof fetch,private production?:ProductionNativeTarget){this.read=new InvenTreeReadProvider(base.href,token,request)}
 static open(base:string,token:string,request:typeof fetch=fetch,production?:ProductionNativeTarget){
  const u=authorizedNativeBase(base,production);if(typeof token!=='string'||!token.trim()||/[\r\n]/.test(token))throw Error('explicit native token required');
  return new NativeEnrichmentAcceptance(u,token,request,production);
 }
 private async call(path:string,method:'GET'|'POST'|'PATCH'='GET',body?:unknown,limit=2*1024*1024){
  const r=await this.request(new URL(path,this.base),{method,headers:{Authorization:'Token '+this.token,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000),...(body?{body:JSON.stringify(body)}:{})});
  if(!r.ok||!r.body)throw Error('native API request failed');
  const chunks:Uint8Array[]=[],reader=r.body.getReader();let size=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit)throw Error('native response limit');chunks.push(value)}}finally{try{void reader.cancel().catch(()=>{})}catch{}reader.releaseLock()}
  const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length}
  return {data:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as unknown,bytes};
 }
 private async target(kind:Input['kind'],write:boolean){
  const v=obj((await this.call('api/')).data);const api=nativeApiVersion(v,this.production),parameters='/'+parameterPath(api);
  const auth=obj((await this.call('api/user/me/')).data);const actorId=id(auth.pk??auth.id);
  const schema=await this.call('api/schema/?format=json','GET',undefined,16*1024*1024);
  const required:RequiredOperation[]=[{key:'part',path:'/api/part/{id}/',method:'get'}];
  if(kind==='source'){required.push({key:'attachments',path:'/api/attachment/',method:'get'});if(write)required.push({key:'create',path:'/api/attachment/',method:'post'})}
  else if(kind==='parameter'){required.push({key:'template',path:parameters+'template/{id}/',method:'get'},{key:'parameters',path:parameters,method:'get'});if(write)required.push({key:'create',path:parameters,method:'post'},{key:'patch',path:parameters+'{id}/',method:'patch'})}
  else if(kind==='manufacturer-part'){required.push({key:'company',path:'/api/company/{id}/',method:'get'},{key:'manufacturerParts',path:'/api/company/part/manufacturer/',method:'get'});if(write)required.push({key:'createManufacturerPart',path:'/api/company/part/manufacturer/',method:'post'})}
  else {required.push({key:'company',path:'/api/company/{id}/',method:'get'},{key:'supplierParts',path:'/api/company/part/',method:'get'});if(write)required.push({key:'createSupplierPart',path:'/api/company/part/',method:'post'});if(kind==='supplier-part')required.push({key:'manufacturerParts',path:'/api/company/part/manufacturer/',method:'get'})}
  if(inspectSchema(schema.data,required).some(x=>!x.declared))throw Error('native enrichment API missing');const digest=await sha(schema.bytes);assertNativeTarget(this.production,actorId,digest);return {digest,api};
 }
 private async current(p:Input,api:NativeApiVersion):Promise<Baseline>{
  const part=obj((await this.call('api/part/'+p.partId+'/')).data);
  if(id(part.pk)!==p.partId||part.IPN!==p.ipn||part.active!==true)throw Error('reviewed Part identity changed');
  if(p.kind==='source'){
   const rows=(await this.read.list('api/attachment/',{model_type:'part',model_id:p.partId})).map(x=>attachment(x,p.partId)).sort((a,b)=>a.id.localeCompare(b.id));
   if(new Set(rows.map(r=>r.id)).size!==rows.length)throw Error('duplicate attachment ID');return {kind:'source',rows};
  }
  if(p.kind==='parameter'){
   const t=obj((await this.call(parameterPath(api)+'template/'+p.templateId+'/')).data);
   if(id(t.pk)!==p.templateId||(api===570&&(t.model_type!=='part.part'||t.enabled!==true||t.selectionlist!==null))||t.name!==p.templateName||t.units!==p.units||t.checkbox!==false||t.choices!=='')throw Error('template changed or unsupported');
   const rows=(await this.read.list(parameterPath(api),{...parameterFilters(api,p.partId),template:p.templateId})).map(x=>parameter(x,p,api));
   if(rows.length>1)throw Error('duplicate parameter records');return {kind:'parameter',before:rows[0]??null};
  }
  if(p.kind==='manufacturer-part'){
   const c=obj((await this.call('api/company/'+p.manufacturerId+'/')).data);company(c,{id:p.manufacturerId,name:p.manufacturerName,role:'manufacturer'});
   const rows=(await this.read.list('api/company/part/manufacturer/',{part:p.partId})).map(x=>manufacturerPart(x,p)).sort((a,b)=>a.id.localeCompare(b.id));
   if(new Set(rows.map(r=>r.id)).size!==rows.length)throw Error('duplicate manufacturer part ID');return {kind:'manufacturer-part',rows};
  }
  const c=obj((await this.call('api/company/'+p.supplierId+'/')).data);company(c,{id:p.supplierId,name:p.supplierName,role:'supplier'});
  if(p.manufacturerPartId){
   const parts=await this.read.list('api/company/part/manufacturer/',{part:p.partId});
   if(!parts.some(x=>id(obj(x).pk)===p.manufacturerPartId))throw Error('selected manufacturer part does not belong to the reviewed Part');
  }
  const rows=(await this.read.list('api/company/part/',{part:p.partId})).map(x=>supplierPart(x,p)).sort((a,b)=>a.id.localeCompare(b.id));
  if(new Set(rows.map(r=>r.id)).size!==rows.length)throw Error('duplicate supplier part ID');return {kind:'supplier-part',rows};
 }
 private eligible(input:Input,b:Baseline){
  if(input.kind==='source'&&b.kind==='source'){if(b.rows.some(r=>sameUrl(r,input.url)))throw Error('source already exists');return}
  if(input.kind==='parameter'&&b.kind==='parameter'){if(b.before?.value.trim())throw Error('known parameter cannot be overwritten');return}
  if(input.kind==='manufacturer-part'&&b.kind==='manufacturer-part'){if(b.rows.some(r=>r.manufacturerId===input.manufacturerId&&r.mpn===input.mpn))throw Error('manufacturer part relation already exists');return}
  if(input.kind==='supplier-part'&&b.kind==='supplier-part'){if(b.rows.some(r=>r.supplierId===input.supplierId&&r.sku===input.sku))throw Error('supplier part relation already exists');return}
  throw Error('baseline kind mismatch');
 }
 async prepare(instanceId:string,raw:unknown):Promise<Prepared>{
  const input=parse(structuredClone(raw));str(instanceId,256);
  const {digest:schemaSha256,api}=await this.target(input.kind,true),baseline=await this.current(input,api);this.eligible(input,baseline);
  if(snapshotKey(baseline)!==snapshotKey(await this.current(input,api)))throw Error('baseline changed during review');
  return {kind:'native-enrichment',base:this.base.href,instanceId,schemaSha256,...(api===232?{apiVersion:232 as const}:{}),input,baseline,executionAllowed:false};
 }
 private async validate(prepared:Prepared,approval:unknown){
  const a=obj(approval);assertNativeMode(this.production,a);if(['writeAuthorized','visibilityConfirmed','exclusiveAccessConfirmed','identityConfirmed','sourceReviewed','fieldMappingConfirmed'].some(k=>a[k]!==true))throw Error('all local confirmations required');
  if(!prepared||prepared.kind!=='native-enrichment'||prepared.base!==this.base.href||prepared.executionAllowed!==false||!(/^[a-f0-9]{64}$/.test(prepared.schemaSha256)))throw Error('invalid prepared enrichment');
  str(prepared.instanceId,256);const input=parse(prepared.input),binding=await nativeEnrichmentPreparationHash(prepared);
  if(a.approvedPreparationSha256!==binding)throw Error('approval does not bind preparation');
  this.eligible(input,prepared.baseline);return {input,binding};
 }
 async execute(raw:Prepared,approval:unknown,evidence:NativeReceiptEvidence){
  const prepared=structuredClone(raw),{input:p,binding}=await this.validate(prepared,approval),b=prepared.baseline;
  const target=await this.target(p.kind,true);matchesPreparedApi(target.api,prepared);const api=target.api;
  if(target.digest!==prepared.schemaSha256||snapshotKey(await this.current(p,api))!==snapshotKey(b))throw Error('approved baseline changed');
  if(!await evidence.claim(binding))throw Error('already attempted; observe only');
  try{
   let pk:string;
   if(p.kind==='source'&&b.kind==='source'){
    const created=attachment((await this.call('api/attachment/','POST',{model_type:'part',model_id:Number(p.partId),link:p.url,comment:p.comment})).data,p.partId);
    if(created.link!==p.url||created.comment!==p.comment||created.attachment!==null&&created.attachment!==''||b.rows.some(r=>r.id===created.id))throw Error('attachment acknowledgement mismatch');
    pk=created.id;
   }else if(p.kind==='parameter'&&b.kind==='parameter'){
    const data=b.before?await this.call(parameterPath(api)+b.before.id+'/','PATCH',{data:p.value}):await this.call(parameterPath(api),'POST',{...parameterOwner(api,p.partId),template:Number(p.templateId),data:p.value});
    const created=parameter(data.data,p,api);
    if(created.value!==p.value||b.before&&(created.id!==b.before.id||created.note!==b.before.note)||!b.before&&created.note!==(api===232?null:''))throw Error('parameter acknowledgement mismatch');
    pk=created.id;
   }else if(p.kind==='manufacturer-part'&&b.kind==='manufacturer-part'){
    const body={part:Number(p.partId),manufacturer:Number(p.manufacturerId),MPN:p.mpn,link:p.link,description:p.description};
    const created=manufacturerPart((await this.call('api/company/part/manufacturer/','POST',body)).data,p);
    if(created.link!==p.link||created.description!==p.description||b.rows.some(r=>r.id===created.id))throw Error('manufacturer part acknowledgement mismatch');
    pk=created.id;
   }else if(p.kind==='supplier-part'&&b.kind==='supplier-part'){
    const body={part:Number(p.partId),supplier:Number(p.supplierId),SKU:p.sku,description:p.description,packaging:p.packaging,...(p.manufacturerPartId?{manufacturer_part:Number(p.manufacturerPartId)}:{}),...(p.link?{link:p.link}:{})};
    const created=supplierPart((await this.call('api/company/part/','POST',body)).data,p);
    if(created.link!==p.link||created.description!==p.description||created.packaging!==p.packaging||b.rows.some(r=>r.id===created.id))throw Error('supplier part acknowledgement mismatch');
    pk=created.id;
   }else throw Error('baseline mismatch');
   await evidence.acknowledge(binding,pk);
  }catch{return result('unknown','no durable correlated acknowledgement; never resend')}
  return this.observe(prepared,approval,evidence);
 }
 async observe(raw:Prepared,approval:unknown,evidence:NativeReceiptEvidence){
  const prepared=structuredClone(raw),{input:p,binding}=await this.validate(prepared,approval),b=prepared.baseline;
  let ack;try{ack=await evidence.read(binding)}catch{return result('unknown','private evidence unreadable')}
  try{
   const target=await this.target(p.kind,false);matchesPreparedApi(target.api,prepared);const api=target.api;if(target.digest!==prepared.schemaSha256)return result('unknown','schema changed');
   const fresh=await this.current(p,api);
   if(!ack?.stockId&&(p.kind==='manufacturer-part'||p.kind==='supplier-part')&&b.kind===p.kind&&fresh.kind===p.kind){
    const same=(a:ManufacturerPart|SupplierPart,b:ManufacturerPart|SupplierPart)=>snapshotKey(a)===snapshotKey(b);
    const candidates=fresh.rows.filter(row=>{
     if(b.rows.some(old=>old.id===row.id))return false;
     if(p.kind==='manufacturer-part')return (row as ManufacturerPart).manufacturerId===p.manufacturerId&&(row as ManufacturerPart).mpn===p.mpn&&(row as ManufacturerPart).link===p.link&&(row as ManufacturerPart).description===p.description;
     return (row as SupplierPart).supplierId===p.supplierId&&(row as SupplierPart).sku===p.sku&&(row as SupplierPart).manufacturerPartId===p.manufacturerPartId&&(row as SupplierPart).link===p.link&&(row as SupplierPart).description===p.description&&(row as SupplierPart).packaging===p.packaging;
    });
    if(candidates.length===1&&snapshotKey(fresh.rows.filter(row=>row.id!==candidates[0].id))===snapshotKey(b.rows)){
     try{await evidence.acknowledge(binding,candidates[0].id);ack=await evidence.read(binding)}catch{return result('unknown','write may have succeeded; correlated acknowledgement recovery failed')}
    }else return result('unknown','write outcome is not uniquely recoverable; never resend');
   }
   if(!ack?.stockId)return result('unknown','no correlated acknowledgement; never resend');
   const pk=id(ack.stockId);
   if(p.kind==='source'&&b.kind==='source'&&fresh.kind==='source'){
    const created=fresh.rows.find(r=>r.id===pk);if(!created)return result('unknown','acknowledged attachment not visible');
    if(created.link!==p.url||created.comment!==p.comment||created.attachment!==null&&created.attachment!==''||snapshotKey(fresh.rows.filter(r=>r.id!==pk))!==snapshotKey(b.rows))return result('blocked','attachment baseline changed');
   }else if(p.kind==='parameter'&&b.kind==='parameter'&&fresh.kind==='parameter'){
    const row=fresh.before;if(!row)return result('unknown','parameter not visible');
    if(row.id!==pk||row.value!==p.value||row.note!==(b.before?.note??(api===232?null:'')))return result('blocked','parameter readback conflict');
   }else if(p.kind==='manufacturer-part'&&b.kind==='manufacturer-part'&&fresh.kind==='manufacturer-part'){
    const created=fresh.rows.find(r=>r.id===pk);if(!created)return result('unknown','acknowledged manufacturer part not visible');
    if(created.partId!==p.partId||created.manufacturerId!==p.manufacturerId||created.mpn!==p.mpn||created.link!==p.link||created.description!==p.description||snapshotKey(fresh.rows.filter(r=>r.id!==pk))!==snapshotKey(b.rows))return result('blocked','manufacturer part readback conflict');
   }else if(p.kind==='supplier-part'&&b.kind==='supplier-part'&&fresh.kind==='supplier-part'){
    const created=fresh.rows.find(r=>r.id===pk);if(!created)return result('unknown','acknowledged supplier part not visible');
    if(created.partId!==p.partId||created.supplierId!==p.supplierId||created.sku!==p.sku||created.manufacturerPartId!==p.manufacturerPartId||created.link!==p.link||created.description!==p.description||created.packaging!==p.packaging||snapshotKey(fresh.rows.filter(r=>r.id!==pk))!==snapshotKey(b.rows))return result('blocked','supplier part readback conflict');
   }else return result('blocked','baseline kind mismatch');
   return result('verified','correlated native record and reviewed readback');
  }catch{return result('unknown','enrichment readback unavailable')}
 }
 }
}
