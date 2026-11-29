import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {authorizeProductionNativeTarget,nativeCatalogHash} from '../dist/native-production-authorization.js';
import {contractWrites,contractWrites232} from '../dist/inventree-contract-evidence.js';
import {NativeOperationsAcceptance,nativeOperationsPreparationHash} from '../dist/native-operations-acceptance.js';
import {LocalNativeOperationEvidence} from '../tools/native-operation-evidence.mjs';
import {IsolatedStockTransferTransport} from '../dist/isolated-stock-transfer.js';
import {nativeLayoutMigration,nativeLocationTree,resolveNativeLayoutItem} from '../dist/native-layout-migration.js';
import {retiredLocationName} from '../dist/native-retired-location.js';
import {splitCompartment,mergeCompartments} from '../dist/storage-layout.js';
import {newCabinet,replaceDrawer} from '../dist/cabinet-layout.js';
import {previewLegacyMigration,planLegacyMigration} from '../dist/legacy-location-migration.js';
const bytes=readFileSync(new URL('../catalog/electronic-parts.json',import.meta.url)),catalog=JSON.parse(bytes),hash=createHash('sha256').update(bytes).digest('hex');
const base='http://127.0.0.1:8123/';
const approval=async p=>({approvedPreparationSha256:await nativeOperationsPreparationHash(p),disposableInstanceConfirmed:true,writeAuthorized:true,visibilityConfirmed:true,exclusiveAccessConfirmed:true,operationReviewed:true,physicalAndReferenceReviewConfirmed:true});
const stock={pk:9,part:42,location:2,quantity:'10.2500',batch:'B1',serial:null,status:10,supplier_part:5,purchase_order:6,sales_order:null,owner:null,customer:null,parent:null,belongs_to:null,consumed_by:null,packaging:'bag',expiry_date:null,allocated:'0',in_stock:true,is_building:false,child_items:0,installed_items:0};
const dest={...stock,pk:10,location:3,quantity:'1.00',batch:'B2'};
const ops={
 category:{id:'category',kind:'create-category',payload:{expectedAbsent:true,name:'MCU',description:'Fixture',parentId:'1',structural:false}},
 template:{id:'template',kind:'create-parameter-template',payload:{expectedAbsent:true,name:'CPU Core',units:'',description:'Fixture',modelType:'part.part',fieldType:'string'}},
 associate:{id:'associate',kind:'associate-category-template',payload:{categoryId:'2',templateId:'3',categoryKey:'resistor.smd',fieldKey:'resistance',reviews:[{templateId:'3',name:'Resistance',unit:'Ω',type:'number',confirmed:true}]}},
 location:{id:'location',kind:'create-location',payload:{expectedAbsent:true,physicalConfirmed:true,parentId:'1',parentName:'Cabinet',name:'C',description:'Fixture drawer',structural:false}},
 whole:{id:'whole',kind:'transfer-stock',payload:{physicalConfirmed:true,sourceId:'2',targetId:'3',stockItemId:'9',partId:'42',quantity:'10.25'}},
 split:{id:'split',kind:'transfer-stock',payload:{physicalConfirmed:true,sourceId:'2',targetId:'3',stockItemId:'9',partId:'42',quantity:'4.125',splitConfirmed:true}}
};
function fixture(legacy=false,origin=base){
 const categories=[{pk:1,name:'Root',description:'',parent:null,structural:true},{pk:2,name:'Resistors',description:'',parent:1,structural:false},{pk:5,name:'Other',description:'',parent:1,structural:false}];
 const templates=[{pk:3,name:'Resistance',description:'',units:'Ω',checkbox:false,choices:'',...(legacy?{}:{model_type:'part.part',enabled:true,selectionlist:null})}];
 const templatePath=legacy?'/api/part/parameter/template/':'/api/parameter/template/';
 const relations=[{pk:4,category:5,[legacy?'parameter_template':'template']:3,default_value:'12'}];
 const locations=[{pk:1,name:'Cabinet',parent:null,structural:true},{pk:2,name:'A',parent:1,structural:false},{pk:3,name:'B',parent:1,structural:false}].map(x=>legacy?{...x,external:false}:x);
 const metadataPath=legacy?'/api/stock/location/1/metadata/':'/api/metadata/stocklocation/1/';
 const stocks=structuredClone([stock,dest]),writes=[];let metadata={other:4},lost=false,actor=1,ignoreLifecycleFilter=false;
 const schema={openapi:'3.0.3',paths:{'/api/part/category/':{get:{},post:{}},[templatePath]:{get:{},post:{}},'/api/part/category/parameters/':{get:{},post:{}},'/api/stock/location/':{get:{},post:{}},'/api/stock/location/{id}/':{get:{},patch:{}},[legacy?'/api/stock/location/{id}/metadata/':'/api/metadata/{model}/{id}/']:{get:{},patch:{}},'/api/stock/':{get:{}},'/api/stock/transfer/':{post:{}},'/api/stock/merge/':{post:{}}}};
 const request=async(u,i={})=>{
  const url=new URL(u),method=i.method??'GET',path=url.pathname;assert.equal(url.origin,new URL(origin).origin);assert.equal(i.redirect,'error');assert.equal(new Headers(i.headers).get('Authorization'),'Token fixture');
  if(path==='/api/')return Response.json({server:'InvenTree',version:legacy?'0.16.7':'1.7.4',apiVersion:legacy?232:570});
  if(path==='/api/user/me/')return Response.json({pk:actor});
  if(path==='/api/schema/')return Response.json(schema);
  if(method==='GET'){
   if(path==='/api/part/category/')return Response.json(categories);
   if(path===templatePath)return Response.json(templates);
   if(path==='/api/part/category/parameters/')return Response.json(relations);
   if(path==='/api/stock/location/')return Response.json(locations);
   if(path===metadataPath)return Response.json({metadata});
   if(path==='/api/stock/'){let rows=stocks.filter(r=>(!url.searchParams.has('location')||String(r.location)===url.searchParams.get('location'))&&(!url.searchParams.has('part')||String(r.part)===url.searchParams.get('part')));if(legacy){const filter=url.searchParams.get('in_stock');if(filter!==null&&!ignoreLifecycleFilter)rows=rows.filter(r=>String(r.in_stock)===filter);rows=rows.map(({in_stock,...r})=>({...r,build:null,quantity:Number(r.quantity),allocated:Number(r.allocated)}))}return Response.json(rows)}
   if(/^\/api\/stock\/location\/\d+\/$/.test(path))return Response.json(locations.find(r=>r.pk===Number(path.split('/').at(-2))));
   if(path==='/api/stock/test/'||path==='/api/attachment/'||path==='/api/note/')return Response.json([]);
   if(/^\/api\/(?:stock\/\d+\/metadata\/|metadata\/stockitem\/\d+\/)$/.test(path))return Response.json({metadata:{}});
   if(/^\/api\/stock\/\d+\/$/.test(path)){const item=stocks.find(r=>r.pk===Number(path.split('/').at(-2)));if(!item)return Response.json({}, {status:404});return Response.json({...item,build:null,purchase_price:null,link:'',barcode_hash:'',tags:[],notes:'',status_custom_key:item.status,delete_on_deplete:true})}
   throw Error('unexpected GET '+path);
  }
  const body=JSON.parse(i.body);writes.push({path,method,body});let result;
  if(path==='/api/part/category/'){result={pk:11,...body};categories.push(result)}
  else if(path===templatePath){result={pk:12,...body};templates.push(result)}
  else if(path==='/api/part/category/parameters/'){result={pk:13,...body};relations.push(result)}
  else if(path==='/api/stock/location/'){result={pk:14+locations.filter(x=>x.pk>=14).length,...body};locations.push(result)}
  else if(/^\/api\/stock\/location\/\d+\/$/.test(path)&&method==='PATCH'){result=locations.find(x=>x.pk===Number(path.split('/').at(-2)));result.name=body.name}
  else if(path===metadataPath&&method==='PATCH'){metadata=body.metadata;result={metadata}}
  else if(path==='/api/stock/merge/'){const keep=stocks.find(r=>r.pk===body.items[0].item),removed=body.items.slice(1).map(x=>x.item);keep.quantity=(Number(keep.quantity)+stocks.filter(r=>removed.includes(r.pk)).reduce((a,r)=>a+Number(r.quantity),0)).toFixed(4);keep.location=body.location;for(const id of removed)stocks.splice(stocks.findIndex(r=>r.pk===id),1);result=body}
  else if(path==='/api/stock/transfer/'){
   if(legacy)assert.equal(Object.hasOwn(body.items[0],'merge'),false);else assert.equal(body.items[0].merge,false);const item=stocks.find(r=>r.pk===body.items[0].pk);
   const q=Number(body.items[0].quantity),remaining=Number(item.quantity)-q;
   if(remaining>0){stocks.push({...item,pk:Math.max(14,...stocks.map(x=>x.pk))+1,parent:item.pk,location:body.location,quantity:q.toFixed(4),child_items:0});item.quantity=remaining.toFixed(4);item.child_items++}
   else item.location=body.location;
   result=body;
  }else throw Error('unexpected write '+path);
  if(lost)throw Error('lost acknowledgement');
  return Response.json(result,{status:method==='POST'?201:200});
 };
 return {runner:origin===base?NativeOperationsAcceptance.open(base,'fixture',catalog,hash,request):undefined,request,categories,templates,relations,locations,stocks,writes,get metadata(){return metadata},setMetadata(m){metadata=structuredClone(m)},schema,lose(){lost=true},changeActor(){actor=2},ignoreFilter(){ignoreLifecycleFilter=true}};
}
function journal(t){const dir=mkdtempSync(join(tmpdir(),'studio-native-ops-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return ()=>new LocalNativeOperationEvidence(dir)}
async function run(f,op,e){
 const p=await f.runner.prepare('fixture',op),a=await approval(p),before=f.writes.length;
 assert.equal(p.executionAllowed,false);assert.equal(f.writes.length,before);
 assert.equal((await f.runner.execute(p,a,e())).status,'verified');
 assert.equal(f.writes.length,before+1);
 assert.equal((await f.runner.observe(p,a,e())).status,'verified');
 await assert.rejects(f.runner.execute(p,a,e()));
 assert.equal(f.writes.length,before+1);
 return {p,a};
}
test('category, scalar template, direct association and storage creation share one guarded native entry',async t=>{
 const f=fixture(),e=journal(t);
 await run(f,ops.category,e);await run(f,ops.template,e);await run(f,ops.associate,e);await run(f,ops.location,e);
 assert.deepEqual(f.writes.map(w=>w.path),['/api/part/category/','/api/parameter/template/','/api/part/category/parameters/','/api/stock/location/']);
 assert.equal(f.relations[0].default_value,'12');assert.deepEqual(f.writes[2].body,{category:2,template:3,default_value:''});
 assert.equal(f.locations.at(-1).external,false);
});
test('legacy rename and metadata preserve stock, references, unrelated namespaces; revisioned update also verified',async t=>{
 const f=fixture(),e=journal(t),layout=newCabinet('cab','cab',{layers:1,rows:1,cols:1},'NEW');
 const input={rootId:'1',layout,bindings:[{compartmentId:layout.cells[0].drawer.compartments[0].id,locationId:'2'}],locations:f.locations.map(x=>({id:String(x.pk),name:x.name,parentId:x.parent===null?null:String(x.parent),structural:x.structural})),metadata:f.metadata};
 const preview=previewLegacyMigration(input),plan=planLegacyMigration({id:'migrate',instanceId:'fixture',catalogHash:hash,snapshotHash:'snapshot',approvalId:'approval',physicalConfirmed:true},input,preview),before=structuredClone(f.stocks);
 await run(f,plan.operations[0],e);await run(f,plan.operations[1],e);
 assert.deepEqual(f.stocks,before);assert.equal(f.metadata.other,4);assert.deepEqual(f.metadata,preview.nextMetadata);
 const next=structuredClone(f.metadata);next.smart_inventory.cabinet.revision++;next.smart_inventory.cabinet.layout.revision++;next.smart_inventory.cabinet.layout.name='Updated cabinet';
 const managed={id:'managed',kind:'update-location-metadata',payload:{...plan.operations[1].payload,expectedMetadata:structuredClone(f.metadata),metadata:next}};
 const {p,a}=await run(f,managed,e);f.stocks[0].supplier_part=99;assert.equal((await f.runner.observe(p,a,e())).status,'blocked');
});
test('whole and partial transfer hydrate native baselines, preserve exact decimal quantities and lineage',async t=>{
 for(const op of [ops.whole,ops.split]){
  const f=fixture(),e=journal(t),{p,a}=await run(f,op,e);
  assert.equal(p.operation.payload.expectedSource.length,1);assert.equal(p.operation.payload.expectedTarget.length,1);
  assert.deepEqual(f.writes[0].body,{items:[{pk:9,quantity:op.payload.quantity,merge:false}],location:3});
  if(op===ops.split){assert.equal(f.stocks[0].quantity,'6.1250');assert.equal(f.stocks[2].parent,9);assert.equal(f.stocks[2].batch,'B1')}
  else assert.equal(f.stocks[0].location,3);
  f.stocks[0].supplier_part=99;assert.equal((await f.runner.observe(p,a,e())).status,'blocked');
 }
});
test('unsafe origins, unsupported operation, changed reads/schema/actor, known conflicts and unapproved transfer stop before write',async t=>{
 const f=fixture(),e=journal(t),p=await f.runner.prepare('fixture',ops.category),a=await approval(p);
 assert.throws(()=>NativeOperationsAcceptance.open('https://production.example.com:8123','fixture',catalog,hash));
 await assert.rejects(f.runner.prepare('fixture',{id:'x',kind:'delete-location',payload:{}}));
 await assert.rejects(f.runner.execute(p,{...a,writeAuthorized:false},e()));
 await assert.rejects(f.runner.execute({...p,wire:{...p.wire,body:{name:'different'}}},a,e()));
 f.categories[0].description='changed';await assert.rejects(f.runner.execute(p,a,e()));f.categories[0].description='';
 f.changeActor();await assert.rejects(f.runner.execute(p,a,e()));
 f.categories.push({pk:99,name:'mcu',description:'',parent:1,structural:false});await assert.rejects(f.runner.prepare('fixture',ops.category));
 await assert.rejects(f.runner.prepare('fixture',{...ops.split,payload:{...ops.split.payload,splitConfirmed:false}}));
 await assert.rejects(f.runner.prepare('fixture',{...ops.whole,payload:{...ops.whole.payload,quantity:'11'}}));
 assert.equal(f.writes.length,0);
 await assert.rejects(IsolatedStockTransferTransport.open({base,token:'fixture',fixtureOnly:true},async()=>{throw Error('must not fetch')}));
 await assert.rejects(IsolatedStockTransferTransport.openLocalAcceptance({base,token:'fixture',instanceId:'fixture',request:async()=>{throw Error('must not fetch')}},{}));
});
test('lost response on every remaining write is unknown after reopening; no replay',async t=>{
 for(const op of [ops.category,ops.template,ops.associate,ops.location,ops.whole,ops.split]){
  const f=fixture(),e=journal(t),p=await f.runner.prepare('fixture',op),a=await approval(p);f.lose();
  assert.equal((await f.runner.execute(p,a,e())).status,'unknown');
  assert.equal((await f.runner.observe(p,a,e())).status,'unknown');
  await assert.rejects(f.runner.execute(p,a,e()));assert.equal(f.writes.length,1);
 }
 const f=fixture(),e=journal(t),rename={id:'rename-loss',kind:'rename-location',payload:{locationId:'2',expectedParentId:'1',expectedName:'A',name:'A2'}};
 const p=await f.runner.prepare('fixture',rename),a=await approval(p);f.lose();
 assert.equal((await f.runner.execute(p,a,e())).status,'unknown');assert.equal((await f.runner.observe(p,a,e())).status,'unknown');
 assert.equal(f.writes.length,1);
});
test('stable operation ID reservation cannot be replaced by a fresh hash',async t=>{
 const e=journal(t),key='a'.repeat(64),a='b'.repeat(64),b='c'.repeat(64);
 assert.equal(await e().claim(key,a),true);assert.equal(await e().claim(key,b),false);
 await assert.rejects(e().record(key,b,{}));await assert.rejects(e().read(key,b));
 await e().record(key,a,{id:'42'});assert.deepEqual(await e().read(key,a),{ack:{id:'42'}});
});

for(const legacy of [false,true])test('native cabinet split and merge, repeated lineage, retirement and metadata / API '+(legacy?232:570),async t=>{
 const f=fixture(legacy),e=journal(t),layout=newCabinet('cab','cab',{layers:1,rows:1,cols:1},'CAB'),cell=layout.cells[0],whole=cell.drawer.compartments[0].id;
 f.stocks.splice(1,1);const initial={...layout,cells:[{...cell,locationId:'2'}]};
 f.setMetadata({other:4,smart_inventory:{cabinet:{schemaVersion:1,revision:0,layout:initial,leafBindings:[{compartmentId:whole,locationId:'2'}]}}});
 const draft=replaceDrawer(initial,cell.id,splitCompartment(cell.drawer,whole,'vertical',[4,4,4],['a','b','c']));
 const oldMeta=structuredClone(f.metadata),input={rootId:'1',expectedMetadata:oldMeta,layout:draft,tree:nativeLocationTree(f.locations),bindings:{a:'3',b:'@new',c:'@new'},stocks:{'2':structuredClone(f.stocks),'3':[]},moves:[{stockItemId:'9',targetCompartmentId:'a',quantity:'4.125'},{stockItemId:'9',targetCompartmentId:'b',quantity:'2.125'},{stockItemId:'9',targetCompartmentId:'c',quantity:'4'}]};
 let index=0;assert.throws(()=>nativeLayoutMigration({...input,moves:input.moves.slice(0,2)},()=>String(++index)));assert.throws(()=>nativeLayoutMigration({...input,stocks:{'2':input.stocks['2']}},()=>String(++index)));assert.throws(()=>nativeLayoutMigration({...input,moves:[...input.moves,{stockItemId:'9',targetCompartmentId:'c',quantity:'1'}]},()=>String(++index)));
 const q=nativeLayoutMigration(input,()=>String(++index)),records=new Map(),store={get:async(scope,id)=>records.get(id)};
 assert.deepEqual(q.map(x=>x.kind==='operation'?x.payload.kind:x.kind),['create-location','create-location','cabinet-transfer','cabinet-transfer','cabinet-transfer','rename-location','cabinet-finalize']);
 await assert.rejects(resolveNativeLayoutItem(q[3],'fixture',store));
 const retire={id:'unsafe-retire',kind:'rename-location',payload:{locationId:'2',expectedParentId:'1',expectedName:'A',name:retiredLocationName('2'),retireConfirmed:true}};await assert.rejects(f.runner.prepare('fixture',retire));assert.equal(f.writes.length,0);
 for(const item of q){
  const work=item.kind==='operation'?item:await resolveNativeLayoutItem(item,'fixture',store,nativeLocationTree(f.locations));
  if(item.kind==='cabinet-finalize'){const x=f.stocks[0],old=x.supplier_part;x.supplier_part=99;await assert.rejects(f.runner.prepare('fixture',work.payload));x.supplier_part=old}
  if(item.kind==='cabinet-transfer'&&item.prior.length){
   const child=f.stocks.find(x=>x.parent===9),old=child.batch;child.batch='changed';await assert.rejects(f.runner.prepare('fixture',work.payload));child.batch=old;
  }
  const {p}=await run(f,work.payload,e),binding=await nativeOperationsPreparationHash(p),key=createHash('sha256').update(JSON.stringify({base:p.base,instanceId:p.instanceId,operationId:p.operation.id})).digest('hex');
  // Local operation key is canonical, not insertion-order dependent.
  const ack=(await e().read(key,binding))?.ack;assert.notEqual(ack,undefined);
  records.set(item.id,{state:'verified',ackBinding:binding,ack,preparation:{scope:'fixture',input:work}});
 }
 assert.deepEqual(f.stocks.map(x=>[x.pk,x.location,x.quantity,x.parent,x.child_items]),[[9,15,'4.0000',null,2],[15,3,'4.1250',9,0],[16,14,'2.1250',9,0]]);
 assert.equal(f.locations.find(x=>x.pk===2).name,retiredLocationName('2'));assert.equal(f.metadata.other,4);assert.deepEqual(f.metadata.smart_inventory.cabinet.leafBindings.map(b=>b.locationId),['3','14','15']);
 assert.equal(f.stocks.reduce((n,x)=>n+Number(x.quantity),0),10.25);assert.equal(f.writes.length,7);
 const blocked={...ops.location,id:'reserved',payload:{...ops.location.payload,name:retiredLocationName('999')}};await assert.rejects(f.runner.prepare('fixture',blocked));
 const current=f.metadata.smart_inventory.cabinet.layout,drawer=current.cells[0].drawer,merged=replaceDrawer(current,current.cells[0].id,mergeCompartments(drawer,['a','b','c'],'merged'));
 const mergeInput={rootId:'1',expectedMetadata:structuredClone(f.metadata),layout:merged,tree:nativeLocationTree(f.locations),bindings:{merged:'3'},stocks:Object.fromEntries([3,14,15].map(id=>[String(id),structuredClone(f.stocks.filter(x=>x.location===id))])),moves:[{stockItemId:'16',targetCompartmentId:'merged',quantity:'2.125'},{stockItemId:'9',targetCompartmentId:'merged',quantity:'4'}]};
 assert.throws(()=>nativeLayoutMigration({...mergeInput,stocks:{...mergeInput.stocks,'3':[]}},()=>String(++index)));
 const mergeQueue=nativeLayoutMigration(mergeInput,()=>String(++index));
 for(const item of mergeQueue){const work=item.kind==='operation'?item:await resolveNativeLayoutItem(item,'fixture',store,nativeLocationTree(f.locations));const {p}=await run(f,work.payload,e),binding=await nativeOperationsPreparationHash(p),key=createHash('sha256').update(JSON.stringify({base:p.base,instanceId:p.instanceId,operationId:p.operation.id})).digest('hex'),ack=(await e().read(key,binding))?.ack;records.set(item.id,{state:'verified',ackBinding:binding,ack,preparation:{scope:'fixture',input:work}})}
 assert.deepEqual(f.stocks.map(x=>[x.pk,x.location,x.quantity,x.parent,x.child_items]),[[9,3,'4.0000',null,2],[15,3,'4.1250',9,0],[16,3,'2.1250',9,0]]);
 assert.equal(f.metadata.smart_inventory.cabinet.leafBindings.length,1);assert.equal(f.metadata.smart_inventory.cabinet.leafBindings[0].locationId,'3');assert.equal(f.stocks.reduce((n,x)=>n+Number(x.quantity),0),10.25);assert.equal(f.locations.find(x=>x.pk===14).name,retiredLocationName('14'));assert.equal(f.locations.find(x=>x.pk===15).name,retiredLocationName('15'));
});

test('232 definition operations preserve exact approved wires and old category defaults',async t=>{
 const f=fixture(true),e=journal(t);
 const {p}=await run(f,ops.category,e);assert.equal(p.apiVersion,232);
 await run(f,ops.template,e);await run(f,ops.associate,e);
 assert.deepEqual(f.writes.map(w=>w.path),['/api/part/category/','/api/part/parameter/template/','/api/part/category/parameters/']);
 assert.deepEqual(f.writes[1].body,{name:'CPU Core',units:'',description:'Fixture',checkbox:false,choices:''});
 assert.deepEqual(f.writes[2].body,{category:2,parameter_template:3,default_value:''});
 assert.equal(f.relations[0].default_value,'12');
});

test('232 location creation, whole transfer and partial split use exact legacy wire and lifecycle proof',async t=>{
 for(const op of [ops.whole,ops.split]){
  const f=fixture(true),e=journal(t);await run(f,ops.location,e);assert.equal(Object.hasOwn(f.writes[0].body,'exclude_from_stock'),false);
  const {p}=await run(f,op,e);assert.equal(p.apiVersion,232);
  assert.deepEqual(f.writes[1].body,{items:[{pk:9,quantity:op.payload.quantity}],location:3});
  assert.equal(f.stocks.reduce((n,x)=>n+Number(x.quantity),0),11.25);
  if(op===ops.split){assert.equal(f.stocks[0].quantity,'6.1250');assert.equal(f.stocks[2].parent,9)}else assert.equal(f.stocks[0].location,3);
 }
});
test('232 ignored lifecycle filters, external location and precision violations fail before mutation',async t=>{
 const f=fixture(true);f.ignoreFilter();await assert.rejects(f.runner.prepare('fixture',ops.whole),/lifecycle filter/);assert.equal(f.writes.length,0);
 const g=fixture(true);g.locations[0].external=true;await assert.rejects(g.runner.prepare('fixture',ops.location),/external/);await assert.rejects(g.runner.prepare('fixture',ops.whole),/external/);assert.equal(g.writes.length,0);
 const h=fixture(true);await assert.rejects(h.runner.prepare('fixture',{...ops.split,payload:{...ops.split.payload,quantity:'0.000001'}}),/precision/);assert.equal(h.writes.length,0);
});
test('232 cabinet rename and metadata preserve stock and unrelated namespace',async t=>{
 const f=fixture(true),e=journal(t),layout=newCabinet('cab','cab',{layers:1,rows:1,cols:1},'NEW');
 const input={rootId:'1',layout,bindings:[{compartmentId:layout.cells[0].drawer.compartments[0].id,locationId:'2'}],locations:f.locations.map(x=>({id:String(x.pk),name:x.name,parentId:x.parent===null?null:String(x.parent),structural:x.structural})),metadata:f.metadata};
 const preview=previewLegacyMigration(input),plan=planLegacyMigration({id:'migrate',instanceId:'fixture',catalogHash:hash,snapshotHash:'snapshot',approvalId:'approval',physicalConfirmed:true},input,preview),before=structuredClone(f.stocks);
 await run(f,plan.operations[0],e);await run(f,plan.operations[1],e);
 assert.deepEqual(f.stocks,before);assert.equal(f.metadata.other,4);assert.deepEqual(f.metadata,preview.nextMetadata);
 assert.equal(f.writes[1].path,'/api/stock/location/1/metadata/');
});

for(const legacy of [false,true])test('standalone merge: exact survivor, quantity, removed IDs and no replay (API '+(legacy?232:570)+')',async t=>{
 const f=fixture(legacy),e=journal(t);for(const r of f.stocks){r.purchase_order=null;r.batch='B1'}
 const op={id:'merge',kind:'merge-stock',payload:{physicalConfirmed:true,historyLossConfirmed:true,partId:'42',targetId:'3',items:[{stockItemId:'10',locationId:'3',quantity:'1'},{stockItemId:'9',locationId:'2',quantity:'10.25'}]}};
 const {p}=await run(f,op,e);assert.deepEqual(p.wire.body,{items:[{item:10},{item:9}],location:3,allow_mismatched_suppliers:false,allow_mismatched_status:false});assert.equal(f.stocks.length,1);assert.equal(f.stocks[0].pk,10);assert.equal(f.stocks[0].quantity,'11.2500');
});
test('standalone merge refuses mismatch and lost acknowledgement',async t=>{const f=fixture(),e=journal(t);for(const r of f.stocks)r.purchase_order=null;const op={id:'merge',kind:'merge-stock',payload:{physicalConfirmed:true,historyLossConfirmed:true,partId:'42',targetId:'3',items:[{stockItemId:'10',locationId:'3',quantity:'1'},{stockItemId:'9',locationId:'2',quantity:'10.25'}]}};await assert.rejects(f.runner.prepare('fixture',op));assert.equal(f.writes.length,0);f.stocks[1].batch='B1';const p=await f.runner.prepare('fixture',op),a=await approval(p);f.lose();assert.equal((await f.runner.execute(p,a,e())).status,'unknown');assert.equal((await f.runner.observe(p,a,e())).status,'unknown');assert.equal(f.writes.length,1);});

// STOCK-09: synthetic dispatch only; never contacts an actual HTTPS inventory.
for(const legacy of [false,true])test('STOCK-09 production merge requires separate exact evidence / API '+(legacy?232:570),async t=>{
 const origin='https://inventory.example.test/',f=fixture(legacy,origin),e=journal(t);
 for(const r of f.stocks){r.purchase_order=null;r.batch='B1'}
 const frozen={...catalog,status:'approved_for_production',catalogVersion:'1.0.0'},catalogSha256=await nativeCatalogHash(frozen);
 const schemaSha256=createHash('sha256').update(JSON.stringify(f.schema)).digest('hex'),apiVersion=legacy?232:570;
 const profile={version:1,targetBase:origin,softwareVersion:legacy?'0.16.7':'1.7.4',apiVersion,actorId:'1',schemaSha256,catalogVersion:'1.0.0',catalogSha256,approvalId:'synthetic-merge',productionWriteAuthorized:true,exclusiveWindowConfirmed:true,evidence:Object.fromEntries(['environment','backupRestore','catalogFreeze','isolatedAcceptance','permissionsVisibility','referencesAndAudit'].map(k=>[k,'a'.repeat(64)])),operationPermissions:Object.fromEntries((legacy?contractWrites232:contractWrites).map(w=>[w.key,true]))};
 const op={id:'production-merge',kind:'merge-stock',payload:{physicalConfirmed:true,historyLossConfirmed:true,partId:'42',targetId:'3',items:[{stockItemId:'10',locationId:'3',quantity:'1'},{stockItemId:'9',locationId:'2',quantity:'10.25'}]}};
 const open=async x=>{const authority=await authorizeProductionNativeTarget(origin,frozen,x,true);return {authority,runner:NativeOperationsAcceptance.open(origin,'fixture',frozen,catalogSha256,f.request,authority)}};
 const ordinary=await open(profile);
 await assert.rejects(ordinary.runner.prepare('fixture',op),/production stock merge authorization/);
 const authorizedProfile={...profile,operationPermissions:{...profile.operationPermissions,'stock-merge':true},stockMergeAuthorization:{version:1,targetBase:origin,apiVersion,actorId:'1',schemaSha256,catalogSha256,approvalId:profile.approvalId,historyLossReviewed:true,contractSha256:'b'.repeat(64),permissionsSha256:'c'.repeat(64),referencesAndAuditSha256:'d'.repeat(64),isolatedAcceptanceSha256:'e'.repeat(64)}};
 for(const patch of [{apiVersion:legacy?570:232},{actorId:'2'},{schemaSha256:'0'.repeat(64)},{historyLossReviewed:false},{contractSha256:''},{approvalId:'different'},{targetBase:'https://other.example.test/'}])await assert.rejects(open({...authorizedProfile,stockMergeAuthorization:{...authorizedProfile.stockMergeAuthorization,...patch}}),/production stock merge authorization/);
 await assert.rejects(open({...authorizedProfile,operationPermissions:profile.operationPermissions}),/production stock merge authorization/);
 assert.equal(f.writes.length,0);
 const {authority,runner}=await open(authorizedProfile);
 const prepared=await runner.prepare('fixture',op);assert.equal(f.writes.length,0);
 const a={...await approval(prepared),disposableInstanceConfirmed:false,productionOperationConfirmed:true,productionEvidenceSha256:authority.evidenceSha256};
 await assert.rejects(runner.execute(prepared,{...a,productionEvidenceSha256:ordinary.authority.evidenceSha256},e()));assert.equal(f.writes.length,0);
 assert.equal((await runner.execute(prepared,a,e())).status,'verified');
 assert.deepEqual(f.writes,[{path:'/api/stock/merge/',method:'POST',body:{items:[{item:10},{item:9}],location:3,allow_mismatched_suppliers:false,allow_mismatched_status:false}}]);
 assert.equal(f.stocks.length,1);assert.equal(f.stocks[0].pk,10);assert.equal(f.stocks[0].quantity,'11.2500');
 await assert.rejects(runner.execute(prepared,a,e()));assert.equal(f.writes.length,1);
});

for(const legacy of [false,true])test('STOCK-05 mixed-Part leaf moves preserve every other row, each identity and quantity / API '+(legacy?232:570),async t=>{
 const f=fixture(legacy),e=journal(t);f.stocks.push({...stock,pk:20,part:43,location:2,quantity:'7',batch:'B3'});
 const other=structuredClone(f.stocks[1]),first={...ops.whole,id:'mixed-first'},second={id:'mixed-second',kind:'transfer-stock',payload:{physicalConfirmed:true,sourceId:'2',targetId:'3',stockItemId:'20',partId:'43',quantity:'7',splitConfirmed:false}};
 await assert.rejects(f.runner.prepare('fixture',{...second,payload:{...second.payload,partId:'42'}}));assert.equal(f.writes.length,0);
 await run(f,first,e);assert.equal(f.stocks.find(r=>r.pk===20).location,2);
 await run(f,second,e);assert.deepEqual(f.stocks.find(r=>r.pk===10),other);
 assert.deepEqual(f.stocks.filter(r=>r.pk!==10).map(r=>[r.pk,r.part,r.location,r.quantity]),[[9,42,3,'10.2500'],[20,43,3,'7']]);
 assert.equal(f.writes.length,2);
});
for(const legacy of [false,true])test('STOCK-07/08 merge rejects Part-wide quantity drift and preserves unrelated locations / API '+(legacy?232:570),async t=>{
 const f=fixture(legacy),e=journal(t);for(const r of f.stocks){r.purchase_order=null;r.batch='B1'}
 f.locations.push({pk:4,name:'Other leaf',parent:1,structural:false,...(legacy?{external:false}:{})});
 f.stocks.push({...stock,pk:30,location:4,quantity:'5'});
 const op={id:'merge-conservation',kind:'merge-stock',payload:{physicalConfirmed:true,historyLossConfirmed:true,partId:'42',targetId:'3',items:[{stockItemId:'10',locationId:'3',quantity:'1'},{stockItemId:'9',locationId:'2',quantity:'10.25'}]}};
 const p=await f.runner.prepare('fixture',op),a=await approval(p);f.stocks[2].quantity='6';
 await assert.rejects(f.runner.execute(p,a,e()),/baseline changed/);assert.equal(f.writes.length,0);
 f.stocks[2].quantity='5';assert.equal((await f.runner.execute(p,a,e())).status,'verified');assert.equal(f.writes.length,1);
 assert.equal(f.stocks.find(r=>r.pk===30).quantity,'5');f.stocks.find(r=>r.pk===30).quantity='4';
 assert.equal((await f.runner.observe(p,a,e())).status,'blocked');assert.equal(f.writes.length,1);
});
