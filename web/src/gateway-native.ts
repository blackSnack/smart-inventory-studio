import {GatewayClient,GatewayError} from './gateway-client';
import type {BrowserNativeWorkflow,BrowserPreparation,BrowserApproval,BrowserWorkRecord,NativeQueueItem,NativeWorkResult} from '../../src/browser-native-workflow';
import type {IndexedDbNativeWorkStore} from '../../src/indexeddb-native-workflow';
export type NativeQueueStore=Pick<IndexedDbNativeWorkStore,'close'|'list'|'get'|'getQueue'|'saveQueue'|'resumeQueue'|'stopQueue'|'abandonUnsent'>;
type Mode='disposable'|'production';
export type ProductionReadiness={targetBase:string;allowPrivateHttp:boolean;softwareVersion:'0.16.7'|'1.7.4';apiVersion:232|570;actorId:string;schemaSha256:string;catalogVersion:string;catalogSha256:string;productionEvidence:unknown;writeEnabled:false};
type Context={mode:Mode;disposableConfirmed?:true;productionActivationConfirmed?:true;productionEvidence?:unknown};
type RecordDto={scope:string;state:string;preparation:BrowserPreparation;approval:BrowserApproval|null;ackBinding:string|null;ack:unknown;result:NativeWorkResult|null};
export type BatchCreateLocationInput={parentId:string|null;name:string;description?:string;structural?:false;allowNonStructuralParent?:boolean};
export type BatchCreateLocationsResult={
 status:'verified'|'partial'|'failed';
 requested:number;
 created:{index:number;id:string;name:string;parentId:string|null}[];
 failed:{index:number;name:string;parentId:string|null;status:number;error:string}[];
 treeConsistent:boolean;
};
export type BatchDeleteBlockedItem={id:string;name?:string;code:string;message:string};
export type BatchDeleteLocationsResult={
 status:'verified'|'partial'|'failed'|'blocked';
 requested:number;
 deleted:{id:string;name:string;parentId:string|null}[];
 blocked:BatchDeleteBlockedItem[];
 failed:{id:string;name:string;parentId:string|null;status:number;error:string}[];
 treeConsistent:boolean;
};
export class GatewayNativeRunner{
 private constructor(private client:GatewayClient,private context:Context,readonly scope:string,readonly mode:Mode,readonly productionEvidenceSha256?:string,private readonly productionStockMergeAuthorized=false){}
 get stockMergeAllowed(){return this.mode==='disposable'||this.productionStockMergeAuthorized}
 static async open(client:GatewayClient,context:Context){
  const r=await client.request<{scope:string;mode:Mode;productionEvidenceSha256?:string;productionStockMergeAuthorized?:true;writeEnabled:false}>('/api/v1/native-context','POST',context);
  if(r.mode!==context.mode||r.writeEnabled!==false||!r.scope.startsWith(r.mode+':'))throw Error('invalid native context');
  return new GatewayNativeRunner(client,context,r.scope,r.mode,r.productionEvidenceSha256,r.productionStockMergeAuthorized===true)
 }
 static productionReadiness(client:GatewayClient){return client.request<ProductionReadiness>('/api/v1/native-context/production-readiness','POST',{})}
 private contextRead<T>(action:string,extra:object){return this.client.request<T>('/api/v1/native-context/'+action,'POST',{...this.context,scope:this.scope,...extra})}
 async listChoices(kind:Parameters<BrowserNativeWorkflow['listChoices']>[0],locationId?:string){return (await this.contextRead<{items:Awaited<ReturnType<BrowserNativeWorkflow['listChoices']>>}>('choices',{kind,locationId})).items}
 async partIpnExists(query:string){const r=await this.contextRead<{exists:boolean}>('part-ipn',{query});if(typeof r.exists!=='boolean')throw Error('invalid exact IPN result');return r.exists}
 async searchParts(query:string){return (await this.contextRead<{items:Awaited<ReturnType<BrowserNativeWorkflow['searchParts']>>}>('search',{query})).items}
 async readMetadata(locationId:string){return (await this.contextRead<{metadata:Awaited<ReturnType<BrowserNativeWorkflow['readMetadata']>>}>('metadata',{locationId})).metadata}
 async photoFields(draft:Parameters<BrowserNativeWorkflow['photoFields']>[0],categoryId:string){return (await this.contextRead<{items:Awaited<ReturnType<BrowserNativeWorkflow['photoFields']>>}>('photo-fields',{draft,categoryId})).items}
 async prepareQueueItem(input:NativeQueueItem){const r=await this.client.request<{preparation:BrowserPreparation}>('/api/v1/native/prepare','POST',{...this.context,input,queueScope:this.scope});if(r.preparation.scope!==this.scope||r.preparation.id!==input.id)throw Error('native preparation scope changed');return r.preparation}
 private activation(){return this.mode==='disposable'?{disposableConfirmed:true}:{productionActivationConfirmed:true}}
 async execute(p:BrowserPreparation,approval:BrowserApproval){if(p.scope!==this.scope)throw Error('native scope changed');return (await this.client.request<{result:NativeWorkResult}>('/api/v1/native/'+encodeURIComponent(p.id)+'/execute','POST',{...this.activation(),approval})).result}
 async batchCreateLocations(items:BatchCreateLocationInput[]){return this.client.request<BatchCreateLocationsResult>('/api/v1/native/batch-locations/create','POST',{...this.context,physicalConfirmed:true,items})}
 async batchDeleteLocations(locationIds:string[]){return this.client.request<BatchDeleteLocationsResult>('/api/v1/native/batch-locations/delete','POST',{...this.context,physicalConfirmed:true,locationIds})}
 async recover(id:string){return (await this.client.request<{result:NativeWorkResult}>('/api/v1/native/'+encodeURIComponent(id)+'/recover','POST',this.activation())).result}
 store():NativeQueueStore{
  const c=this.client,scope=this.scope,check=(s:string)=>{if(s!==scope)throw Error('native scope changed')};
  const queue=<T>(s:string,action:string,extra:object={})=>{check(s);return c.request<T>('/api/v1/native-context/queue','POST',{scope,action,...extra})};
  return {close(){},async list(s){check(s);return (await c.request<{items:BrowserWorkRecord[]}>('/api/v1/native-context/history','POST',{scope,action:'list'})).items},async get(s,id){check(s);try{const r=await c.request<RecordDto>('/api/v1/native/'+encodeURIComponent(id));if(r.scope!==scope)throw Error('native scope changed');if(!r.approval)return undefined;return {preparation:r.preparation,approval:r.approval,state:r.state as BrowserWorkRecord['state'],...(r.ackBinding===null?{}:{ackBinding:r.ackBinding}),...(r.ack===null?{}:{ack:r.ack}),...(r.result===null?{}:{result:r.result})}}catch(e){if(e instanceof GatewayError&&e.status===404)return undefined;throw e}},async getQueue(s){return (await queue<{items:NativeQueueItem[]}>(s,'get')).items},async resumeQueue(s){return (await queue<{items:NativeQueueItem[]}>(s,'resume')).items},async saveQueue(s,items){await queue(s,'save',{items})},async stopQueue(s,head){await queue(s,'stop',{head})},async abandonUnsent(s,id){check(s);await c.request('/api/v1/native/'+encodeURIComponent(id)+'/stop','POST',{})}};
 }
}
