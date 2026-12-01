import {test} from 'node:test';
import assert from 'node:assert/strict';
import {NativeCategoryMoveTransport} from '../dist/native-category-move.js';

const config={base:'https://inventory.test',token:'fixture',fixtureOnly:true};
const operation=(id='move-11-under-13',overrides={})=>({id,kind:'move-category',payload:{
 expectedAbsent:true,sourceReviewed:true,identityConfirmed:true,categoryId:'11',expectedName:'Resistors',
 expectedParentId:'1',newParentId:'13',newParentName:'Synthetic Group',...overrides
}});
const schema={openapi:'3.0.3',paths:{
 '/api/part/category/':{get:{}},
 '/api/part/category/{id}/':{get:{},patch:{}},
 '/api/part/':{get:{}}
}};
function fixture({categories:seed,dropAck=false}={}){
 const categories=structuredClone(seed??[
  {pk:1,name:'Root',parent:null,structural:true,description:''},
  {pk:11,name:'Resistors',parent:1,structural:false,description:'resistor category'},
  {pk:13,name:'Synthetic Group',parent:1,structural:true,description:'group'}
 ]);
 const parts=[{pk:42,IPN:'FIX-42',category:11,name:'Fixture resistor'}],writes=[];
 let lose=dropAck;
 const request=async(input,init={})=>{
  const url=new URL(input),method=init.method??'GET';
  assert.equal(url.origin,'https://inventory.test');
  assert.equal(init.redirect,'error');
  assert.equal(init.headers.Authorization,'Token fixture');
  if(url.pathname==='/api/schema/')return Response.json(schema);
  if(method==='GET'){
   assert.equal(init.body,undefined);
   if(url.pathname==='/api/part/category/')return Response.json(categories);
   if(url.pathname==='/api/part/')return Response.json(parts);
   throw Error('unexpected GET '+url.pathname);
  }
  assert.equal(method,'PATCH');
  const match=url.pathname.match(/^\\/api\\/part\\/category\\/([1-9]\\d*)\\/$/);
  assert.ok(match,'unexpected PATCH '+url.pathname);
  const body=JSON.parse(init.body);writes.push({path:url.pathname,body});
  const row=categories.find(x=>x.pk===Number(match[1]));assert.ok(row);
  assert.deepEqual(Object.keys(body),['parent']);
  row.parent=body.parent;
  if(lose){lose=false;throw Error('synthetic lost acknowledgement')}
  return Response.json(row,{status:200});
 };
 return {request,categories,parts,writes};
}
test('moves a reviewed category under an explicit structural parent and reads back the same identity',async()=>{
 const f=fixture(),t=await NativeCategoryMoveTransport.open(config,f.request),op=operation();
 await t.send(op);
 assert.deepEqual(f.writes,[{path:'/api/part/category/11/',body:{parent:13}}]);
 assert.equal((await t.observe(op)).status,'verified');
 assert.equal(f.categories.find(x=>x.pk===11).parent,13);
 assert.equal(f.parts[0].category,11);
});
test('rejects cycles, stale parents, duplicate siblings and non-structural destinations before PATCH',async()=>{
 const cases=[
  {id:'cycle',categories:[
   {pk:1,name:'Root',parent:null,structural:true},{pk:11,name:'Resistors',parent:1,structural:false},
   {pk:13,name:'Synthetic Group',parent:11,structural:true}
  ],error:/hierarchy cycle/},
  {id:'stale-parent',overrides:{expectedParentId:'12'},error:/parent changed/},
  {id:'duplicate-sibling',categories:[
   {pk:1,name:'Root',parent:null,structural:true},{pk:11,name:'Resistors',parent:1,structural:false},
   {pk:13,name:'Synthetic Group',parent:1,structural:true},{pk:14,name:'Resistors',parent:13,structural:false}
  ],error:/duplicate category name/},
  {id:'non-structural-destination',categories:[
   {pk:1,name:'Root',parent:null,structural:true},{pk:11,name:'Resistors',parent:1,structural:false},
   {pk:13,name:'Synthetic Group',parent:1,structural:false}
  ],error:/structural category/},
  {id:'structural-source',categories:[
   {pk:1,name:'Root',parent:null,structural:true},{pk:11,name:'Resistors',parent:1,structural:true},
   {pk:13,name:'Synthetic Group',parent:1,structural:true}
  ],error:/structural category cannot be moved/}
 ];
 for(const item of cases){
  const f=fixture({categories:item.categories}),t=await NativeCategoryMoveTransport.open(config,f.request);
  await assert.rejects(t.send(operation(item.id,item.overrides)),item.error);
  assert.equal(f.writes.length,0,item.id);
 }
});
test('lost PATCH acknowledgement stays unknown and is never replayed',async()=>{
 const f=fixture({dropAck:true}),t=await NativeCategoryMoveTransport.open(config,f.request),op=operation('lost-ack');
 await assert.rejects(t.send(op),/lost acknowledgement/);
 assert.equal((await t.observe(op)).status,'unknown');
 await assert.rejects(t.send(op),/already attempted/);
 assert.equal(f.writes.length,1);
});
test('requires explicit source review and fixture-only HTTPS',async()=>{
 const f=fixture(),t=await NativeCategoryMoveTransport.open(config,f.request);
 await assert.rejects(t.send(operation('unreviewed',{sourceReviewed:false})),/source review/);
 await assert.rejects(NativeCategoryMoveTransport.open({...config,base:'http://inventory.test'},f.request));
 assert.equal(f.writes.length,0);
});
