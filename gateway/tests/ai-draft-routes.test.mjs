import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {validateCatalog} from '../../dist/catalog.js';
import {MAX_MULTIPART_BYTES,parsePhotoMultipart,runAiDraftRoute,matchInventoryDraft} from '../src/ai-draft-routes.mjs';

const catalog=validateCatalog(JSON.parse(await readFile(new URL('../../catalog/electronic-parts.json',import.meta.url),'utf8')));
const baseUrl='https://agent.example/v1/',model='synthetic-model';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf5sAAAAASUVORK5CYII=','base64');
const aiResponse=payload=>Response.json({choices:[{message:{content:JSON.stringify(payload)},finish_reason:'stop'}]});
async function multipart(files=[new File([png],'synthetic.png',{type:'image/png'})],codes){
  const form=new FormData();
  for(const file of files)form.append('photo',file);
  if(codes!==undefined)form.append('codes',JSON.stringify(codes));
  const req=new Request('https://gateway.invalid',{method:'POST',body:form});
  return {body:Buffer.from(await req.arrayBuffer()),contentType:req.headers.get('content-type')};
}
function transport(handler){
  return {async request(path,options){
    assert.equal(path,'chat/completions');assert.equal(options.method,'POST');
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok(!Object.hasOwn(options,'headers'));
    const payload=JSON.parse(options.body);assert.equal(payload.model,model);
    return handler(payload);
  }};
}
const run=(path,body,provider,signal)=>runAiDraftRoute({path:'/api/v1/'+path,...body,catalog,baseUrl,model,transport:provider,signal});

test('photo multipart size/type/count and MIME signature checks',async()=>{
  const valid=await multipart(undefined,[{format:'qr_code',raw:'SYNTHETIC-CODE'}]);
  assert.match((await parsePhotoMultipart(valid.body,valid.contentType)).imageDataUrl,/^data:image\/png;base64,/);
  const two=await multipart([new File([png],'a.png',{type:'image/png'}),new File([png],'b.png',{type:'image/png'})]);
  await assert.rejects(parsePhotoMultipart(two.body,two.contentType),e=>e.code==='INVALID_AI_INPUT');
  const mismatch=await multipart([new File([Buffer.from('not an image')],'fake.png',{type:'image/png'})]);
  await assert.rejects(parsePhotoMultipart(mismatch.body,mismatch.contentType),e=>e.code==='UNSUPPORTED_MEDIA_TYPE');
  const svg=await multipart([new File(['<svg/>'],'fake.svg',{type:'image/svg+xml'})]);
  await assert.rejects(parsePhotoMultipart(svg.body,svg.contentType),e=>e.code==='UNSUPPORTED_MEDIA_TYPE');
  await assert.rejects(parsePhotoMultipart(Buffer.alloc(MAX_MULTIPART_BYTES+1),valid.contentType),e=>e.code==='BODY_TOO_LARGE');
});

test('photo extraction returns reviewed evidence, not raw AI response or write authority',async()=>{
  const photo=await multipart();
  const provider=transport(payload=>{
    assert.match(payload.messages[1].content[1].image_url.url,/^data:image\/png;base64,/);
    assert.equal(payload.messages[0].role,'system');
    return aiResponse({kind:'package',readability:'clear',rawText:'SMD resistor 10kΩ 0603 10 PCS',name:'SMD resistor',manufacturer:null,mpn:null,supplier:null,sku:null,category:'resistor.smd',parameters:{resistance:'10kΩ',package:'0603'}});
  });
  const result=await run('photo-intake/recognize',photo,provider);
  assert.equal(result.evidence.kind,'package');assert.equal(result.evidence.quantity,10);
  assert.equal(result.requiresReview,true);assert.equal(result.writeEnabled,false);assert.equal(result.retrievalSupported,false);
  assert.equal(result.choices,undefined);
});

