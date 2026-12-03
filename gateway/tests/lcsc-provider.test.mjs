import test from 'node:test';
import assert from 'node:assert/strict';
import {createLcscProvider,createLcscTransport,createLcscPublicProvider,createLcscPublicTransport,fetchLcscImage,lcscSignature,LcscError} from '../src/lcsc-provider.mjs';
import {handleLcscRequest} from '../src/lcsc-routes.mjs';

const connection={baseUrl:'https://ips.lcsc.com/rest/wmsc2agent/',apiKey:'synthetic-lcsc-key',apiSecret:'synthetic-lcsc-secret'};
const envelope=result=>({success:true,code:200,message:'',result});

test('LCSC SHA-1 signature matches the documented canonical input',()=>{
  assert.equal(lcscSignature({
    apiKey:'7dc6035da7874b5b9bc245bd28017290',
    apiSecret:'eiru73y343r36fdi',
    nonce:'63yeike7dy6c2kjd',
    timestamp:'1524662065'
  }),'2de80a3a38e9d567326bd5f53599da1c4fba3aa6');
});

test('keyword search uses only the documented signed HTTPS read endpoint and returns normalized candidates',async()=>{
  const calls=[];
  const provider=createLcscProvider(connection,{
    now:()=>1524662065000,nonce:()=>'63yeike7dy6c2kjd',
    transport:async(path,query)=>{
      calls.push({path,query});
      return {ok:true,status:200,json:async()=>envelope({dataList:[{
        productCode:'C123456',productModel:'ABC-123',brandNameEn:'Fixture Maker',
        productNameEn:'Fixture capacitor',encapStandard:'0603',
        productImageUrlBig:'https://assets.lcsc.com/images/lcsc/900x900/fixture.jpg',
        pdfUrl:'https://datasheet.lcsc.com/datasheet/pdf/fixture.pdf'
      }]})};
    }
  });
  const rows=await provider.search('ABC-123');
  assert.equal(calls.length,1);
  assert.equal(calls[0].path,'search/product');
  assert.deepEqual({
    keyword:calls[0].query.keyword,current_page:calls[0].query.current_page,
    page_size:calls[0].query.page_size,is_available:calls[0].query.is_available,
    is_pre_sale:calls[0].query.is_pre_sale,match_type:calls[0].query.match_type
  },{keyword:'ABC-123',current_page:'1',page_size:'30',is_available:'false',is_pre_sale:'false',match_type:'exact'});
  assert.equal(calls[0].query.signature,'693909e68002289672c4ab213dcf9f6e293ed54f');
  assert.equal(calls[0].query.key,connection.apiKey);
  assert.equal(JSON.stringify(calls[0].query).includes(connection.apiSecret),false);
  assert.deepEqual(rows,[{
    productNumber:'C123456',name:'Fixture capacitor',mpn:'ABC-123',manufacturer:'Fixture Maker',
    package:'0603',description:null,productUrl:'https://www.lcsc.com/search?q=C123456&type=1',
    imageUrl:'https://assets.lcsc.com/images/lcsc/900x900/fixture.jpg',
    datasheetUrl:'https://datasheet.lcsc.com/datasheet/pdf/fixture.pdf'
  }]);
});

test('product detail uses the exact product code path and checks returned identity',async()=>{
  const calls=[];
  const provider=createLcscProvider(connection,{transport:async(path,query)=>{
    calls.push({path,query});
    return {ok:true,status:200,json:async()=>envelope({productCode:'C987654',productModel:'FIX-987',brandNameEn:'Fixture Brand',pdfLinkUrl:'https://maker.example/datasheet.pdf'})};
  }});
  const result=await provider.product('C987654');
  assert.equal(calls[0].path,'product/info/C987654');
  assert.equal(calls[0].query.product_number,'C987654');
  assert.equal(result.productNumber,'C987654');
  assert.equal(result.datasheetUrl,'https://maker.example/datasheet.pdf');
  await assert.rejects(provider.product('C987655'),e=>e instanceof LcscError&&e.code==='LCSC_RESPONSE_INVALID');
});

test('search result count and response shapes are bounded and validated',async()=>{
  let result=envelope({dataList:Array.from({length:35},(_,i)=>({productCode:'C'+String(10000+i),productModel:'M'+i}))});
  const provider=createLcscProvider(connection,{transport:async()=>({ok:true,status:200,json:async()=>result})});
  assert.equal((await provider.search('fixture')).length,30);
  result=envelope({unexpected:'shape'});
  await assert.rejects(provider.search('fixture'),e=>e.code==='LCSC_RESPONSE_INVALID');
  await assert.rejects(provider.search(''),e=>e.code==='LCSC_QUERY_INVALID');
  await assert.rejects(provider.search('x'.repeat(501)),e=>e.code==='LCSC_QUERY_INVALID');
});

