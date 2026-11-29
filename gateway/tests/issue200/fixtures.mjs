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
export async function inventoryFixture(t,api){
  assert.ok(api===232||api===570);
  const legacy=api===232,parameter=legacy?'/api/part/parameter/':'/api/parameter/';
  const metadata=legacy?'/api/stock/location/1/metadata/':'/api/metadata/stocklocation/1/';
  const stock=[{pk:9,part:42,location:2,quantity:legacy?10:'10',batch:null,serial:null,status:10}];
  const parts=[{pk:42,name:'Fixture resistor',description:'synthetic',IPN:'R-01',category:11,active:true,trackable:false,virtual:false}];
  const locations=[{pk:1,name:'Cabinet',parent:null,structural:true,external:false},{pk:2,name:'A-01',parent:1,structural:false,external:false}];
  const categories=[{pk:11,name:'Resistors',parent:null}];
  const template={pk:5,name:'Resistance',units:'Ω',description:'',checkbox:false,choices:'',...(legacy?{}:{model_type:'part.part',enabled:true,selectionlist:null})};
  const value={pk:7,template:5,data:'10k',...(legacy?{part:42}:{model_type:'part.part',model_id:42,note:''})};
  const paths=Object.fromEntries(['/api/part/','/api/part/{id}/','/api/part/category/','/api/part/category/parameters/','/api/company/part/manufacturer/','/api/company/part/','/api/attachment/','/api/stock/location/','/api/stock/location/{id}/','/api/stock/',parameter,parameter+'template/',legacy?'/api/stock/location/{id}/metadata/':'/api/metadata/{model}/{id}/'].map(p=>[p,{get:{}}]));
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

export async function aiFixture(t){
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
    else{const context=JSON.parse(last);assert.equal(context.partId,undefined);result={suggestions:[{key:'rated_power',value:'0.1W',evidence:[]}]}}
    return [200,{choices:[{message:{content:typeof result==='string'?result:JSON.stringify(result)},finish_reason:'stop'}]}];
  });
  return {...f,mode:value=>{mode=value}};
}