test('enrichment is draft-only and never returns fabricated evidence or URL fields',async()=>{
  const input={name:'Synthetic resistor',category:'resistor.smd',manufacturer:'Example',mpn:'FIX-1',
    known:{resistance:'10kΩ',rated_power:null},allowedKeys:['resistance','rated_power'],sourceUrls:['https://example.test/known']};
  const provider=transport(payload=>{
    const context=JSON.parse(payload.messages[1].content);
    assert.equal(context.partId,undefined);assert.equal(context.stock,undefined);
    return aiResponse({suggestions:[
      {key:'resistance',value:'20kΩ',evidence:[{url:'https://fabricated.example/a',locator:'page 1'}]},
      {key:'rated_power',value:'0.1W',evidence:[{url:'https://fabricated.example/b',locator:'page 2'}]}
    ]});
  });
  const result=await run('enrichment/suggest',{body:Buffer.from(JSON.stringify(input)),contentType:'application/json'},provider);
  assert.deepEqual(result.suggestions,[{key:'rated_power',value:'0.1W',evidence:[],sourceStatus:'unverified'}]);
  assert.equal(result.retrievalSupported,false);assert.equal(result.retrievalVerified,false);assert.equal(result.writeEnabled,false);
  assert.ok(!JSON.stringify(result).includes('fabricated.example'));
});

test('malformed provider output, permission failure, timeout and cancellation are sanitized',async()=>{
  const photo=await multipart();
  for(const [provider,code] of [
    [transport(()=>new Response('private key or host',{status:403})),'AI_PERMISSION_DENIED'],
    [transport(()=>Response.json({choices:[]})),'AI_INVALID_RESPONSE'],
    [transport(()=>{throw Object.assign(Error('private timeout'),{code:'UPSTREAM_TIMEOUT'})}),'AI_TIMEOUT']
  ])await assert.rejects(run('photo-intake/recognize',photo,provider),e=>e.code===code&&!e.message.includes('private'));
  const controller=new AbortController();
  const pending=run('photo-intake/recognize',photo,transport(()=>new Promise(()=>{})),controller.signal);
  controller.abort();
  await assert.rejects(pending,e=>e.code==='AI_CANCELLED');
});


test('match uses full association indexes, exact identity, candidate fallback and fails closed',async()=>{
  const input={name:'Fixture',manufacturer:'Example',mpn:'FIX-1'};
  let mode='reuse';
  const inv={async request(path,{method,query}){
    assert.equal(method,'GET');
    if(path==='api/')return Response.json({server:'InvenTree',version:'0.16.7',apiVersion:232});
    if(path==='api/schema/')return Response.json({openapi:'3.0.0',paths:{'/api/company/part/manufacturer/':{get:{}},'/api/company/part/':{get:{}}}});
    if(path==='api/company/part/manufacturer/'){
      if(mode==='failed')return new Response('private failure',{status:403});
      return Response.json(mode==='reuse'?[{pk:11,part:1,manufacturer:2,manufacturer_detail:{pk:2,name:'Example'},MPN:'FIX-1'}]:[]);
    }
    if(path==='api/company/part/')return Response.json([]);
    if(path==='api/part/')return Response.json(mode==='new'?[]:[{pk:1,name:'Fixture',description:'fixture',IPN:'FIX-1',category:null}]);
    throw Error('unexpected path');
  }};
  const match=body=>matchInventoryDraft({body:Buffer.from(JSON.stringify(body)),contentType:'application/json',catalog,baseUrl:'https://inventory.example/',transport:inv});
  assert.equal((await match(input)).result.decision,'reuse');
  mode='candidate';assert.equal((await match(input)).result.decision,'candidate');
  mode='new';assert.equal((await match(input)).result.decision,'new');
  const classified=await match({...input,category:'resistor.smd'});
  assert.equal(classified.result.decision,'new');assert.equal(classified.categoryId,null);assert.equal(classified.categoryStatus,'unavailable');
  mode='failed';await assert.rejects(match(input),e=>e.code==='UPSTREAM_PERMISSION_DENIED');
  assert.equal((await match({name:'Fixture'})).result.decision,'insufficient');
});
