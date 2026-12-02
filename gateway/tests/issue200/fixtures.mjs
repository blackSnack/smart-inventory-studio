// Issue #200: independent, strict loopback fixtures. No production service or data.
import {createServer} from 'node:http';
import assert from 'node:assert/strict';

export async function listenFixture(t, handler){
  const events=[], violations=[];
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    const event={method:req.method,path:url.pathname,query:Object.fromEntries(url.searchParams),status:null};
    events.push(event);
    try{
      assert.equal(url.searchParams.size,Object.keys(event.query).length,'duplicate query');
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const raw=Buffer.concat(chunks).toString('utf8');
      if(raw) event.body=JSON.parse(raw);
      const [status,data]=await handler(event,req.headers);
      if(status===0){event.status=null;res.destroy();return;}
      event.status=status;res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));
    }catch(error){
      violations.push({method:event.method,path:event.path,message:error.message});
      event.status=400;res.writeHead(400,{'Content-Type':'application/json'});res.end('{"error":"fixture contract rejected"}');
    }
  });
  t.after(async()=>{server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve));});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  return {url:'http://127.0.0.1:'+server.address().port,events,violations};
}
async function baselineInventoryFixture(t,api){
  assert.ok(api===232||api===570);
  const legacy=api===232,parameter=legacy?'/api/part/parameter/':'/api/parameter/';
  const metadata=legacy?'/api/stock/location/1/metadata/':'/api/metadata/stocklocation/1/';
  const stock=[{pk:9,part:42,location:2,quantity:legacy?10:'10',batch:null,serial:null,status:10}];
  const parts=[{pk:42,name:'Fixture resistor',description:'synthetic',IPN:'R-01',category:11,active:true,trackable:false,virtual:false}];
  const locations=[{pk:1,name:'Cabinet',parent:null,structural:true,external:false},{pk:2,name:'A-01',parent:1,structural:false,external:false}];
  const categories=[{pk:11,name:'Resistors',parent:null}];
  const template={pk:5,name:'Resistance',units:'Ω',description:'',checkbox:false,choices:'',...(legacy?{}:{model_type:'part.part',enabled:true,selectionlist:null})};
  const value={pk:7,template:5,data:'10k',...(legacy?{part:42}:{model_type:'part.part',model_id:42,note:''})};
  const paths=Object.fromEntries(['/api/part/','/api/part/{id}/','/api/part/category/','/api/part/category/parameters/','/api/company/','/api/company/part/manufacturer/','/api/company/part/','/api/attachment/','/api/stock/location/','/api/stock/location/{id}/','/api/stock/',parameter,parameter+'template/',legacy?'/api/stock/location/{id}/metadata/':'/api/metadata/{model}/{id}/'].map(p=>[p,{get:{}}]));
  paths['/api/stock/'].post={};
  let fault=null;
  const f=await listenFixture(t,(e,headers)=>{
    assert.equal(headers.authorization,'Token synthetic-issue200-inventory');
    const {path,method,query:q,body}=e;
    if(method==='POST'&&path==='/api/stock/'){
      assert.deepEqual(q,{});assert.deepEqual(body,{part:42,location:2,quantity:3});
      const row={...stock[0],pk:10,quantity:legacy?3:'3'};stock.push(row);
      return [201,legacy?row:[row]];
    }
    assert.equal(method,'GET');assert.equal(body,undefined);
    if(fault?.path===path)return [fault.status,{private:'synthetic private diagnostic'}];
    const ok=data=>[200,data];
    const exact=expected=>assert.deepEqual(q,expected);
    if(path==='/api/'){exact({});return ok({server:'InvenTree',version:legacy?'0.16.7':'1.7.4',apiVersion:api})}
    if(path==='/api/user/me/'){exact({});return ok({pk:1})}
    if(path==='/api/schema/'){exact({format:'json'});return ok({openapi:'3.0.3',paths})}
    if(path==='/api/part/'){assert.ok(Object.keys(q).every(k=>k==='search'));return ok(parts.filter(p=>!q.search||p.IPN===q.search||p.name.includes(q.search)))}
    if(path==='/api/part/42/'){exact({});return ok(parts[0])}
    if(path==='/api/part/category/'){exact({});return ok(categories)}
    if(path==='/api/part/category/parameters/'){exact({});return ok([])}
    if(path===parameter+'template/'){exact(legacy?{}:{for_model:'part.part'});return ok([template])}
    if(path===parameter){
      const base=legacy?{}:{model_type:'part.part'};
      assert.ok([ {...base,template:'5'}, {...base,[legacy?'part':'model_id']:'42'} ].some(expected=>Object.keys(expected).length===Object.keys(q).length&&Object.entries(expected).every(([k,v])=>q[k]===v)));
      return ok([value]);
    }
    if(path==='/api/company/part/manufacturer/'){exact({part:'42',manufacturer_detail:'true'});return ok([])}
    if(path==='/api/company/part/'){exact({part:'42',supplier_detail:'true'});return ok([])}
    if(path==='/api/attachment/'){exact({model_type:'part',model_id:'42'});return ok([])}
    if(path==='/api/stock/location/'){exact({});return ok(locations)}
    if(path==='/api/stock/location/1/'||path==='/api/stock/location/2/'){exact({});return ok(locations.find(l=>String(l.pk)===path.split('/')[4]))}
    if(path==='/api/stock/'){
      if(q.part){exact({part:'42',include_variants:'false'});return ok(stock)}
      exact({location:'2',cascade:'false'});return ok(stock);
    }
    if(path===metadata){exact({});return ok({metadata:{unrelated:'preserve'}})}
    throw Error('undeclared inventory path '+path);
  });
  return {...f,api,parameter,metadata,stock, snapshot:()=>structuredClone({stock,parts,locations,categories}),fail:(path,status)=>{fault={path,status}},clear:()=>{fault=null}};
}


