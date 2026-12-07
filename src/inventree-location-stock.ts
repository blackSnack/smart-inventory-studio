import {legacyStockDecimal} from './native-legacy-stock.js';
import {InvenTreeReadProvider} from './domain.js';
import {InvenTreeReadAdapter,type LocationSummary} from './inventory-provider.js';
import {probeSchema} from './provider-schema.js';
export interface LocationStockRow {id:string;partId:string;locationId:string;quantity:string;batch?:string|null}
export interface LocationStockReadback {locationId:string;items:LocationStockRow[];hasPositiveQuantity:boolean}
const id=(v:unknown):string=>{const s=typeof v==='number'&&Number.isSafeInteger(v)?String(v):v;if(typeof s!=='string'||!(/^[1-9][0-9]{0,17}$/).test(s))throw Error('invalid stock ID');return s};
const decimal=(v:unknown):string=>{const s=typeof v==='number'&&Number.isSafeInteger(v)?String(v):v;if(typeof s!=='string'||s.length>128||!/^\d+(?:\.\d+)?$/.test(s))throw Error('invalid stock quantity');return s};
export class InvenTreeLocationStockReader{
 private constructor(private transport:InvenTreeReadProvider,private locations:InvenTreeReadAdapter,private legacy=false){}
 static async open(base:string,token:string,request:typeof fetch){
  const check=await probeSchema(base,token,[{key:'locations',path:'/api/stock/location/',method:'get'},{key:'stock',path:'/api/stock/',method:'get'},{key:'legacy',path:'/api/part/parameter/',method:'get'},{key:'modern',path:'/api/parameter/',method:'get'}],request);
  if(check.operations.some(o=>['locations','stock'].includes(o.key)&&!o.declared))throw Error('location stock API not declared');
  const legacy=check.operations.some(o=>o.key==='legacy'&&o.declared)&&!check.operations.some(o=>o.key==='modern'&&o.declared);
  return new InvenTreeLocationStockReader(new InvenTreeReadProvider(base,token,request),new InvenTreeReadAdapter(base,token,request),legacy);
 }
 async getLocationStock(locationId:string):Promise<LocationStockReadback>{
  if(id(locationId)!==locationId)throw Error('invalid location ID');
  return this.readLeaf(locationId,await this.locations.getLocations());
 }
 // Explicit bulk read, with a single tree snapshot and at most four concurrent leaf reads.
 // Cancellation prevents new requests; in-flight requests may finish but are ignored by the caller.
 async getLocationStocks(locationIds:string[],signal?:AbortSignal):Promise<PromiseSettledResult<LocationStockReadback>[]>{
  const ids=[...locationIds];if(new Set(ids).size!==ids.length||ids.some(x=>id(x)!==x)||ids.length>10000)throw Error('invalid leaf read set');
  signal?.throwIfAborted();if(!ids.length)return [];
  const locations=await this.locations.getLocations(),results:PromiseSettledResult<LocationStockReadback>[]=new Array(ids.length);let next=0;
  await Promise.all(Array.from({length:Math.min(4,ids.length)},async()=>{while(next<ids.length){signal?.throwIfAborted();const i=next++;try{results[i]={status:'fulfilled',value:await this.readLeaf(ids[i],locations)}}catch(reason){results[i]={status:'rejected',reason}}}}));
  signal?.throwIfAborted();return results;
 }
 async getStockUnderLocation(rootLocationId:string):Promise<LocationStockRow[]>{
  if(id(rootLocationId)!==rootLocationId)throw Error('invalid location ID');
  const seen=new Set<string>();
  const rows=await this.transport.list('api/stock/',{location:rootLocationId,cascade:'true',in_stock:'true'});
  const items:LocationStockRow[]=[];
  for(const raw of rows){
   if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('invalid stock row');
   const r=raw as Record<string,unknown>;
   if(r.location===null||r.location===undefined)continue;
   const stockId=id(r.pk),partId=id(r.part),locationId=id(r.location);
   if(seen.has(stockId))continue;
   const batch=r.batch;if(batch!==undefined&&batch!==null&&typeof batch!=='string')throw Error('invalid stock batch');
   seen.add(stockId);
   items.push({id:stockId,partId,locationId,quantity:this.legacy?legacyStockDecimal(r.quantity):decimal(r.quantity),...(batch===undefined?{}:{batch})});
  }
  return items;
 }
 private async readLeaf(locationId:string,locations:LocationSummary[]):Promise<LocationStockReadback>{
  const location=locations.find(l=>l.id===locationId);
  if(!location||location.structural||locations.some(l=>l.parentId===locationId))throw Error('not a storage leaf');
  const seen=new Set<string>();
  const items=(await this.transport.list('api/stock/',{location:locationId,cascade:'false'})).map(raw=>{
   if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('invalid stock row');
   const r=raw as Record<string,unknown>,stockId=id(r.pk),partId=id(r.part);
   if(id(r.location)!==locationId||seen.has(stockId))throw Error('unexpected or duplicate stock row');
   const batch=r.batch;if(batch!==undefined&&batch!==null&&typeof batch!=='string')throw Error('invalid stock batch');
   seen.add(stockId);return {id:stockId,partId,locationId,quantity:this.legacy?legacyStockDecimal(r.quantity):decimal(r.quantity),...(batch===undefined?{}:{batch})};
  });
  return {locationId,items,hasPositiveQuantity:items.some(i=>/[1-9]/.test(i.quantity))};
 }
}
