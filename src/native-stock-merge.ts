import {assertProductionStockMerge} from './native-production-authorization.js';
import {assertLocalOperationContext,type LocalOperationContext} from './local-operation-context.js';
import {InvenTreeReadProvider} from './domain.js';
import {InvenTreeReadAdapter} from './inventory-provider.js';
import {normalizeNativeTransferStock} from './isolated-stock-transfer.js';
import {legacyStockDecimal,readNativeStockByLocation,verifyLegacyLocationAncestors} from './native-legacy-stock.js';
import {receiptId,receiptDecimal} from './receipt-stock-baseline.js';
import {isRetiredLocationName} from './native-retired-location.js';
import {probeSchema} from './provider-schema.js';
import {snapshotKey} from './approved-snapshot.js';
import type {FixtureEvidenceStore} from './fixture-operation-evidence.js';
import type {Operation,OperationTransport,Observation} from './operation-journal.js';

type Row=Record<string,unknown>;
type Stock=ReturnType<typeof normalizeNativeTransferStock>;
const obj=(x:unknown):Row=>{if(!x||typeof x!=='object'||Array.isArray(x))throw Error('invalid merge record');return x as Row};
const eq=(a:unknown,b:unknown)=>snapshotKey(a)===snapshotKey(b);
const sort=(rows:Stock[])=>rows.slice().sort((a,b)=>a.id.localeCompare(b.id));
type PartStock={id:string;location:string|null;quantity:string};
const partSort=(rows:PartStock[])=>rows.slice().sort((a,b)=>a.id.localeCompare(b.id));
function partStockRow(x:unknown,legacy:boolean):PartStock{const r=obj(x);return {id:receiptId(r.pk),location:r.location===null?null:receiptId(r.location),quantity:legacy?legacyStockDecimal(r.quantity):receiptDecimal(r.quantity)}}
const partProjection=(r:Stock):PartStock=>({id:r.id,location:r.location,quantity:r.quantity});
const emptyText=(x:unknown)=>x===null||x==='';
function sum(qs:string[]){const scale=Math.max(...qs.map(x=>x.split('.')[1]?.length??0));const total=qs.reduce((n,q)=>{const [i,f='']=q.split('.');return n+BigInt(i+f.padEnd(scale,'0'))},0n).toString().padStart(scale+1,'0');return receiptDecimal(scale?total.slice(0,-scale)+'.'+total.slice(-scale):total)}
function selected(o:Operation){
 if(o.kind!=='merge-stock'||!o.id.trim()||o.payload.physicalConfirmed!==true||o.payload.historyLossConfirmed!==true)throw Error('explicit merge and history confirmation required');
 const p=o.payload;if(!Array.isArray(p.items)||p.items.length<2||p.items.length>100)throw Error('select two or more StockItems');
 const items=p.items.map(x=>{const r=obj(x);return {id:receiptId(r.stockItemId),location:receiptId(r.locationId),quantity:receiptDecimal(r.quantity)}});
 if(new Set(items.map(x=>x.id)).size!==items.length)throw Error('duplicate selected StockItem');
 const target=receiptId(p.targetId),part=receiptId(p.partId);if(items[0].location!==target)throw Error('retain a StockItem already at the destination');
 return {items,target,part,locations:[...new Set(items.map(x=>x.location))].sort()};
}
async function current(ctx:LocalOperationContext,p:ReturnType<typeof selected>){
 const read=new InvenTreeReadProvider(ctx.base,ctx.token,ctx.request),tree=await new InvenTreeReadAdapter(ctx.base,ctx.token,ctx.request).getLocations();
 for(const loc of p.locations)if(!tree.some(x=>x.id===loc&&!x.structural&&!isRetiredLocationName(x.name))||tree.some(x=>x.parentId===loc))throw Error('merge requires real active leaf locations');
 if(ctx.apiVersion===232)await verifyLegacyLocationAncestors(read,tree,p.locations);
 const rows:Stock[]=[];for(const loc of p.locations){const found=(await readNativeStockByLocation(read,loc,ctx.apiVersion===232)).map(normalizeNativeTransferStock);if(found.some(x=>x.location!==loc))throw Error('stock scope mismatch');rows.push(...found)}
 if(new Set(rows.map(x=>x.id)).size!==rows.length)throw Error('duplicate stock across locations');
 const partRows=await read.getStockByPart(p.part);if(partRows.some(x=>receiptId(obj(x).part)!==p.part))throw Error('part stock scope mismatch');
 const partStock=partSort(partRows.map(x=>partStockRow(x,ctx.apiVersion===232))),ids=partStock.map(x=>x.id).sort();
 if(new Set(ids).size!==ids.length||!eq(partStock.filter(x=>x.location!==null&&p.locations.includes(x.location)),partSort(rows.filter(x=>x.part===p.part).map(partProjection))))throw Error('inconsistent part and location stock evidence');
 return {rows:sort(rows),partIds:ids,partStock};
}
export async function hydrateNativeStockMerge(ctx:LocalOperationContext,o:Operation):Promise<Operation>{
 const p=selected(o);return {...o,payload:{...o.payload,baseline:await current(ctx,p)}};
}
function plan(o:Operation,legacy:boolean){
 const p=selected(o),baseline=obj(o.payload.baseline);if(!Array.isArray(baseline.rows)||!Array.isArray(baseline.partIds))throw Error('reviewed merge baseline required');
 const before=baseline.rows as Stock[],partIds=baseline.partIds.map(receiptId);if(new Set(partIds).size!==partIds.length||new Set(before.map(x=>x.id)).size!==before.length)throw Error('invalid merge baseline');
 const items=p.items.map(x=>{const r=before.find(y=>y.id===x.id);if(!r||r.location!==x.location||r.quantity!==x.quantity||r.part!==p.part||!partIds.includes(r.id)||!r.inStock||r.isBuilding||r.quantity==='0'||r.allocated!=='0'||r.status!=='10'||!emptyText(r.serial)||r.parent!==null||r.children!=='0'||r.installed!=='0'||r.customer!==null||r.belongsTo!==null||r.consumedBy!==null||r.sales!==null||r.purchase!==null||r.owner!==null)throw Error('only ordinary unallocated nonserialized stock without lifecycle references may merge');return r});
 const base=items[0];if(items.some(x=>x.batch!==base.batch||x.supplier!==base.supplier||x.packaging!==base.packaging||x.expiry!==base.expiry))throw Error('merge identity or batch mismatch');
 const quantity=sum(items.map(x=>x.quantity));if(legacy)legacyStockDecimal(quantity);
 const removed=new Set(items.slice(1).map(x=>x.id)),after=sort(before.filter(x=>!removed.has(x.id)).map(x=>x.id===base.id?{...x,quantity}:x));
 // Older prepared records have only the Part ID set. They remain observation-only;
 // new dispatch requires a complete Part-wide quantity/location baseline.
 const partStock=baseline.partStock===undefined?undefined:partSort((()=>{if(!Array.isArray(baseline.partStock))throw Error('invalid part stock baseline');return baseline.partStock.map(x=>{const r=obj(x);return {id:receiptId(r.id),location:r.location===null?null:receiptId(r.location),quantity:receiptDecimal(r.quantity)}})})());
 if(partStock&&(!eq(partStock.map(x=>x.id).sort(),partIds)||!eq(partStock.filter(x=>x.location!==null&&p.locations.includes(x.location)),partSort(before.filter(x=>x.part===p.part).map(partProjection)))))throw Error('inconsistent reviewed part stock evidence');
 const afterPartStock=partStock?.filter(x=>!removed.has(x.id)).map(x=>x.id===base.id?{...x,quantity}:x);
 return {...p,before,partIds,after,afterIds:partIds.filter(x=>!removed.has(x)),partStock,afterPartStock,base,quantity};
}
async function readObject(ctx:LocalOperationContext,path:string){const r=await ctx.request(new URL(path,ctx.base),{headers:{Authorization:'Token '+ctx.token,Accept:'application/json'},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error('merge reference read failed');return obj(await r.json())}
async function checkReferences(ctx:LocalOperationContext,p:ReturnType<typeof plan>){
 const read=new InvenTreeReadProvider(ctx.base,ctx.token,ctx.request),legacy=ctx.apiVersion===232;
 // API 232 supports the part test-result filter; both versions return stock_item.
 const tests=await read.list('api/stock/test/',{part:p.part});
 if(tests.some(x=>p.items.some(y=>y.id===receiptId(obj(x).stock_item))))throw Error('stock test results require preservation');
 let policy:unknown;
 for(const item of p.items){
  const detail=await readObject(ctx,'api/stock/'+item.id+'/?tags=true');
  const actual=normalizeNativeTransferStock({...detail,...(legacy?{in_stock:true,quantity:legacyStockDecimal(detail.quantity),allocated:legacyStockDecimal(detail.allocated)}:{})});
  if(!eq(actual,p.before.find(x=>x.id===item.id)))throw Error('stock detail changed');
  if(detail.build!==null||detail.purchase_price!==null||!emptyText(detail.link)||!emptyText(detail.barcode_hash)||!Array.isArray(detail.tags)||detail.tags.length||legacy&&!emptyText(detail.notes)||!legacy&&String(detail.status_custom_key)!==actual.status||typeof detail.delete_on_deplete!=='boolean')throw Error('stock has protected attributes or incomplete evidence');
  if(policy!==undefined&&policy!==detail.delete_on_deplete)throw Error('different depletion policy');policy=detail.delete_on_deplete;
  const meta=await readObject(ctx,legacy?'api/stock/'+item.id+'/metadata/':'api/metadata/stockitem/'+item.id+'/');
  if(Object.keys(obj(meta.metadata)).length)throw Error('stock metadata requires preservation');
  if((await read.list('api/attachment/',{model_type:'stockitem',model_id:item.id})).length)throw Error('stock attachments require preservation');
  if(!legacy&&(await read.list('api/note/',{model_type:'stock.stockitem',model_id:item.id,template:'false'})).length)throw Error('stock notes require preservation');
 }
}
export class NativeStockMergeTransport implements OperationTransport{
 private constructor(private ctx:LocalOperationContext,private evidence:FixtureEvidenceStore){}
 static async openLocalAcceptance(ctx:LocalOperationContext,evidence:FixtureEvidenceStore){
  assertLocalOperationContext(ctx,evidence);
  assertProductionStockMerge(ctx.production);
  const e=await probeSchema(ctx.base,ctx.token,[{key:'locations',path:'/api/stock/location/',method:'get'},{key:'stock',path:'/api/stock/',method:'get'},{key:'merge',path:'/api/stock/merge/',method:'post'}],ctx.request);
  if(e.operations.some(x=>!x.declared))throw Error('merge API not declared');
  return new NativeStockMergeTransport(ctx,evidence);
 }
 async send(o:Operation){
  const s=structuredClone(o),p=plan(s,this.ctx.apiVersion===232);
  if(!await this.evidence.claim(s))throw Error('already attempted; observe only');
  if(!p.partStock||!eq(await current(this.ctx,p),{rows:p.before,partIds:p.partIds,partStock:p.partStock}))throw Error('reviewed merge baseline changed or lacks full part stock evidence');
  await checkReferences(this.ctx,p);
  const r=await this.ctx.request(new URL('api/stock/merge/',this.ctx.base),{method:'POST',headers:{Authorization:'Token '+this.ctx.token,Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify({items:p.items.map(x=>({item:Number(x.id)})),location:Number(p.target),allow_mismatched_suppliers:false,allow_mismatched_status:false}),cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!r.ok)throw Error('merge HTTP '+r.status);await this.evidence.record(s,snapshotKey(s));
 }
 async observe(o:Operation):Promise<Observation>{
  try{const p=plan(o,this.ctx.apiVersion===232);if(await this.evidence.read<string>(o)!==snapshotKey(o))return {status:'unknown',evidence:'No correlated merge acknowledgement; never resend'};
   const now=await current(this.ctx,p),scope=p.partStock?now:{rows:now.rows,partIds:now.partIds};
   if(eq(scope,{rows:p.after,partIds:p.afterIds,...(p.partStock?{partStock:p.afterPartStock}:{})}))return {status:'verified',evidence:p.partStock?'Retained StockItem ID, exact summed quantity, removed IDs absent, all other Part quantities/locations and scoped stock unchanged':'Legacy preparation: retained StockItem ID and exact summed quantity, removed IDs absent from Part, other scoped stock unchanged'};
   return eq(scope,{rows:p.before,partIds:p.partIds,...(p.partStock?{partStock:p.partStock}:{})})?{status:'unknown',evidence:'Original stock remains; never resend'}:{status:'blocked',evidence:'Merge stock conservation conflict'};
  }catch{return {status:'unknown',evidence:'Merge readback unavailable'}}
 }
}