test('official authorization, quota, upstream and malformed-response errors remain distinct',async()=>{
  for(const [payload,code,status] of [
    [{success:false,code:5003},'LCSC_AUTH_FAILED',403],
    [{success:false,code:4005},'LCSC_AUTH_FAILED',403],
    [{success:false,code:430},'LCSC_RATE_LIMITED',429],
    [{success:false,code:5001},'LCSC_UNAVAILABLE',502]
  ]){
    const provider=createLcscProvider(connection,{transport:async()=>({ok:true,status:200,json:async()=>payload})});
    await assert.rejects(provider.search('fixture'),e=>e.code===code&&e.status===status,`LCSC error envelope ${payload.code} must map to ${code}/${status}`);
  }
  const bad=createLcscProvider(connection,{transport:async()=>({ok:false,status:403,json:async()=>({})})});
  await assert.rejects(bad.search('fixture'),e=>e.code==='LCSC_AUTH_FAILED'&&e.status===403);
});

test('provider rejects invalid configuration and fixed-host transport rejects private DNS answers before connecting',async()=>{
  assert.throws(()=>createLcscProvider({...connection,baseUrl:'https://attacker.example/'}),e=>e.code==='LCSC_CONFIGURATION_INVALID');
  assert.throws(()=>createLcscProvider({...connection,apiSecret:''}),e=>e.code==='LCSC_CONFIGURATION_INVALID');
  const transport=createLcscTransport({resolve:async()=>[{address:'127.0.0.1',family:4}]});
  await assert.rejects(transport('search/product',{keyword:'fixture'},undefined),e=>e.code==='LCSC_DESTINATION_REJECTED');
  const dnsFailure=createLcscTransport({resolve:async()=>{throw Error('private diagnostic')}});
  await assert.rejects(dnsFailure('search/product',{keyword:'fixture'},undefined),e=>e.code==='LCSC_NETWORK'&&!e.message.includes('private diagnostic'));
});

test('fixed-host LCSC DNS resolution is included in timeout and cancellation',async()=>{
  const stalled=createLcscTransport({resolve:()=>new Promise(resolve=>setTimeout(()=>resolve([{address:'1.1.1.1',family:4}]),250)),timeoutMs:100});
  await assert.rejects(stalled('search/product',{keyword:'fixture'}),e=>e.code==='LCSC_TIMEOUT'&&e.status===504);
  const controller=new AbortController();
  const pending=stalled('search/product',{keyword:'fixture'},controller.signal);
  controller.abort();
  await assert.rejects(pending,e=>e.code==='LCSC_CANCELLED'&&e.status===499);
});

test('public keyless LCSC provider searches C-codes, exact matches, detail redirects and rejects private DNS',async()=>{
  const seen=[];
  const row={productCode:'C38808',productModel:'25121WJ0221T4E',brandNameEn:'UNI-ROYAL',encapStandard:'2512',productIntroEn:'220Ω 1W Resistor',pdfUrl:'https://datasheet.lcsc.com/fixture.pdf',productImageUrlBig:'https://assets.lcsc.com/fixture.jpg'};
  const p=createLcscPublicProvider({transport:async(path,init)=>{
    seen.push({path,method:init.method,query:init.query,body:init.body});
    if(path==='product/detail')return {ok:true,status:200,json:async()=>({code:200,ok:true,result:row})};
    const kw=JSON.parse(init.body).keyword;
    if(kw==='TIP1')return {ok:true,status:200,json:async()=>({code:200,ok:true,result:{isToDetail:true,tipProductDetailUrlVO:{productCode:'C38808'}}})};
    if(kw==='EMPTY')return {ok:true,status:200,json:async()=>({code:200,ok:true,result:{exactMatchResult:null,productSearchResultVO:null}})};
    return {ok:true,status:200,json:async()=>({code:200,ok:true,result:{exactMatchResult:[row]}})};
  }});
  const byCode=await p.search('c38808');
  assert.equal(byCode.length,1);assert.equal(byCode[0].productNumber,'C38808');assert.equal(byCode[0].mpn,'25121WJ0221T4E');
  const byMpn=await p.search('25121WJ0221T4E');
  assert.equal(byMpn[0].package,'2512');
  const byTip=await p.search('TIP1');
  assert.equal(byTip[0].productNumber,'C38808');
  assert.deepEqual(await p.search('EMPTY'),[]);
  assert.deepEqual(await p.test(),{provider:'lcsc',verified:'lcsc-public',writeEnabled:false});
  for(const blocked of ['127.0.0.1','169.254.169.254','192.168.1.1']){
    const pubTransport=createLcscPublicTransport({resolve:async()=>[{address:blocked,family:4}]});
    await assert.rejects(pubTransport('product/detail',{method:'GET',query:{productCode:'C38808'}}),e=>e.code==='LCSC_DESTINATION_REJECTED');
  }
  const pubTransport=createLcscPublicTransport({resolve:async()=>[{address:'198.18.1.1',family:4}]});
  await assert.rejects(pubTransport('unexpected',{method:'GET'}),e=>e.code==='LCSC_PATH_REJECTED');
});

