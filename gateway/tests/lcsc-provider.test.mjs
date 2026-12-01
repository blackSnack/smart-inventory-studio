import test from 'node:test';
import assert from 'node:assert/strict';
import {createLcscProvider,createLcscTransport,lcscSignature,LcscError} from '../src/lcsc-provider.mjs';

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
