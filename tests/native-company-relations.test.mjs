import {test} from 'node:test';
import assert from 'node:assert/strict';
import {NativeCompanyRelationsTransport} from '../dist/native-company-relations.js';

const config={base:'https://inventory.test',token:'fixture',fixtureOnly:true};
const part={pk:42,IPN:'FIX-42',name:'Fixture capacitor',purchaseable:true,units:'pcs'};
const manufacturer={pk:5,name:'Fixture Manufacturer',currency:'USD',is_manufacturer:true,is_supplier:false,website:'https://manufacturer.example'};
const supplier={pk:6,name:'Fixture Supplier',currency:'USD',is_manufacturer:false,is_supplier:true,website:'https://supplier.example'};
const companyOp={id:'company-1',kind:'create-company',payload:{expectedAbsent:true,sourceReviewed:true,identityConfirmed:true,role:'manufacturer',name:'Fixture Manufacturer',currency:'USD',website:'https://manufacturer.example',description:'Synthetic fixture'}};
const manufacturerOp={id:'manufacturer-part-1',kind:'create-manufacturer-part',payload:{expectedAbsent:true,sourceReviewed:true,partId:'42',manufacturerId:'5',mpn:'FIX-MPN-42',link:'https://manufacturer.example/parts/FIX-MPN-42',description:'Synthetic MPN'}};
const supplierOp={id:'supplier-part-1',kind:'create-supplier-part',payload:{expectedAbsent:true,sourceReviewed:true,partId:'42',supplierId:'6',sku:'FIX-SKU-42',link:'https://supplier.example/FIX-SKU-42',description:'Synthetic SKU',manufacturerPartId:'20',packaging:'Reel',packQuantity:'100 pcs'}};
const schema={openapi:'3.0.3',paths:{
 '/api/company/':{get:{},post:{}},
 '/api/company/part/manufacturer/':{get:{},post:{}},
 '/api/company/part/':{get:{},post:{}}
}};
function fixture({api=570,dropAck=false}={}){
 const companies=[manufacturer,supplier],manufacturerParts=[],supplierParts=[],writes=[];
 let lose=dropAck;
 const request=async(input,init={})=>{
  const url=new URL(input),method=init.method??'GET';
  assert.equal(url.origin,'https://inventory.test');
  assert.equal(init.redirect,'error');
  assert.equal(init.headers.Authorization,'Token fixture');
  if(url.pathname==='/api/schema/')return Response.json(schema);
  if(method==='GET'){
   assert.equal(init.body,undefined);
   if(url.pathname==='/api/company/')return Response.json(companies);
   if(url.pathname==='/api/part/')return Response.json([part]);
   if(url.pathname==='/api/company/part/manufacturer/')return Response.json(manufacturerParts);
   if(url.pathname==='/api/company/part/')return Response.json(supplierParts);
   throw Error('unexpected GET '+url.pathname);
  }
  assert.equal(method,'POST');assert.deepEqual([...url.searchParams],[]);
  const body=JSON.parse(init.body);writes.push({path:url.pathname,body});
  const rows=url.pathname==='/api/company/'?companies:url.pathname==='/api/company/part/manufacturer/'?manufacturerParts:url.pathname==='/api/company/part/'?supplierParts:null;
  assert.ok(rows);
  const row={pk:Math.max(0,...rows.map(x=>x.pk))+1,...body};rows.push(row);
  if(lose){lose=false;throw Error('synthetic lost acknowledgement')}
  return Response.json(row,{status:201});
 };
 return {request,companies,manufacturerParts,supplierParts,writes,drop:()=>{lose=true}};
}
test('create an explicitly reviewed Company identity and verify exact role, currency and source',async()=>{
 const f=fixture(),t=await NativeCompanyRelationsTransport.open(config,f.request);
 const op={...companyOp,id:'company-new',payload:{...companyOp.payload,name:'New Fixture Manufacturer'}};
 op.payload.website='https://new-manufacturer.example';
 await t.send(op);
 assert.deepEqual(f.writes,[{path:'/api/company/',body:{name:'New Fixture Manufacturer',currency:'USD',is_manufacturer:true,is_supplier:false,website:'https://new-manufacturer.example',description:'Synthetic fixture'}}]);
 assert.equal((await t.observe(op)).status,'verified');
});
test('manufacturer and supplier relationships preserve exact identities and read back',async()=>{
 const f=fixture(),t=await NativeCompanyRelationsTransport.open(config,f.request);
 f.manufacturerParts.push({pk:20,part:42,manufacturer:5,MPN:'FIX-MPN-42',link:'https://manufacturer.example/parts/FIX-MPN-42',description:'Synthetic MPN'});
 const manufacturerCreate={...manufacturerOp,id:'manufacturer-new',payload:{...manufacturerOp.payload,mpn:'FIX-MPN-NEW'}};
 await t.send(manufacturerCreate);
 assert.equal((await t.observe(manufacturerCreate)).status,'verified');
 await t.send(supplierOp);
 assert.equal((await t.observe(supplierOp)).status,'verified');
 assert.deepEqual(f.writes.map(x=>x.path),['/api/company/part/manufacturer/','/api/company/part/']);
 assert.equal(f.supplierParts[0].manufacturer_part,20);
});
test('existing Company, duplicate relation, wrong company role and missing source block without POST',async()=>{
 const f=fixture(),t=await NativeCompanyRelationsTransport.open(config,f.request);
 await assert.rejects(t.send(companyOp),/duplicate company identity already exists/);
 f.manufacturerParts.push({pk:20,part:42,manufacturer:5,MPN:'FIX-MPN-42',link:'',description:''});
 await assert.rejects(t.send(manufacturerOp),/duplicate manufacturer part identity/);
 const wrong={...supplierOp,id:'wrong-role',payload:{...supplierOp.payload,supplierId:'5'}};
 await assert.rejects(t.send(wrong),/not a supplier/);
 const unreviewed={...supplierOp,id:'unreviewed',payload:{...supplierOp.payload,sourceReviewed:false}};
 await assert.rejects(t.send(unreviewed),/source review required/);
 assert.equal(f.writes.length,0);
});
test('lost create acknowledgement is unknown and never replayed',async()=>{
 const f=fixture({dropAck:true}),t=await NativeCompanyRelationsTransport.open(config,f.request);
 const op={...manufacturerOp,id:'lost-ack',payload:{...manufacturerOp.payload,mpn:'LOST-ACK-MPN'}};
 await assert.rejects(t.send(op),/lost acknowledgement/);
 assert.equal((await t.observe(op)).status,'unknown');
 await assert.rejects(t.send(op),/already attempted/);
 assert.equal(f.writes.length,1);
});
test('rejects untrusted URLs, missing approvals and non-fixture hosts',async()=>{
 const f=fixture(),t=await NativeCompanyRelationsTransport.open(config,f.request);
 await assert.rejects(t.send({...companyOp,id:'http-source',payload:{...companyOp.payload,website:'http://manufacturer.example'}}),/HTTPS/);
 await assert.rejects(t.send({...manufacturerOp,id:'no-absence',payload:{...manufacturerOp.payload,expectedAbsent:false}}),/absence and source review/);
 await assert.rejects(NativeCompanyRelationsTransport.open({...config,base:'https://inventory.example'},f.request));
 assert.equal(f.writes.length,0);
});