test('public LCSC normalizer prioritizes item.szlcsc.com via productId and keeps Chinese paramVOList',async()=>{
  const row={
    productId:39791,productCode:'C38808',productModel:'25121WJ0221T4E',brandNameEn:'UNI-ROYAL',
    encapStandard:'2512',catalogName:'Chip Resistor - Surface Mount',
    parentCatalogList:[{catalogNameEn:'Passives'},{catalogNameEn:'Resistors'}],
    paramVOList:[
      {paramName:'功率',paramNameEn:'Power(Watts)',paramValue:'1W',isMain:false},
      {paramName:'电阻类型',paramNameEn:'Type',paramValue:'厚膜电阻',isMain:true},
      {paramName:'阻值',paramNameEn:'Resistance',paramValue:'-',isMain:true}
    ]
  };
  const p=createLcscPublicProvider({transport:async()=>({ok:true,status:200,json:async()=>({code:200,ok:true,result:row})})});
  const detail=await p.product('C38808');
  assert.equal(detail.cnProductUrl,'https://item.szlcsc.com/39791.html');
  assert.equal(detail.productUrl,'https://item.szlcsc.com/39791.html');
  assert.deepEqual(detail.parentCatalogs,['Passives','Resistors']);
  assert.deepEqual(detail.parameters,[
    {name:'电阻类型',nameEn:'Type',value:'厚膜电阻',isMain:true},
    {name:'功率',nameEn:'Power(Watts)',value:'1W',isMain:false}
  ]);
});

test('fetchLcscImage and /api/v1/suppliers/lcsc/image reject non-allowlisted hosts, private DNS, and unauthenticated callers',async()=>{
  await assert.rejects(fetchLcscImage('https://evil.example/a.jpg'),e=>e.code==='LCSC_IMAGE_REJECTED'&&e.status===400);
  await assert.rejects(fetchLcscImage('http://assets.lcsc.com/a.jpg'),e=>e.code==='LCSC_IMAGE_REJECTED'&&e.status===400);
  await assert.rejects(fetchLcscImage('https://assets.lcsc.com/a.jpg',{resolve:async()=>[{address:'127.0.0.1',family:4}]}),e=>e.code==='LCSC_DESTINATION_REJECTED');

  const store={connection:()=>null,reserveLcscRequest:()=>true};
  const authFail=()=>{const e=new Error('Auth');e.status=401;e.code='AUTH_REQUIRED';throw e};
  const captured=[];
  const makeRes=()=>{const res={destroyed:false,headersSent:false,once:()=>{},off:()=>{},writeHead:(status,headers)=>{res.status=status;res.headers=headers;res.headersSent=true},end:b=>{res.body=b;captured.push(res)}};return res};

  const r401=makeRes();
  await handleLcscRequest({method:'GET',headers:{}},r401,{url:new URL('https://gw.local/api/v1/suppliers/lcsc/image?url=https%3A%2F%2Fassets.lcsc.com%2Fx.jpg'),store,requireSession:authFail,readJson:async()=>({}),send:(res,s,b)=>{res.writeHead(s,{});res.end(JSON.stringify(b))},requestId:'r1'});
  assert.equal(r401.status,401);

  const r200=makeRes();
  await handleLcscRequest({method:'GET',headers:{}},r200,{url:new URL('https://gw.local/api/v1/suppliers/lcsc/image?url=https%3A%2F%2Fassets.lcsc.com%2Fx.jpg'),store,requireSession:()=>{},readJson:async()=>({}),send:(res,s,b)=>{res.writeHead(s,{});res.end(JSON.stringify(b))},requestId:'r2',imageFetcher:async()=>({contentType:'image/jpeg',body:Buffer.from([0xff,0xd8,0xff])})});
  assert.equal(r200.status,200);
  assert.equal(r200.headers['Content-Type'],'image/jpeg');
  assert.equal(r200.headers['Cross-Origin-Resource-Policy'],'same-origin');
  assert.deepEqual(r200.body,Buffer.from([0xff,0xd8,0xff]));
});
