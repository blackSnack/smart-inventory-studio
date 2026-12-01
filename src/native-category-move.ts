import {assertLocalOperationContext,type LocalOperationContext} from './local-operation-context.js';
import {fixtureEvidenceFor,type FixtureEvidenceConfig,type FixtureEvidenceStore} from './fixture-operation-evidence.js';
import {probeSchema} from './provider-schema.js';
import {InvenTreeReadProvider} from './domain.js';
import type {Operation,OperationTransport,Observation} from './operation-journal.js';

type Row=Record<string,unknown>;
type Definition={id:string;name:string;expectedParentId:string|null;newParentId:string;newParentName:string};
const obj=(x:unknown):Row=>{if(!x||typeof x!=='object'||Array.isArray(x))throw Error('invalid category record');return x as Row};
const id=(x:unknown):string=>{const s=typeof x==='number'&&Number.isSafeInteger(x)?String(x):x;if(typeof s!=='string'||!(/^[1-9][0-9]{0,15}$/).test(s)||!Number.isSafeInteger(Number(s)))throw Error('invalid category ID');return s};
const parentId=(x:unknown):string|null=>x===null||x===undefined||x===''?null:id(x);
const text=(x:unknown,max:number):string=>{if(typeof x!=='string'||!x.trim()||x.length>max||/[\u0000-\u001f]/.test(x))throw Error('invalid category name');return x};
const norm=(s:string)=>s.normalize('NFKC').trim().toLowerCase();
function parse(op:Operation):Definition{
 if(op.kind!=='move-category'||typeof op.id!=='string'||!op.id.trim()||op.id.length>128)throw Error('invalid category move operation');
 const p=obj(op.payload);
 if(p.expectedAbsent!==true||p.sourceReviewed!==true||p.identityConfirmed!==true)throw Error('explicit category identity and source review required');
 return {id:id(p.categoryId),name:text(p.expectedName,100),expectedParentId:parentId(p.expectedParentId),
  newParentId:id(p.newParentId),newParentName:text(p.newParentName,100)};
}
const route=(d:Definition)=>'api/part/category/'+d.id+'/';
const body=(d:Definition)=>({parent:Number(d.newParentId)});
function rowMatches(raw:unknown,d:Definition){
 const r=obj(raw);return id(r.pk)===d.id&&text(r.name,100)===d.name&&parentId(r.parent)===d.newParentId;
}
export class NativeCategoryMoveTransport implements OperationTransport{
 private constructor(private evidence:FixtureEvidenceStore,private base:URL,private token:string,private request:typeof fetch,private read:InvenTreeReadProvider){}
 static async open(config:{base:string;token:string;fixtureOnly:true}&FixtureEvidenceConfig,request:typeof fetch){
  const evidence=fixtureEvidenceFor(config),base=new URL(config.base.endsWith('/')?config.base:config.base+'/');
  if(config.fixtureOnly!==true||base.protocol!=='https:'||!base.hostname.endsWith('.test')||base.username||base.password||base.search||base.hash||!config.token.trim())throw Error('isolated category move fixture required');
  return NativeCategoryMoveTransport.openTransport(base,config.token,request,evidence);
 }
 static async openLocalAcceptance(ctx:LocalOperationContext,evidence:FixtureEvidenceStore){
  assertLocalOperationContext(ctx,evidence);
  return NativeCategoryMoveTransport.openTransport(new URL(ctx.base),ctx.token,ctx.request,evidence);
 }
 private static async openTransport(base:URL,token:string,request:typeof fetch,evidence:FixtureEvidenceStore){
  const required:{key:string;path:string;method:'get'|'patch'}[]=[
   {key:'category-list',path:'/api/part/category/',method:'get'},
   {key:'part-list',path:'/api/part/',method:'get'},
   {key:'category-parent-update',path:'/api/part/category/{id}/',method:'patch'}
  ];
  const schema=await probeSchema(base.href,token,required,request);
  if(schema.operations.some(o=>!o.declared))throw Error('category move API not declared');
  return new NativeCategoryMoveTransport(evidence,base,token,request,new InvenTreeReadProvider(base.href,token,request));
 }
 private async categories(){return (await this.read.list('api/part/category/')).map(obj)}
 private async parts(){return (await this.read.list('api/part/')).map(obj)}
 async send(operation:Operation){
  const op=structuredClone(operation),d=parse(op);
  if(!await this.evidence.claim(op))throw Error('category move already attempted; observe only');
  const [categories]=await Promise.all([this.categories(),this.parts()]);
  const source=categories.find(r=>id(r.pk)===d.id),target=categories.find(r=>id(r.pk)===d.newParentId);
  if(!source||!target)throw Error('category identity not found');
  if(text(source.name,100)!==d.name||parentId(source.parent)!==d.expectedParentId)throw Error('category parent changed; refresh and review');
  if(source.structural===true)throw Error('structural category cannot be moved by this operation');
  if(target.structural!==true)throw Error('destination must be an explicit structural category');
  if(d.id===d.newParentId)throw Error('category cannot be its own parent');
  if(text(target.name,100)!==d.newParentName)throw Error('destination category identity changed');
  const byId=new Map(categories.map(r=>[id(r.pk),r]));
  let cursor:Row|undefined=target;const seen=new Set<string>();
  while(cursor){
   const current=id(cursor.pk);if(current===d.id)throw Error('category move would create a hierarchy cycle');
   if(seen.has(current))throw Error('existing category hierarchy is cyclic');seen.add(current);
   const p=parentId(cursor.parent);if(p===null)break;cursor=byId.get(p);
   if(!cursor)throw Error('destination hierarchy is incomplete');
  }
  if(categories.some(r=>id(r.pk)!==d.id&&parentId(r.parent)===d.newParentId&&norm(text(r.name,100))===norm(d.name)))throw Error('duplicate category name under destination');
  const response=await this.request(new URL(route(d),this.base),{
   method:'PATCH',headers:{Authorization:'Token '+this.token,Accept:'application/json','Content-Type':'application/json'},
   cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000),body:JSON.stringify(body(d))
  });
  if(response.status!==200)throw Error('category parent update was not acknowledged');
  const ack=obj(await response.json());
  if(!rowMatches(ack,d))throw Error('category move acknowledgement mismatch');
  await this.evidence.record(op,{id:d.id});
 }
 async observe(operation:Operation):Promise<Observation>{
  try{
   const op=structuredClone(operation),d=parse(op),ack=await this.evidence.read<{id:string}>(op);
   if(!ack)return {status:'unknown',evidence:'No correlated category move acknowledgement; no replay'};
   if(ack.id!==d.id)return {status:'blocked',evidence:'Category move acknowledgement identity changed'};
   const categories=await this.categories(),source=categories.filter(r=>id(r.pk)===d.id),target=categories.filter(r=>id(r.pk)===d.newParentId);
   if(source.length!==1||target.length!==1||!rowMatches(source[0],d)||text(target[0].name,100)!==d.newParentName)return {status:'blocked',evidence:'Category hierarchy readback mismatch'};
   const duplicates=categories.filter(r=>id(r.pk)!==d.id&&parentId(r.parent)===d.newParentId&&norm(text(r.name,100))===norm(d.name));
   if(duplicates.length)return {status:'blocked',evidence:'Destination category identity is ambiguous'};
   return {status:'verified',evidence:'Category parent migration read back with unchanged category identity'};
  }catch{return {status:'unknown',evidence:'Category hierarchy readback unavailable'}}
 }
}