export async function inventoryFixture(t,api,scenario='default'){
  if(['default','READ-01','AI-01','STOCK-01'].includes(scenario))return baselineInventoryFixture(t,api);
  assert.ok(api===232||api===570);
  const legacy=api===232,parameter=legacy?'/api/part/parameter/':'/api/parameter/';
  const metadata=legacy?'/api/stock/location/1/metadata/':'/api/metadata/stocklocation/1/';
  const lifecycle={supplier_part:null,purchase_order:null,sales_order:null,owner:null,customer:null,parent:null,belongs_to:null,consumed_by:null,packaging:'',expiry_date:null,allocated:legacy?0:'0',in_stock:true,is_building:false,child_items:legacy?0:'0',installed_items:legacy?0:'0'};
  const makeStock=(pk,location,quantity,batch='B1',part=42)=>({pk,part,location,quantity:legacy?Number(quantity):String(quantity),batch,serial:null,status:10,...lifecycle,build:null});
  const stock=[makeStock(9,2,10)];
  if(scenario==='READ-02')stock.push(makeStock(10,2,5,'B1',43),makeStock(11,3,2,'B1',44));
  if(scenario==='STOCK-04')stock.splice(0,1,makeStock(9,2,4,'B1'),makeStock(10,3,6,'B1'));
  if(scenario==='STOCK-05')stock.splice(0,1,makeStock(9,2,5,'B3'),makeStock(10,2,7,'B4'));
  if(scenario==='STOCK-07')stock.splice(0,1,makeStock(9,2,4,'B1'),makeStock(10,3,6,'B2'));
  const parts=[{pk:42,name:'Fixture resistor',description:'synthetic',IPN:'R-01',category:11,active:true,trackable:false,virtual:false},...(scenario==='READ-02'?[{pk:43,name:'Fixture resistor 47k',description:'synthetic 47k',IPN:'R-02',category:11,active:true,trackable:false,virtual:false},{pk:44,name:'Fixture resistor unknown',description:'synthetic unmeasured',IPN:'R-03',category:11,active:true,trackable:false,virtual:false}]:[])];
  const companies=[{pk:1,name:'Fixture Manufacturer',currency:'USD',is_manufacturer:true,is_supplier:false,website:'https://manufacturer.example',description:''},{pk:2,name:'Fixture Supplier',currency:'USD',is_manufacturer:false,is_supplier:true,website:'https://supplier.example',description:''}];
  const supplierParts=[];
  const locations=(
    scenario==='CAB-04'?[
      {pk:1,name:'Cabinet',parent:null,structural:true,external:false},
      {pk:2,name:'A-L1-R1-C1',parent:1,structural:false,external:false},
      {pk:3,name:'A-L1-R1-C2',parent:1,structural:false,external:false},
      {pk:4,name:'A-L1-R2-C1',parent:1,structural:false,external:false},
      {pk:5,name:'A-L1-R2-C2',parent:1,structural:false,external:false}
    ]:(scenario==='CAB-06'||scenario==='CAB-07')?[
      {pk:1,name:'Cabinet',parent:null,structural:true,external:false},
      {pk:2,name:'A-L1-R1-C1',parent:1,structural:false,external:false},
      {pk:3,name:'A-New-L',parent:1,structural:false,external:false},
      {pk:4,name:'A-New-R',parent:1,structural:false,external:false}
    ]:[
      {pk:1,name:'Cabinet',parent:null,structural:true,external:false},
      {pk:2,name:'A-01',parent:1,structural:false,external:false},
      {pk:3,name:'A-02',parent:1,structural:false,external:false},
      ...(scenario==='ERR-03'?[{pk:4,name:'A-03',parent:1,structural:false,external:false}]:[])
    ]
  );
  const categories=[{pk:1,name:'Root',parent:null,description:'',structural:true},{pk:11,name:'Resistors',parent:1,description:'',structural:false},...(['DEF-03','DEF-04','DEF-05','DEF-06','DEF-07'].includes(scenario)?[{pk:12,name:'Fixture components',parent:1,description:'',structural:false}]:[])];
  const makeCabinetMeta=(id,name,rows,cols,cells,leafBindings)=>({
    unrelated:'preserve',
    smart_inventory:{cabinet:{schemaVersion:1,revision:0,layout:{schemaVersion:1,id,name,revision:0,dimensions:{layers:1,rows,cols},cells},leafBindings}}
  });
  const makeCell=(cabId,row,col,prefix='A',drawerFactory)=>({
    id:cabId+':0/'+row+'/'+col,layer:0,row,col,name:prefix+'-L1-R'+(row+1)+'-C'+(col+1),locationId:null,
    drawer:drawerFactory(cabId+':0/'+row+'/'+col)
  });
  const wholeDrawer=id=>({id,width:12,height:12,revision:0,compartments:[{id:id+':whole',x:0,y:0,width:12,height:12}]});
  const metadataByLoc={
    '1':scenario==='READ-03'?makeCabinetMeta('cab-read','Cab-Read',1,1,[makeCell('cab-read',0,0,'A',id=>({id,width:12,height:12,revision:0,compartments:[{id:id+':initial:0',x:0,y:0,width:6,height:12},{id:id+':initial:1',x:6,y:0,width:6,height:12}]}))],[{compartmentId:'cab-read:0/0/0:initial:0',locationId:'2'},{compartmentId:'cab-read:0/0/0:initial:1',locationId:'3'}]):
      scenario==='CAB-04'?makeCabinetMeta('cab-4','Cabinet',2,2,[0,1].flatMap(r=>[0,1].map(c=>makeCell('cab-4',r,c,'A',wholeDrawer))),[{compartmentId:'cab-4:0/0/0:whole',locationId:'2'},{compartmentId:'cab-4:0/0/1:whole',locationId:'3'},{compartmentId:'cab-4:0/1/0:whole',locationId:'4'},{compartmentId:'cab-4:0/1/1:whole',locationId:'5'}]):
      (scenario==='CAB-06'||scenario==='CAB-07')?makeCabinetMeta('cab-6','Cabinet',1,1,[makeCell('cab-6',0,0,'A',wholeDrawer)],[{compartmentId:'cab-6:0/0/0:whole',locationId:'2'}]):
      {unrelated:'preserve'}
  };
  const template={pk:5,name:'Resistance',units:'Ω',description:'',checkbox:false,choices:'',...(legacy?{}:{model_type:'part.part',enabled:true,selectionlist:null})};
  const templates=[template,...(scenario==='AI-06'?[{pk:6,name:'Power(Watts)',units:'W',description:'',checkbox:false,choices:'',...(legacy?{}:{model_type:'part.part',enabled:true,selectionlist:null})}]:[])];
  const relations=scenario==='AI-06'?[{pk:19,category:11,[legacy?'parameter_template':'template']:6,default_value:''}]:[];
  const parameters=scenario==='READ-02'?[{pk:8,template:5,data:'47kΩ',...(legacy?{part:43}:{model_type:'part.part',model_id:43,note:''})}]:[],attachments=[];
  const manufacturerParts=scenario==='AI-06'?[{pk:1,part:42,manufacturer:1,MPN:'FIX-MPN',manufacturer_detail:{pk:1,name:'Fixture Manufacturer'}}]:[];
  const value={pk:7,template:5,data:scenario==='READ-02'?'10kΩ':'10k',...(legacy?{part:42}:{model_type:'part.part',model_id:42,note:''})};
  const paths=Object.fromEntries(['/api/part/','/api/part/{id}/','/api/part/category/','/api/part/category/parameters/','/api/company/','/api/company/part/manufacturer/','/api/company/part/','/api/attachment/','/api/stock/location/','/api/stock/location/{id}/','/api/stock/','/api/stock/transfer/','/api/stock/merge/',parameter,parameter+'template/',legacy?'/api/stock/location/{id}/metadata/':'/api/metadata/{model}/{id}/'].map(p=>[p,{get:{}}]));
  paths['/api/stock/'].post={};paths['/api/stock/transfer/'].post={};paths['/api/stock/merge/'].post={};paths['/api/part/'].post={};
  paths['/api/stock/location/'].post={};paths['/api/stock/location/{id}/'].patch={};
  paths['/api/part/category/'].post={};paths['/api/part/category/{id}/']={get:{},patch:{}};paths['/api/company/'].post={};paths['/api/company/part/manufacturer/'].post={};paths['/api/company/part/'].post={};paths[parameter+'template/'].post={};paths['/api/part/category/parameters/'].post={};
  paths[parameter].post={};paths[parameter+'{id}/']={patch:{}};paths[parameter+'template/{id}/']={get:{}};paths['/api/attachment/'].post={};
  paths[legacy?'/api/stock/location/{id}/metadata/':'/api/metadata/{model}/{id}/'].patch={};
  let fault=null,dropTransferAck=scenario==='STOCK-09'||scenario==='ERR-02',dropStockAck=scenario==='ERR-02',stockPostCount=0,rejectStockPostAt=scenario==='ERR-03'?2:0;
  const metaPattern=legacy?/^\/api\/stock\/location\/(\d+)\/metadata\/$/:/^\/api\/metadata\/stocklocation\/(\d+)\/$/;
  const f=await listenFixture(t,(e,headers)=>{
    assert.equal(headers.authorization,'Token synthetic-issue200-inventory');
    const {path,method,query:q,body}=e;
    if(fault?.path===path)return [fault.status,{private:'synthetic private diagnostic'}];
    if(method==='PATCH'&&/^\/api\/part\/category\/[1-9]\d*\/$/.test(path)){
      assert.deepEqual(q,{});
      const categoryId=Number(path.split('/')[4]),row=categories.find(x=>x.pk===categoryId);
      assert.ok(row);assert.deepEqual(Object.keys(body),['parent']);
      const parent=categories.find(x=>x.pk===body.parent);
      assert.ok(parent&&parent.structural===true&&parent.pk!==row.pk);
      row.parent=body.parent;return [200,row];
    }
    if(method==='PATCH'&&metaPattern.test(path)){
      if(scenario==='CAB-07')return [500,{private:'synthetic rejected metadata write'}];
      const locId=path.match(metaPattern)[1];
      assert.deepEqual(q,{});assert.ok(body&&body.metadata&&typeof body.metadata==='object');
      metadataByLoc[locId]=structuredClone(body.metadata);return [200,{metadata:metadataByLoc[locId]}];
    }
    if(method==='PATCH'&&/^\/api\/stock\/location\/\d+\/$/.test(path)){
      assert.deepEqual(q,{});
      const id=Number(path.split('/')[4]),row=locations.find(x=>x.pk===id);
      assert.ok(row);assert.deepEqual(Object.keys(body),['name']);
      assert.ok(typeof body.name==='string'&&body.name.trim());
      assert.equal(locations.some(x=>x.pk!==row.pk&&x.parent===row.parent&&x.name.trim().toLowerCase()===body.name.trim().toLowerCase()),false);
      row.name=body.name.trim();return [200,row];
    }
    if(method==='PATCH'&&path.startsWith(parameter)&&path!==parameter){
      const id=Number(path.slice(parameter.length).split('/')[0]);const row=parameters.find(x=>x.pk===id);
      if(!row)return [404,{detail:'missing parameter'}];Object.assign(row,body);return [200,row];
    }
    if(method==='POST'){
      assert.deepEqual(q,{});
      if(path==='/api/stock/'){
        stockPostCount++;
        assert.deepEqual(Object.keys(body).sort(),['location','part','quantity']);
        if(rejectStockPostAt&&stockPostCount===rejectStockPostAt)return [503,{private:'synthetic rejected stock write'}];
        const row={...makeStock(Math.max(0,...stock.map(x=>x.pk))+1,Number(body.location),Number(body.quantity),null,Number(body.part)),
                   part:Number(body.part),location:Number(body.location)};
        stock.push(row);
        if(dropStockAck&&stockPostCount===1)return [500,{private:'synthetic lost stock acknowledgement'}];
        return [201,legacy?row:[row]];
      }
      if(path==='/api/stock/transfer/'){
        assert.ok(Array.isArray(body.items)&&body.items.length===1);
        const move=body.items[0],item=stock.find(x=>x.pk===move.pk);
        assert.ok(item&&Number.isFinite(Number(move.quantity))&&Number(move.quantity)>0);
        if(legacy)assert.deepEqual(Object.keys(move).sort(),['pk','quantity']);else assert.equal(move.merge,false);
        const quantity=Number(move.quantity),remaining=Number(item.quantity)-quantity;
        assert.ok(remaining>=0&&item.location!==body.location);
        if(remaining===0)item.location=body.location;
        else{
          item.quantity=legacy?remaining:String(remaining);item.child_items=legacy?Number(item.child_items)+1:String(Number(item.child_items)+1);
          stock.push({...item,pk:Math.max(...stock.map(x=>x.pk))+1,parent:item.pk,location:body.location,quantity:legacy?quantity:String(quantity),child_items:legacy?0:'0',build:null});
        }
        if(dropTransferAck){dropTransferAck=false;return [0,null];}
        return [201,body];
      }
      if(path==='/api/stock/merge/'){
        assert.ok(Array.isArray(body.items)&&body.items.length>=2);
        assert.equal(body.allow_mismatched_suppliers,false);assert.equal(body.allow_mismatched_status,false);
        const ids=body.items.map(x=>x.item);assert.equal(new Set(ids).size,ids.length);
        const keep=stock.find(x=>x.pk===ids[0]),removed=ids.slice(1).map(id=>stock.find(x=>x.pk===id));
        assert.ok(keep&&removed.every(x=>x&&x.part===keep.part&&x.batch===keep.batch&&x.serial===null&&x.allocated=== (legacy?0:'0')&&x.location!==null));
        assert.equal(keep.location,body.location);
        const total=Number(keep.quantity)+removed.reduce((n,x)=>n+Number(x.quantity),0);
        keep.quantity=legacy?total:String(total);
        for(const id of ids.slice(1))stock.splice(stock.findIndex(x=>x.pk===id),1);
        return [201,body];
      }
      if(path==='/api/part/category/parameters/'){const row={pk:20,category:body.category,[legacy?'parameter_template':'template']:body[legacy?'parameter_template':'template'],default_value:body.default_value};relations.push(row);return [201,row]}
      if(path==='/api/company/'){assert.deepEqual(Object.keys(body).sort(),['currency','description','is_manufacturer','is_supplier','name','website']);assert.ok(/^[A-Z]{3}$/.test(body.currency));assert.ok(typeof body.name==='string'&&body.name.trim());assert.ok(body.website.startsWith('https://'));assert.equal(companies.some(x=>x.name.toLowerCase()===body.name.toLowerCase()),false);const row={pk:Math.max(0,...companies.map(x=>x.pk))+1,...body};companies.push(row);return [201,row]}
      if(path==='/api/company/part/manufacturer/'){assert.deepEqual(Object.keys(body).sort(),['MPN','description','link','manufacturer','part']);assert.ok(parts.some(x=>x.pk===body.part));const company=companies.find(x=>x.pk===body.manufacturer&&x.is_manufacturer);assert.ok(company);assert.ok(body.MPN&&body.link.startsWith('https://'));assert.equal(manufacturerParts.some(x=>x.part===body.part&&x.manufacturer===body.manufacturer&&x.MPN===body.MPN),false);const row={pk:Math.max(0,...manufacturerParts.map(x=>x.pk))+1,...body,manufacturer_detail:{pk:company.pk,name:company.name}};manufacturerParts.push(row);return [201,row]}
      if(path==='/api/company/part/'){assert.ok(Object.keys(body).every(k=>['part','supplier','SKU','link','description','manufacturer_part','packaging','pack_quantity'].includes(k)));assert.ok(['part','supplier','SKU','link','description'].every(k=>Object.hasOwn(body,k)));assert.ok(parts.some(x=>x.pk===body.part));const company=companies.find(x=>x.pk===body.supplier&&x.is_supplier);assert.ok(company);assert.ok(body.SKU&&body.link.startsWith('https://'));assert.equal(supplierParts.some(x=>x.part===body.part&&x.supplier===body.supplier&&x.SKU===body.SKU),false);const row={pk:Math.max(0,...supplierParts.map(x=>x.pk))+1,...body,manufacturer_part:body.manufacturer_part??null,packaging:body.packaging??'',pack_quantity:body.pack_quantity??1,supplier_detail:{pk:company.pk,name:company.name}};supplierParts.push(row);return [201,row]}
      if(path==='/api/stock/location/'){
        assert.deepEqual(Object.keys(body).sort(),['description','external','name','parent','structural']);
        assert.equal(body.external,false);
        assert.ok(typeof body.name==='string'&&body.name.trim());
        assert.equal(locations.some(x=>x.parent===(body.parent??null)&&x.name.trim().toLowerCase()===body.name.trim().toLowerCase()),false);
        const row={pk:Math.max(0,...locations.map(x=>x.pk))+1,name:body.name.trim(),description:String(body.description??''),parent:body.parent??null,structural:Boolean(body.structural),external:false};
        locations.push(row);return [201,row];
      }
      if(path==='/api/part/category/'){const row={pk:Math.max(...categories.map(x=>x.pk))+1,structural:false,...body};categories.push(row);return [201,row]}
      if(path===parameter+'template/'){const row={pk:Math.max(...templates.map(x=>x.pk))+1,...body};templates.push(row);return [201,row]}
      if(path===parameter){const row={pk:20,...body,note:legacy?null:''};parameters.push(row);return [201,row]}
      if(path==='/api/attachment/'){const row={pk:30,...body,attachment:null};attachments.push(row);return [201,row]}
      if(path==='/api/part/'){
        assert.ok(typeof body.name==='string'&&typeof body.IPN==='string'&&body.IPN);
        assert.ok(!parts.some(x=>x.IPN===body.IPN));
        const row={pk:Math.max(...parts.map(x=>x.pk))+1,...body};parts.push(row);return [201,row];
      }
      throw Error('undeclared POST '+path);
    }
    assert.equal(method,'GET');assert.equal(body,undefined);
    if(fault?.path===path)return [fault.status,{private:'synthetic private diagnostic'}];
    const ok=data=>[200,data];
    const exact=expected=>assert.deepEqual(q,expected);
    if(path==='/api/'){exact({});return ok({server:'InvenTree',version:legacy?'0.16.7':'1.7.4',apiVersion:api})}
    if(path==='/api/user/me/'){exact({});return ok({pk:1})}
    if(path==='/api/schema/'){exact({format:'json'});return ok({openapi:'3.0.3',paths})}
    if(path==='/api/part/'){assert.ok(Object.keys(q).every(k=>['search','IPN'].includes(k)));if(q.IPN==='FAIL-LOOKUP'||q.search==='FAIL-LOOKUP')return [503,{private:'synthetic lookup unavailable'}];return ok(parts.filter(p=>(!q.search||p.IPN===q.search||p.name.includes(q.search))&&(!q.IPN||p.IPN===q.IPN)))}
    if(/^\/api\/part\/\d+\/$/.test(path)){exact({});const part=parts.find(p=>String(p.pk)===path.split('/')[3]);return part?ok(part):[404,{}]}
    if(path==='/api/part/category/'){exact({});return ok(categories)}
    if(/^\/api\/part\/category\/\d+\/$/.test(path)){exact({});const row=categories.find(c=>String(c.pk)===path.split('/')[4]);return row?ok(row):[404,{}]}
    if(path==='/api/part/category/parameters/'){exact({});return ok(relations)}
    if(path===parameter+'template/'){exact(legacy?{}:{for_model:'part.part'});return ok(templates)}
    if(path.startsWith(parameter+'template/')&&path!==parameter+'template/'){exact({});const id=Number(path.slice((parameter+'template/').length).split('/')[0]);const row=templates.find(x=>x.pk===id);return row?ok(row):[404,{detail:'missing template'}]}
    if(path===parameter){
      const idKey=legacy?'part':'model_id', base=legacy?{}:{model_type:'part.part'};
      assert.ok(Object.entries(base).every(([k,v])=>q[k]===v));
      assert.ok(Object.keys(q).every(k=>Object.hasOwn(base,k)||k===idKey||k==='template'));
      assert.ok(q[idKey]!==undefined||q.template!==undefined);
      if(q[idKey]!==undefined)assert.ok(parts.some(p=>String(p.pk)===q[idKey]));
      if(q.template!==undefined)assert.ok(templates.some(p=>String(p.pk)===q.template));
      const rows=[value,...parameters];return ok(rows.filter(x=>(!q[idKey]||String(x[idKey])===q[idKey])&&(!q.template||String(x.template)===String(q.template))));
    }
    if(path==='/api/company/'){exact({});return ok(companies)}
    if(path==='/api/company/part/manufacturer/'){if(Object.keys(q).length===0)return ok(manufacturerParts);exact({part:'42',manufacturer_detail:'true'});return ok(manufacturerParts.filter(x=>String(x.part)==='42'))}
    if(path==='/api/company/part/'){if(Object.keys(q).length===0)return ok(supplierParts);exact({part:'42',supplier_detail:'true'});return ok(supplierParts.filter(x=>String(x.part)==='42'))}
    if(path==='/api/attachment/'){
      if(scenario==='STOCK-04'&&q.model_type==='stockitem'){
        exact({model_type:'stockitem',model_id:q.model_id});assert.ok(stock.some(x=>String(x.pk)===q.model_id));return ok([]);
      }
      exact({model_type:'part',model_id:'42'});return ok(attachments);
    }
    if(path==='/api/stock/location/'){exact({});return ok(locations)}
    if(/^\/api\/stock\/location\/\d+\/$/.test(path)){exact({});return ok(locations.find(l=>String(l.pk)===path.split('/')[4]))}
    if(path==='/api/stock/'){
      if(q.part&&scenario.startsWith('DEF-')){assert.ok(parts.some(p=>String(p.pk)===q.part));assert.equal(q.include_variants,'false');assert.ok(Object.keys(q).every(k=>['part','include_variants','in_stock'].includes(k)));return ok(stock.filter(x=>String(x.part)===q.part&&(!q.in_stock||String(x.in_stock)===q.in_stock)))}
      if(q.part){assert.ok(parts.some(p=>String(p.pk)===q.part));if(!legacy)assert.equal(q.include_variants,'false');return ok(stock.filter(x=>String(x.part)===q.part&&(!q.in_stock||String(x.in_stock)===q.in_stock)))}
      if(q.location){assert.equal(q.cascade,'false');return ok(stock.filter(x=>String(x.location)===q.location&&(!q.in_stock||String(x.in_stock)===q.in_stock)))}
      exact({});return ok(stock);
    }
    if(/^\/api\/stock\/\d+\/$/.test(path)){exact(scenario==='STOCK-04'?{tags:'true'}:{});const item=stock.find(x=>String(x.pk)===path.split('/')[3]);return item?ok({...item,purchase_price:null,link:'',barcode_hash:'',tags:[],notes:'',status_custom_key:10,delete_on_deplete:true}):[404,{}]}
    if(/^\/api\/(?:stock\/\d+\/metadata\/|metadata\/stockitem\/\d+\/)$/ .test(path)){exact({});return ok({metadata:{}})}
    if(path==='/api/stock/test/'){exact(scenario==='STOCK-04'?{part:'42'}:{});return ok([])}
    if(path==='/api/note/'){
      if(scenario==='STOCK-04'){assert.equal(legacy,false);exact({model_type:'stock.stockitem',model_id:q.model_id,template:'false'});assert.ok(stock.some(x=>String(x.pk)===q.model_id));}
      else exact({});
      return ok([]);
    }
    if(metaPattern.test(path)){exact({});const locId=path.match(metaPattern)[1];return ok({metadata:metadataByLoc[locId]??{}})}
    throw Error('undeclared inventory path '+path);
  });
  return {...f,api,parameter,metadata,stock, snapshot:()=>structuredClone({stock,parts,locations,categories,templates,relations,parameters:[value,...parameters],attachments,companies,manufacturerParts,supplierParts,metadata:metadataByLoc['1']}),mutateStock:()=>{const row=stock.find(x=>x.pk===9);if(!row)throw Error('stock fixture row missing');row.quantity=legacy?11:'11'},fail:(path,status)=>{fault={path,status}},clear:()=>{fault=null},get stockPostCount(){return stockPostCount}};
}

