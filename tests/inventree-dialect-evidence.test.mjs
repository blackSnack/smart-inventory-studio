import test from 'node:test';
import assert from 'node:assert/strict';
import {collectInvenTreeEvidence,inspectInvenTreeContract} from '../dist/inventree-contract-evidence.js';

const config={base:'https://fixture.invalid/prefix/',token:'synthetic-157',samples:{part:'42',template:'5',parameter:'7',category:'11',location:'9'}};
function fixture(api,{reportedApi=api,software=api===232?'0.16.7':'1.7.4',schemaApi=api,wrongOwner=false,badDecimal=false}={}){
 const old=api===232,parameters=old?'/api/part/parameter/':'/api/parameter/',meta=old?'/api/stock/location/{id}/metadata/':'/api/metadata/{model}/{id}/';
 const template={pk:5,name:'Resistance',units:'Ohm',checkbox:false,choices:'',...(old?{}:{model_type:'part.part',enabled:true,selectionlist:null})};
 const value={pk:7,template:5,data:'10',...(old?{part:wrongOwner?43:42}:{model_type:'part.part',model_id:wrongOwner?43:42,note:''})};
 const category={pk:11,name:'Fixture',parent:null,structural:false};
 const location={pk:9,name:'Leaf',parent:null,description:'',structural:false,external:false};
 const stock={pk:99,part:42,location:9,quantity:badDecimal?0.000001:old?10.125:'10.125',batch:null,serial:null,status:10,supplier_part:null,purchase_order:null,sales_order:null,owner:null,customer:null,parent:null,belongs_to:null,consumed_by:null,packaging:'',expiry_date:null,allocated:old?0.125:'0.125',is_building:false,child_items:0,installed_items:0,...(old?{build:null}:{in_stock:true})};
 const part={pk:42,name:'Fixture resistor',IPN:'R42',description:'fixture',category:11,active:true,virtual:false,trackable:false,is_template:false,assembly:false,component:true,units:''};
 const binding={pk:10,category:11,default_value:'',...(old?{parameter_template:5,parameter_template_detail:template}:{template:5,template_detail:template})};
 const schema={openapi:'3.0.3',info:{version:String(schemaApi)},paths:{
 '/api/part/':{get:{},post:{}},'/api/part/{id}/':{get:{}},'/api/part/category/':{get:{},post:{}},'/api/part/category/{id}/':{get:{}},'/api/part/category/parameters/':{get:{},post:{}},
 [parameters]:{get:{},post:{}},[parameters+'{id}/']:{patch:{}},[parameters+'template/']:{get:{},post:{}},[parameters+'template/{id}/']:{get:{}},
 '/api/company/part/manufacturer/':{get:{}},'/api/company/part/':{get:{}},'/api/attachment/':{get:{},post:{}},'/api/stock/':{get:{},post:{}},'/api/stock/transfer/':{post:{}},'/api/stock/location/':{get:{},post:{}},'/api/stock/location/{id}/':{get:{},patch:{}},[meta]:{get:{},patch:{}}
 }};
 const metaPath=old?'/api/stock/location/9/metadata/':'/api/metadata/stocklocation/9/';
 const calls=[];
 const routes=new Map([
 ['/api/part/',[part]],['/api/part/42/',part],['/api/part/category/',[category]],['/api/part/category/11/',category],
 [parameters+'template/',[template]],[parameters+'template/5/',template],['/api/part/category/parameters/',[binding]],[parameters,[value]],
 ['/api/company/part/manufacturer/',[{pk:20,part:42,manufacturer:3,manufacturer_detail:{pk:3,name:'Fixture'},MPN:'R42'}]],['/api/company/part/',[{pk:21,part:42,supplier:4,supplier_detail:{pk:4,name:'Fixture'},SKU:'R42'}]],
 ['/api/attachment/',[{pk:22,model_type:'part',model_id:42,link:'https://example.invalid/fixture',comment:'synthetic',attachment:null}]],
 ['/api/stock/',[stock]],['/api/stock/location/',[location]],['/api/stock/location/9/',location],[metaPath,{metadata:{synthetic:true}}]
 ]);
 const optionPaths=new Set(['/api/part/','/api/part/category/',parameters+'template/','/api/part/category/parameters/',parameters,parameters+'7/','/api/attachment/','/api/stock/','/api/stock/location/','/api/stock/location/9/',metaPath,'/api/stock/transfer/']);
 const request=async(input,init)=>{
  const u=new URL(input),path=u.pathname.slice('/prefix'.length),query=Object.fromEntries(u.searchParams);
  calls.push({method:init.method,path,query});
  assert.equal(u.origin,'https://fixture.invalid');assert.ok(u.pathname.startsWith('/prefix/api/'));
  assert.equal(init.redirect,'error');assert.equal(init.headers.Authorization,'Token synthetic-157');assert.equal(init.body,undefined);
  if(init.method==='OPTIONS'){
   assert.ok(optionPaths.has(path),path);assert.deepEqual(query,{});
   return Response.json({actions:{POST:{},PUT:{}}},{headers:{Allow:'GET, POST, PATCH, PUT, OPTIONS'}});
  }
  assert.equal(init.method,'GET');
  if(path==='/api/')return Response.json({server:'InvenTree',version:software,apiVersion:reportedApi});
  if(path==='/api/user/me/')return Response.json({pk:1});
  if(path==='/api/schema/')return Response.json(schema);
  assert.ok(routes.has(path),path);
  const expected=path===parameters?(old?{limit:'1',part:'42'}:{limit:'1',model_type:'part.part',model_id:'42'}):
    path===parameters+'template/'?(old?{limit:'1'}:{limit:'1',for_model:'part.part'}):
    path==='/api/stock/'?{limit:'1',part:'42',include_variants:'false',cascade:'false'}:
    path==='/api/company/part/manufacturer/'?{limit:'1',manufacturer_detail:'true',part:'42'}:
    path==='/api/company/part/'?{limit:'1',supplier_detail:'true',part:'42'}:
    path==='/api/attachment/'?{limit:'1',model_type:'part',model_id:'42'}:
    Array.isArray(routes.get(path))?{limit:'1'}:{};
  assert.deepEqual(query,expected,path);
  return Response.json(routes.get(path));
 };
 return {calls,request,schema,parameters,metaPath};
}

