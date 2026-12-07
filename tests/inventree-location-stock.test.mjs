import {test} from 'node:test';import assert from 'node:assert/strict';import {InvenTreeLocationStockReader} from '../dist/inventree-location-stock.js';
const schema={openapi:'3.0.3',paths:{'/api/stock/location/':{get:{}},'/api/stock/':{get:{}}}};
const locs=[{pk:1,name:'root',parent:null,structural:true},{pk:2,name:'leaf',parent:1,structural:false},{pk:3,name:'other',parent:1,structural:false}];
const row={pk:5,part:42,location:2,quantity:'0.0000001'};
function fixture({api=schema,locations=locs,stock=[row],status=200}={}){
 const calls=[];const request=async(u,i)=>{const url=new URL(u);calls.push(url.pathname);assert.equal(url.origin,'https://inventory.test');assert.equal(i.method??'GET','GET');assert.equal(i.redirect,'error');assert.equal(i.headers.Authorization,'Token fixture');if(url.pathname==='/prefix/api/schema/')return Response.json(api);if(url.pathname==='/prefix/api/stock/location/')return Response.json(locations);assert.equal(url.pathname,'/prefix/api/stock/');assert.equal(url.searchParams.get('location'),'2');assert.equal(url.searchParams.get('cascade'),'false');return Response.json(stock,{status})};return {calls,open:()=>InvenTreeLocationStockReader.open('https://inventory.test/prefix','fixture',request)}
}
test('exact leaf scope, fractional stock preserved; no stock records is not a request error',async()=>{const p=await fixture().open();assert.deepEqual(await p.getLocationStock('2'),{locationId:'2',items:[{id:'5',partId:'42',locationId:'2',quantity:'0.0000001'}],hasPositiveQuantity:true});for(const stock of [[],[{...row,quantity:'0.000'}]])assert.equal((await (await fixture({stock}).open()).getLocationStock('2')).hasPositiveQuantity,false)});
test('undeclared API, invalid leaf, wrong location, duplicated and malformed rows fail closed',async()=>{await assert.rejects(fixture({api:{openapi:'3.0.3',paths:{}}}).open());const f=fixture(),p=await f.open();for(const id of ['../2','1','99'])await assert.rejects(p.getLocationStock(id));assert.ok(!f.calls.includes('/prefix/api/stock/'));for(const stock of [[{...row,location:3}],[row,row],[{...row,quantity:0.1}],[{...row,quantity:'-1'}],[{...row,location:null}],[{...row,part:null}]])await assert.rejects((await fixture({stock}).open()).getLocationStock('2'));await assert.rejects((await fixture({status:403}).open()).getLocationStock('2'))});
test('bounded pagination is reused and does not permit a different scope',async()=>{const p=await fixture({stock:{count:1,results:[],next:'?location=3&cascade=false&offset=1'}}).open();await assert.rejects(p.getLocationStock('2'))});

test('bulk leaf reads use one tree, isolate failed leaves and preserve order; cancelled batches do not start',async()=>{let trees=0,stockCalls=0;const p=await InvenTreeLocationStockReader.open('https://inventory.test','fixture',async u=>{const url=new URL(u);if(url.pathname==='/api/schema/')return Response.json(schema);if(url.pathname==='/api/stock/location/'){trees++;return Response.json(locs)}stockCalls++;return url.searchParams.get('location')==='2'?Response.json([row]):Response.json({}, {status:403})});const r=await p.getLocationStocks(['3','2','99']);assert.deepEqual(r.map(x=>x.status),['rejected','fulfilled','rejected']);assert.equal(r[1].value.locationId,'2');assert.equal(trees,1);assert.equal(stockCalls,2);const controller=new AbortController();controller.abort();await assert.rejects(p.getLocationStocks(['2'],controller.signal));assert.equal(trees,1);await assert.rejects(p.getLocationStocks(['2','2']));});

test('stock detail preserves known batch, explicit no batch and absent evidence independently',async()=>{const p=await fixture({stock:[{...row,batch:'B1'},{...row,pk:6,batch:null},{...row,pk:7}]}).open();const {items}=await p.getLocationStock('2');assert.equal(items[0].batch,'B1');assert.equal(items[1].batch,null);assert.equal(Object.hasOwn(items[2],'batch'),false);await assert.rejects((await fixture({stock:[{...row,batch:123}]}).open()).getLocationStock('2'))});

test('getStockUnderLocation reads cascaded stock in one request, skips null locations, and normalizes quantities',async()=>{
 const calls=[];
 const req=async u=>{
  const url=new URL(u);calls.push(url.pathname+url.search);
  if(url.pathname==='/api/schema/')return Response.json({openapi:'3.0.3',paths:{'/api/stock/location/':{get:{}},'/api/stock/':{get:{}},'/api/part/parameter/':{get:{}}}});
  assert.equal(url.pathname,'/api/stock/');
  assert.equal(url.searchParams.get('location'),'1');
  assert.equal(url.searchParams.get('cascade'),'true');
  assert.equal(url.searchParams.get('in_stock'),'true');
  return Response.json([
   {pk:10,part:42,location:2,quantity:2.5,batch:'B1'},
   {pk:10,part:42,location:2,quantity:2.5,batch:'B1'},
   {pk:11,part:43,location:null,quantity:4},
   {pk:12,part:44,location:3,quantity:1}
  ]);
 };
 const p=await InvenTreeLocationStockReader.open('https://inventory.test','fixture',req);
 const items=await p.getStockUnderLocation('1');
 assert.deepEqual(items,[
  {id:'10',partId:'42',locationId:'2',quantity:'2.5',batch:'B1'},
  {id:'12',partId:'44',locationId:'3',quantity:'1'}
 ]);
 assert.equal(calls.filter(c=>c.startsWith('/api/stock/location/')).length,0);
 assert.equal(calls.filter(c=>c.startsWith('/api/stock/?')).length,1);
 await assert.rejects(p.getStockUnderLocation('../1'));
});