export async function aiFixture(t,scenario='default'){
  let mode='ok';
  const f=await listenFixture(t,(e,headers)=>{
    assert.equal(headers.authorization,'Bearer synthetic-issue200-ai');
    assert.equal(e.method,'POST');assert.equal(e.path,'/v1/chat/completions');assert.deepEqual(e.query,{});
    const p=e.body;assert.equal(p.model,'issue200-model');assert.ok(Array.isArray(p.messages));assert.notEqual(p.stream,true);
    if(mode==='denied')return [401,{private:'synthetic private diagnostic'}];
    if(mode==='rate')return [429,{private:'synthetic private diagnostic'}];
    if(mode==='bad')return [200,{choices:[]}];
    const last=p.messages.at(-1).content;
    let result;
    if(Array.isArray(last)){
      assert.ok(last.some(x=>x.type==='image_url'&&/^data:image\/(png|jpeg);base64,/.test(x.image_url.url)));
      result={kind:'package',readability:'clear',rawText:'SMD resistor 10kΩ 0603 10 PCS',name:'SMD resistor',manufacturer:null,mpn:null,supplier:null,sku:null,category:'resistor.smd',parameters:{resistance:'10kΩ',package:'0603'}};
    }else if(p.messages.length===1){result='OK'}
    else{
      const context=JSON.parse(last);assert.equal(context.partId,undefined);
      if(scenario==='AI-06'){
        assert.deepEqual(context.allowedKeys,['rated_power']);
        assert.deepEqual(context.known,{rated_power:null});
        assert.deepEqual(context.sourceUrls,[]);
        // Untrusted model citation must be removed by the real draft-only route.
        result={suggestions:[{key:'rated_power',value:'0.1W',evidence:[{url:'https://unverified.example.test/ai-citation.pdf',locator:'AI citation'}]}]};
      }else result={suggestions:[{key:'rated_power',value:'0.1W',evidence:[]}]};
    }
    return [200,{choices:[{message:{content:typeof result==='string'?result:JSON.stringify(result)},finish_reason:'stop'}]}];
  });
  return {...f,mode:value=>{mode=value}};
}