for(const api of [232,570])test('API '+api+' evidence collector uses exact read and OPTIONS routes, field and sample ID dialect',async()=>{
 const f=fixture(api),r=await collectInvenTreeEvidence({...config,expectedApiVersion:api},f.request);
 assert.equal(r.apiVersion,api);assert.equal(r.version,'target-match');assert.equal(r.schema.version,'match');
 assert.ok(Object.values(r.reads).every(x=>x.status==='sample-shape-compatible'),JSON.stringify(r.reads));
 assert.ok(f.calls.some(c=>c.method==='GET'&&c.path===f.parameters+'template/5/'));
 assert.ok(f.calls.some(c=>c.method==='OPTIONS'&&c.path===f.parameters+'7/'));
 assert.ok(f.calls.some(c=>c.method==='GET'&&c.path===f.metaPath));assert.ok(f.calls.some(c=>c.method==='OPTIONS'&&c.path===f.metaPath));
 assert.ok(f.calls.every(c=>['GET','OPTIONS'].includes(c.method)));
 assert.equal(r.writeEnabled,false);assert.equal(r.actualWriteVerified,false);
 assert.equal(Object.values(r.options).some(x=>x.writeVerified===true),false);
 assert.ok(!JSON.stringify(r).includes('synthetic-157'));
 assert.equal(inspectInvenTreeContract(f.schema,api).writes.find(w=>w.key==='stock-transfer').declared,true);
});
test('unknown pair, explicit wrong API and conflicting schema version stop business probing',async()=>{
 for(const [fixtureApi,opts,expected] of [[232,{software:'0.16.8'},232],[570,{reportedApi:232},570],[232,{},570],[232,{schemaApi:570},232]]){
  const f=fixture(fixtureApi,opts),r=await collectInvenTreeEvidence({...config,expectedApiVersion:expected},f.request);
  assert.deepEqual(Object.keys(r.reads),[]);assert.deepEqual(Object.keys(r.options),[]);
  assert.equal(r.schema.contract,null);assert.equal(r.writeEnabled,false);
  assert.ok(f.calls.every(c=>['/api/','/api/user/me/','/api/schema/'].includes(c.path)));
 }
});
test('API 232 rejects out-of-scope parameter and unsupported stock precision instead of silently accepting',async()=>{
 const f=fixture(232,{wrongOwner:true,badDecimal:true}),r=await collectInvenTreeEvidence(config,f.request);
 assert.equal(r.reads.parameters.status,'scope-mismatch');assert.equal(r.reads['stock-list'].status,'wire-shape-mismatch');assert.deepEqual(r.reads['stock-list'].invalidFields,['quantity']);
 assert.equal(r.writeEnabled,false);
});
