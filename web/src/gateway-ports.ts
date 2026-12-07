import type {GatewayClient,Connections} from './gateway-client';
import {InventorySession,type InventoryFeatureSet,type SearchParameterTemplate,type SearchParameterValue,type PartRecord,type CategoryRef,type ParameterTemplateRef} from '../../src/inventory-contract';
import type {LocationSummary,PartSummary,StockDistribution} from '../../src/inventory-provider';
import type {InvenTreeCatalogReadAdapter} from '../../src/inventree-catalog-read';
import type {InvenTreeAssociationReader,ScalarTypeReview} from '../../src/inventree-association-read';
import type {InvenTreeMetadataReadAdapter} from '../../src/inventree-metadata-read';
import type {InvenTreeLocationStockReader,LocationStockReadback,LocationStockRow} from '../../src/inventree-location-stock';
import type {CabinetMetadata} from '../../src/cabinet-metadata';
import type {EnrichmentProvider,EnrichmentRequest,EnrichmentResult} from '../../src/ai-enrichment-provider';
import type {Catalog} from '../../src/catalog';
import type {PhotoDraft} from '../../src/ai-provider';
import type {CodeObservation,LabelEvidence} from '../../src/photo-intake';
import type {PhotoInventoryMatch} from '../../src/photo-inventory-match';
export type CatalogPort=Pick<InvenTreeCatalogReadAdapter,'getPart'|'getCategories'|'getParameterTemplates'|'readEnrichmentCandidate'|'getParameterRecords'>;
export type AssociationPort=Pick<InvenTreeAssociationReader,'readCandidate'>;
export type MetadataPort=Pick<InvenTreeMetadataReadAdapter,'getCabinet'>;
export type StockPort=Pick<InvenTreeLocationStockReader,'getLocationStock'|'getLocationStocks'>&{getStockUnderLocation?:(rootLocationId:string,signal?:AbortSignal)=>Promise<LocationStockRow[]>};
export type ManagedGateway={client:GatewayClient;connections:Connections};
export function gatewayInventory(client:GatewayClient){
 let cachedCaps:{value:InventoryFeatureSet;expiresAt:number}|null=null;
 let inFlightCaps:Promise<InventoryFeatureSet>|null=null;
 const capabilities=()=>{
  const now=Date.now();
  if(cachedCaps&&cachedCaps.expiresAt>now)return Promise.resolve(cachedCaps.value);
  if(!inFlightCaps){
   inFlightCaps=client.request<InventoryFeatureSet>('/api/v1/capabilities').then(v=>{cachedCaps={value:v,expiresAt:Date.now()+30_000};return v}).finally(()=>{inFlightCaps=null});
  }
  return inFlightCaps;
 };
 const read={searchParts:(q:string)=>client.all<PartSummary>('parts',{q}),getStockByPart:(id:string)=>client.all<StockDistribution>('stock',{partId:id}),getLocations:()=>client.all<LocationSummary>('locations'),getCapabilities:capabilities};
 const baseline=(id:string)=>client.request<Awaited<ReturnType<InvenTreeCatalogReadAdapter['readEnrichmentCandidate']>>>('/api/v1/enrichment-baseline/'+encodeURIComponent(id));
 const catalog:CatalogPort={getPart:id=>client.request<PartRecord>('/api/v1/parts/'+encodeURIComponent(id)),getCategories:()=>client.all<CategoryRef>('categories'),getParameterTemplates:id=>client.all<ParameterTemplateRef>('parameters',{categoryId:id}),readEnrichmentCandidate:baseline,getParameterRecords:async id=>(await baseline(id)).parameterRecords};
 const association:AssociationPort={readCandidate:(instanceId:string,reviews:readonly ScalarTypeReview[]=[])=>client.request('/api/v1/association-baseline','POST',{instanceId,reviews})};
 const metadata:MetadataPort={getCabinet:async id=>(await client.request<{cabinet:CabinetMetadata|null}>('/api/v1/metadata?'+new URLSearchParams({locationId:id}))).cabinet};
 const getStock=async(id:string,signal?:AbortSignal):Promise<LocationStockReadback>=>{const items=await client.all<LocationStockRow>('stock',{locationId:id},signal);return {locationId:id,items,hasPositiveQuantity:items.some(x=>Number(x.quantity)>0)}};
 const stock:StockPort={getLocationStock:getStock,getLocationStocks:async(ids,signal)=>{const results:PromiseSettledResult<LocationStockReadback>[]=[];for(const id of ids){signal?.throwIfAborted();try{results.push({status:'fulfilled',value:await getStock(id,signal)})}catch(reason){results.push({status:'rejected',reason})}}return results},getStockUnderLocation:(rootLocationId:string,signal?:AbortSignal)=>client.all<LocationStockRow>('stock',{locationId:rootLocationId,cascade:'true'},signal)};
 const session=new InventorySession({instanceId:'gateway-read:'+crypto.randomUUID(),read,catalog,capabilities,parameterSearch:{probe:()=>client.all<SearchParameterTemplate>('parameters'),values:templateId=>client.all<SearchParameterValue>('parameters',{templateId})}});
 return {session,catalog,association,metadata,stock};
}
export function gatewayPhotoExtractor(client:GatewayClient){
 return {extract:async(data:string,_catalog:Catalog,codes:CodeObservation[],signal?:AbortSignal)=>{
  const match=/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(data);if(!match)throw Error('invalid encoded photo');
  const raw=atob(match[1]);if(raw.length>8*1024*1024)throw Error('photo exceeds Gateway limit');
  const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0)),body=new FormData();body.append('photo',new Blob([bytes],{type:'image/jpeg'}),'photo.jpg');body.append('codes',JSON.stringify(codes));
  return (await client.request<{evidence:LabelEvidence}>('/api/v1/photo-intake/recognize','POST',body,signal)).evidence;
 }};
}
export function gatewayMatch(client:GatewayClient,draft:PhotoDraft,signal?:AbortSignal){
 const {name,manufacturer,mpn,supplier,sku,category}=draft;
 return client.request<{result:PhotoInventoryMatch;parts:PartSummary[];categoryId:string|null;categoryStatus:string}>('/api/v1/photo-intake/match','POST',{name,manufacturer,mpn,supplier,sku,category},signal);
}
export function gatewayEnrichment(client:GatewayClient,catalog:Catalog):EnrichmentProvider{
 return {async enrich(input:EnrichmentRequest,signal?:AbortSignal):Promise<EnrichmentResult>{
  const category=catalog.categories.find(c=>c.key===input.category);if(!category)throw Error('invalid category');
  const allowedKeys=input.allowedKeys.filter(k=>category.parameters.includes(k)),known=Object.fromEntries(Object.entries(input.known).filter(([k])=>category.parameters.includes(k)));
  if(!allowedKeys.length)return {suggestions:[],requiresReview:true,retrievalVerified:false};
  const {name,manufacturer,mpn,supplier,sku,sourceUrls}=input;
  return client.request('/api/v1/enrichment/suggest','POST',{name,category:input.category,manufacturer,mpn,supplier,sku,known,allowedKeys,sourceUrls},signal);
 }};
}
