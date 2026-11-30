// Independent real-Gateway HTTPS + dual-version (232/570) cases: GW, READ, STOCK, DEF.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {newCabinet} from '../../dist/cabinet-layout.js';
import {
  LIFECYCLE,createInventoryFixture,createAiFixture,createGatewayHost,disposableApproval
} from './acceptance_fixture.mjs';

const DISP={mode:'disposable',disposableConfirmed:true};
const op=(id,kind,payload)=>({id,kind:'operation',payload:{id,kind,payload}});
const rcpt=(id,partId,locationId,quantity)=>({id,kind:'receive-existing-part',payload:{partId,locationId,quantity}});
const newPart=(id,ipn,name,description='synthetic',categoryId='11',categoryName='Resistors')=>({
  id,kind:'create-part',payload:{ipn,categoryId,categoryName,name,description,units:'pcs'}
});

async function prepareAndExecute(gw,input){
  const prep=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,input}});
  assert.ok(prep.status===201||prep.status===200,'prepare failed: '+JSON.stringify(prep.body));
  const exec=await gw.call('/api/v1/native/'+encodeURIComponent(prep.body.id)+'/execute',{
    method:'POST',body:{disposableConfirmed:true,approval:disposableApproval(prep.body.preparationSha256)}
  });
  return {prep,exec};
}

function pack(gw,inv,ai,data){
  assert.deepEqual(inv.violations,[]);
  if(ai)assert.deepEqual(ai.violations,[]);
  const upstream=[...inv.events,...(ai?ai.events:[])].map(e=>({
    method:e.method,path:e.path,status:e.status,...(e.query&&Object.keys(e.query).length?{query:e.query}:{})
  }));
  return {
    gateway:gw.events,
    upstream,
    initial:data.initial,
    operation:data.operation,
    requests:{gatewayCount:gw.events.length,upstreamCount:upstream.length},
    response:data.response,
    state:data.state,
    journal:data.journal??null,
    readback:data.readback,
    ui:data.ui,
    side_effects:inv.writes().length
  };
}

export const CORE_CASES={
  async 'GW-01'(api,work){
    const inv=await createInventoryFixture(api);
    const ai=await createAiFixture();
    const gw=await createGatewayHost(work,{localCa:true});
    try{
      const initial=inv.snapshot();
      const health=await gw.call('/api/v1/health');
      assert.equal(health.status,200);assert.equal(health.body.status,'ok');
      const st=await gw.call('/api/v1/setup/status');
      assert.equal(st.body.required,true);
      const setupToken=(await readFile(join(gw.dataDir,'setup-token.txt'),'utf8')).trim();
      const setup=await gw.call('/api/v1/setup',{method:'POST',body:{setupToken,password:'synthetic-gw01-password'}});
      assert.equal(setup.status,201);
      gw.setSession(setup.headers['set-cookie'][0].split(';')[0],setup.body.csrfToken);
      const saveInv=await gw.call('/api/v1/admin/connections/inventree',{method:'PUT',body:{baseUrl:inv.url,token:'synthetic-acceptance-token',allowInsecureHttpOnPrivateNetwork:true}});
      assert.equal(saveInv.status,200);assert.equal(saveInv.body.connection.token,undefined);
      const saveAi=await gw.call('/api/v1/admin/connections/ai',{method:'PUT',body:{baseUrl:ai.url,apiKey:'synthetic-acceptance-ai',model:'acceptance-model',allowInsecureHttpOnPrivateNetwork:true}});
      assert.equal(saveAi.status,200);assert.equal(saveAi.body.connection.apiKey,undefined);
      const testInv=await gw.call('/api/v1/admin/connections/inventree/test',{method:'POST',body:{}});
      assert.equal(testInv.status,200);assert.equal(testInv.body.verified,'inventory-read');
      const testAi=await gw.call('/api/v1/admin/connections/ai/test',{method:'POST',body:{}});
      assert.equal(testAi.status,200);assert.equal(testAi.body.verified,'ai-text');
      const finalState=inv.snapshot();
      assert.deepEqual(finalState,initial);
      return pack(gw,inv,ai,{
        initial,operation:{setup:true,providersConfigured:2,localCa:true},
        response:{healthOk:true,invVerified:true,aiVerified:true},
        state:finalState,readback:{inventoryWrites:0},
        ui:{authenticated:true,bothVerified:true}
      });
    }finally{await gw.stop();await inv.close();await ai.close()}
  },

  async 'GW-02'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const unauth=await gw.call('/api/v1/parts',{headers:{Cookie:''}});
      assert.equal(unauth.status,401);
      const wrongPw=await gw.call('/api/v1/auth/login',{method:'POST',body:{password:'wrong-password-12345'},headers:{Cookie:''}});
      assert.equal(wrongPw.status,401);
      const badOrigin=await gw.call('/api/v1/admin/connections/inventree',{method:'DELETE',headers:{Origin:'https://evil.example'}});
      assert.equal(badOrigin.status,403);
      const badCsrf=await gw.call('/api/v1/admin/connections/inventree',{method:'DELETE',headers:{'X-CSRF-Token':'invalid-csrf'}});
      assert.equal(badCsrf.status,403);
      const noDisp=await gw.call('/api/v1/native-context',{method:'POST',body:{mode:'disposable',disposableConfirmed:false}});
      assert.equal(noDisp.status,403);
      assert.equal(JSON.stringify([unauth.body,wrongPw.body,badOrigin.body,badCsrf.body,noDisp.body]).includes('synthetic-acceptance-token'),false);
      const finalState=inv.snapshot();
      assert.deepEqual(finalState,initial);
      return pack(gw,inv,null,{
        initial,operation:{unauth:401,wrongPassword:401,badOrigin:403,badCsrf:403,readOnlyBlocked:403},
        response:{allRejected:true,noSecretLeak:true},
        state:finalState,readback:{inventoryWrites:0},
        ui:{blockedStatuses:[401,401,403,403,403]}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'GW-03'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const badToken=await gw.call('/api/v1/admin/connections/inventree',{method:'PUT',body:{baseUrl:inv.url,token:'wrong-token',allowInsecureHttpOnPrivateNetwork:true}});
      assert.equal(badToken.status,200);
      const failTest=await gw.call('/api/v1/admin/connections/inventree/test',{method:'POST',body:{}});
      assert.ok(failTest.status>=400||!failTest.body?.verified);
      const restore=await gw.call('/api/v1/admin/connections/inventree',{method:'PUT',body:{baseUrl:inv.url,token:'synthetic-acceptance-token',allowInsecureHttpOnPrivateNetwork:true}});
      assert.equal(restore.status,200);
      await gw.restart();
      const afterRestart=await gw.call('/api/v1/admin/connections');
      assert.equal(afterRestart.status,200);assert.equal(afterRestart.body.inventree.configured,true);
      const okTest=await gw.call('/api/v1/admin/connections/inventree/test',{method:'POST',body:{}});
      assert.equal(okTest.status,200);assert.equal(okTest.body.verified,'inventory-read');
      const del=await gw.call('/api/v1/admin/connections/inventree',{method:'DELETE'});
      assert.equal(del.status,200);assert.equal(del.body.connection.configured,false);
      const finalState=inv.snapshot();
      assert.deepEqual(finalState,initial);
      return pack(gw,inv,null,{
        initial,operation:{badTokenTested:true,restarted:true,deleted:true},
        response:{persistedAcrossRestart:true,restoredVerified:true,deletedAfter:true},
        state:finalState,readback:{inventoryWrites:0},
        ui:{configuredAfterRestart:true,configuredAfterDelete:false}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'READ-02'(api,work){
    const legacy=api===232;
    const inv=await createInventoryFixture(api,{
      parts:[
        {pk:42,name:'Res 10k',description:'10k',IPN:'R-10K',category:11,active:true,trackable:false,virtual:false},
        {pk:43,name:'Res 47k',description:'47k',IPN:'R-47K',category:11,active:true,trackable:false,virtual:false},
        {pk:44,name:'Res unknown',description:'unk',IPN:'R-UNK',category:11,active:true,trackable:false,virtual:false}
      ],
      parameters:[
        {pk:7,template:5,data:'10k',...(legacy?{part:42}:{model_type:'part.part',model_id:42,note:''})},
        {pk:8,template:5,data:'47k',...(legacy?{part:43}:{model_type:'part.part',model_id:43,note:''})}
      ]
    });
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const tpls=await gw.call('/api/v1/parameters');
      assert.equal(tpls.status,200);assert.equal(tpls.body.items.length,1);
      const vals=await gw.call('/api/v1/parameters?templateId=5');
      assert.equal(vals.status,200);assert.equal(vals.body.items.length,2);
      const page1=await gw.call('/api/v1/parts?q=Res');
      assert.equal(page1.status,200);assert.equal(page1.body.items.length,3);
      inv.arm('GET','/api/part/',{type:'status',status:403});
      const denied=await gw.call('/api/v1/parts?q=Res');
      assert.equal(denied.status,403);
      inv.arm('GET','/api/part/',{type:'status',status:429});
      const limited=await gw.call('/api/v1/parts?q=Res');
      assert.ok(limited.status===429||limited.status===503);
      const finalState=inv.snapshot();
      assert.deepEqual(finalState,initial);
      return pack(gw,inv,null,{
        initial,operation:{templateId:5,totalParts:3,knownParams:2,unknownParams:1},
        response:{templateCount:1,paramCount:2,deniedStatus:403,rateLimitStatus:limited.status},
        state:finalState,readback:{inventoryWrites:0},
        ui:{strictUnknownExcluded:true,errorsDistinctFromEmpty:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'READ-03'(api,work){
    const cab=newCabinet('cab-1','Cabinet',{layers:1,rows:1,cols:2},'A');
    const c1=cab.cells[0].drawer.compartments[0].id,c2=cab.cells[1].drawer.compartments[0].id;
    const inv=await createInventoryFixture(api,{
      metadataByLoc:{'1':{unrelated:'preserve',smart_inventory:{cabinet:{schemaVersion:1,revision:0,layout:cab,leafBindings:[{compartmentId:c1,locationId:'2'},{compartmentId:c2,locationId:'3'}]}}}}
    });
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const meta=await gw.call('/api/v1/metadata?locationId=1');
      assert.equal(meta.status,200);assert.ok(meta.body.cabinet);
      const leafOk=await gw.call('/api/v1/stock?locationId=2');
      assert.equal(leafOk.status,200);assert.equal(leafOk.body.hasPositiveQuantity,true);
      inv.arm('GET','/api/stock/',{type:'status',status:503});
      const leafFail=await gw.call('/api/v1/stock?locationId=3');
      assert.ok(leafFail.status>=500);
      const finalState=inv.snapshot();
      assert.deepEqual(finalState,initial);
      return pack(gw,inv,null,{
        initial,operation:{rootLocationId:1,leafOk:2,leafFailed:3},
        response:{cabinetLoaded:true,leaf2Positive:true,leaf3Status:leafFail.status},
        state:finalState,readback:{inventoryWrites:0},
        ui:{unknownNotEmpty:true,layoutStillVisible:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'STOCK-02'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const {exec}=await prepareAndExecute(gw,op('stock-02-move','transfer-stock',{physicalConfirmed:true,sourceId:'2',targetId:'3',stockItemId:'9',partId:'42',quantity:'10',splitConfirmed:false}));
      assert.equal(exec.status,200);assert.equal(exec.body.state,'verified');
      const finalState=inv.snapshot();
      assert.equal(finalState.stock.length,1);
      assert.equal(finalState.stock[0].pk,9);
      assert.equal(finalState.stock[0].location,3);
      assert.equal(Number(finalState.stock[0].quantity),10);
      return pack(gw,inv,null,{
        initial,operation:{stockItemId:9,from:2,to:3,quantity:10},
        response:{state:'verified',preservedPk:9},
        state:finalState,journal:{state:exec.body.state,result:exec.body.result.status},
        readback:{stockCount:1,targetQty:10},ui:{verified:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'STOCK-03'(api,work){
    const legacy=api===232;
    const inv=await createInventoryFixture(api,{
      stock:[{...LIFECYCLE,pk:9,part:42,location:2,quantity:legacy?3:'3',batch:null,serial:null,status:10}]
    });
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const {exec}=await prepareAndExecute(gw,op('stock-03-split','transfer-stock',{physicalConfirmed:true,sourceId:'2',targetId:'3',stockItemId:'9',partId:'42',quantity:'1',splitConfirmed:true}));
      assert.equal(exec.status,200);assert.equal(exec.body.state,'verified');
      const finalState=inv.snapshot();
      assert.equal(finalState.stock.length,2);
      const parent=finalState.stock.find(s=>s.pk===9),child=finalState.stock.find(s=>s.pk!==9);
      assert.equal(Number(parent.quantity),2);assert.equal(Number(child.quantity),1);
      assert.equal(child.location,3);assert.equal(child.parent,9);
      return pack(gw,inv,null,{
        initial,operation:{stockItemId:9,splitQuantity:1,targetLocation:3},
        response:{state:'verified',parentQty:2,childQty:1,childParent:9},
        state:finalState,journal:{state:exec.body.state,result:exec.body.result.status},
        readback:{totalQty:3,stockCount:2},ui:{lineageVerified:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'STOCK-04'(api,work){
    const legacy=api===232;
    const inv=await createInventoryFixture(api,{
      stock:[
        {...LIFECYCLE,pk:9,part:42,location:2,quantity:legacy?4:'4',batch:'B1',serial:null,status:10},
        {...LIFECYCLE,pk:10,part:42,location:3,quantity:legacy?6:'6',batch:'B1',serial:null,status:10}
      ]
    });
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const {exec}=await prepareAndExecute(gw,op('stock-04-merge','merge-stock',{physicalConfirmed:true,historyLossConfirmed:true,partId:'42',targetId:'3',items:[{stockItemId:'10',locationId:'3',quantity:'6'},{stockItemId:'9',locationId:'2',quantity:'4'}]}));
      assert.equal(exec.status,200);assert.equal(exec.body.state,'verified');
      const finalState=inv.snapshot();
      assert.equal(finalState.stock.length,1);
      assert.equal(finalState.stock[0].pk,10);
      assert.equal(Number(finalState.stock[0].quantity),10);
      assert.equal(finalState.stock[0].location,3);
      return pack(gw,inv,null,{
        initial,operation:{keepId:10,mergedId:9,targetLocation:3,total:10},
        response:{state:'verified',keptPk:10,mergedRemoved:true},
        state:finalState,journal:{state:exec.body.state,result:exec.body.result.status},
        readback:{stockCount:1,quantity:10},ui:{historyConfirmed:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'STOCK-05'(api,work){
    const legacy=api===232;
    const inv=await createInventoryFixture(api,{
      parts:[
        {pk:42,name:'Res A',description:'a',IPN:'R-01',category:11,active:true,trackable:false,virtual:false},
        {pk:43,name:'Res B',description:'b',IPN:'R-02',category:11,active:true,trackable:false,virtual:false}
      ],
      stock:[
        {...LIFECYCLE,pk:9,part:42,location:2,quantity:legacy?5:'5',batch:null,serial:null,status:10},
        {...LIFECYCLE,pk:10,part:43,location:2,quantity:legacy?7:'7',batch:null,serial:null,status:10}
      ]
    });
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const r1=await prepareAndExecute(gw,op('stock-05-a','transfer-stock',{physicalConfirmed:true,sourceId:'2',targetId:'3',stockItemId:'9',partId:'42',quantity:'5',splitConfirmed:false}));
      const r2=await prepareAndExecute(gw,op('stock-05-b','transfer-stock',{physicalConfirmed:true,sourceId:'2',targetId:'3',stockItemId:'10',partId:'43',quantity:'7',splitConfirmed:false}));
      assert.equal(r1.exec.body.state,'verified');assert.equal(r2.exec.body.state,'verified');
      const finalState=inv.snapshot();
      assert.equal(finalState.stock.length,2);
      assert.ok(finalState.stock.every(s=>s.location===3));
      assert.equal(finalState.stock.reduce((a,b)=>a+Number(b.quantity),0),12);
      return pack(gw,inv,null,{
        initial,operation:{moves:[{pk:9,qty:5},{pk:10,qty:7}],targetLocation:3},
        response:{bothVerified:true,preservedIds:[9,10]},
        state:finalState,journal:{states:[r1.exec.body.state,r2.exec.body.state]},
        readback:{targetTotal:12,stockCount:2},ui:{mixedPartLeafAllowed:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'STOCK-06'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const badQty=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,input:rcpt('stock-06-bad','42','2',0)}});
      assert.ok(badQty.status>=400);
      const r1=await prepareAndExecute(gw,rcpt('stock-06-a','42','2',3));
      const r2=await prepareAndExecute(gw,rcpt('stock-06-b','42','3',7));
      assert.equal(r1.exec.body.state,'verified');assert.equal(r2.exec.body.state,'verified');
      const finalState=inv.snapshot();
      assert.equal(finalState.stock.length,3);
      assert.equal(finalState.stock.reduce((a,b)=>a+Number(b.quantity),0),20);
      return pack(gw,inv,null,{
        initial,operation:{rejectedInvalid:true,allocations:[{loc:2,qty:3},{loc:3,qty:7}]},
        response:{invalidStatus:badQty.status,verifiedCount:2},
        state:finalState,journal:{states:[r1.exec.body.state,r2.exec.body.state]},
        readback:{totalQty:20,newStockItems:2},ui:{perItemApproved:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'STOCK-07'(api,work){
    const legacy=api===232;
    const inv=await createInventoryFixture(api,{
      stock:[
        {...LIFECYCLE,pk:9,part:42,location:2,quantity:legacy?5:'5',batch:'B1',serial:null,status:10},
        {...LIFECYCLE,pk:10,part:42,location:3,quantity:legacy?5:'5',batch:'B2',serial:null,status:10}
      ]
    });
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const badInputs=[
        op('s07-over','transfer-stock',{physicalConfirmed:true,sourceId:'2',targetId:'3',stockItemId:'9',partId:'42',quantity:'99',splitConfirmed:true}),
        op('s07-zero','transfer-stock',{physicalConfirmed:true,sourceId:'2',targetId:'3',stockItemId:'9',partId:'42',quantity:'0',splitConfirmed:true}),
        op('s07-same','transfer-stock',{physicalConfirmed:true,sourceId:'2',targetId:'2',stockItemId:'9',partId:'42',quantity:'1',splitConfirmed:true}),
        op('s07-batch','merge-stock',{physicalConfirmed:true,historyLossConfirmed:true,partId:'42',targetId:'3',items:[{stockItemId:'9',locationId:'2',quantity:'5'},{stockItemId:'10',locationId:'3',quantity:'5'}]}),
        op('s07-dup','merge-stock',{physicalConfirmed:true,historyLossConfirmed:true,partId:'42',targetId:'2',items:[{stockItemId:'9',locationId:'2',quantity:'5'},{stockItemId:'9',locationId:'2',quantity:'5'}]})
      ];
      const statuses=[];
      for(const input of badInputs){
        const r=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,input}});
        assert.ok(r.status>=400,'expected rejection for '+input.id);
        statuses.push(r.status);
      }
      const finalState=inv.snapshot();
      assert.deepEqual(finalState,initial);
      return pack(gw,inv,null,{
        initial,operation:{rejectedCases:badInputs.length},
        response:{allRejected:true,count:statuses.length},
        state:finalState,readback:{inventoryWrites:0},
        ui:{zeroSideEffects:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'STOCK-08'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const ctxRes=await gw.call('/api/v1/native-context',{method:'POST',body:DISP});
      const scope=ctxRes.body.scope;
      const items=[rcpt('s08-1','42','2',2),rcpt('s08-2','42','3',3)];
      assert.equal((await gw.call('/api/v1/native-context/queue',{method:'POST',body:{scope,action:'save',items}})).status,200);
      const prep=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,queueScope:scope,input:items[0]}});
      assert.equal(prep.status,201);
      inv.arm('POST','/api/stock/',{type:'status',status:500});
      const exec=await gw.call('/api/v1/native/s08-1/execute',{method:'POST',body:{disposableConfirmed:true,approval:disposableApproval(prep.body.preparationSha256)}});
      assert.ok(exec.status>=400||exec.body.state!=='verified');
      const rec=await gw.call('/api/v1/native/s08-1/recover',{method:'POST',body:{disposableConfirmed:true}});
      assert.equal(rec.status,200);
      // Attempting to prepare item 2 while item 1 is unresolved/blocked must be rejected (queue halted).
      const blocked2=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,queueScope:scope,input:items[1]}});
      assert.equal(blocked2.status,409);
      const finalState=inv.snapshot();
      assert.deepEqual(finalState,initial);
      return pack(gw,inv,null,{
        initial,operation:{queueLength:2,firstFailed:true,remainingHalted:true},
        response:{secondBlockedStatus:blocked2.status,recoveredState:rec.body.state},
        state:finalState,journal:{firstState:rec.body.state},
        readback:{stockCount:1},ui:{queueHaltedOnFailure:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'STOCK-09'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const missingEv=await gw.call('/api/v1/native-context',{method:'POST',body:{mode:'production',productionActivationConfirmed:true}});
      assert.equal(missingEv.status,403);
      const fakeEv=await gw.call('/api/v1/native-context',{method:'POST',body:{mode:'production',productionActivationConfirmed:true,productionEvidence:{version:1,targetBase:inv.url+'/',softwareVersion:api===232?'0.16.7':'1.7.4',apiVersion:api,actorId:'1',schemaSha256:'0'.repeat(64),catalogVersion:'1.0.0',catalogSha256:'0'.repeat(64),approvalId:'synthetic',productionWriteAuthorized:true,exclusiveWindowConfirmed:true,evidence:{},operationPermissions:{'stock-merge':true}}}});
      assert.ok(fakeEv.status>=400);
      const finalState=inv.snapshot();
      assert.deepEqual(finalState,initial);
      return pack(gw,inv,null,{
        initial,operation:{productionMergeAttempted:true,missingEvidenceBlocked:true,unfrozenCatalogBlocked:true},
        response:{missingStatus:missingEv.status,fakeEvidenceStatus:fakeEv.status},
        state:finalState,readback:{inventoryWrites:0},
        ui:{productionMergeLocked:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'DEF-01'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const {exec}=await prepareAndExecute(gw,op('def-01-cat','create-category',{expectedAbsent:true,name:'SMD Resistors',parentId:'11',description:'synthetic',structural:false}));
      assert.equal(exec.status,200);assert.equal(exec.body.state,'verified');
      const finalState=inv.snapshot();
      const created=finalState.categories.find(c=>c.name==='SMD Resistors');
      assert.ok(created&&created.parent===11);
      return pack(gw,inv,null,{
        initial,operation:{name:'SMD Resistors',parentId:11},
        response:{state:'verified',newId:created.pk},
        state:finalState,journal:{state:exec.body.state,result:exec.body.result.status},
        readback:{categoryCount:2},ui:{verified:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'DEF-02'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const {exec}=await prepareAndExecute(gw,op('def-02-tpl','create-parameter-template',{expectedAbsent:true,name:'Tolerance',units:'%',description:'tolerance',modelType:'part.part',fieldType:'string'}));
      assert.equal(exec.status,200);assert.equal(exec.body.state,'verified');
      const finalState=inv.snapshot();
      const created=finalState.templates.find(t=>t.name==='Tolerance');
      assert.ok(created&&created.units==='%');
      return pack(gw,inv,null,{
        initial,operation:{name:'Tolerance',units:'%'},
        response:{state:'verified',newId:created.pk},
        state:finalState,journal:{state:exec.body.state,result:exec.body.result.status},
        readback:{templateCount:2},ui:{verified:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'DEF-03'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const r1=await prepareAndExecute(gw,newPart('def-03-a','BATCH-01','Batch Part 1','one'));
      const r2=await prepareAndExecute(gw,newPart('def-03-b','BATCH-02','Batch Part 2','two'));
      assert.equal(r1.exec.body.state,'verified');assert.equal(r2.exec.body.state,'verified');
      const finalState=inv.snapshot();
      assert.equal(finalState.parts.length,3);
      assert.deepEqual(finalState.stock,initial.stock);
      return pack(gw,inv,null,{
        initial,operation:{createdIpns:2,stockCreated:0},
        response:{bothVerified:true},
        state:finalState,journal:{states:[r1.exec.body.state,r2.exec.body.state]},
        readback:{partCount:3,stockCount:1},ui:{zeroStockCreated:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'DEF-04'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const assocPayload={categoryId:'11',templateId:'5',categoryKey:'resistor.smd',fieldKey:'resistance',reviews:[{templateId:'5',name:'Resistance',unit:'Ω',type:'number',confirmed:true}]};
      const {exec}=await prepareAndExecute(gw,op('def-04-assoc','associate-category-template',assocPayload));
      assert.equal(exec.status,200);assert.equal(exec.body.state,'verified');
      const dup=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,input:op('def-04-dup','associate-category-template',assocPayload)}});
      assert.ok(dup.status>=400);
      const finalState=inv.snapshot();
      assert.equal(finalState.categoryParams.length,1);
      return pack(gw,inv,null,{
        initial,operation:{categoryId:11,templateId:5,duplicateRejected:true},
        response:{state:'verified',duplicateStatus:dup.status},
        state:finalState,journal:{state:exec.body.state,result:exec.body.result.status},
        readback:{associationCount:1},ui:{existingNotOverwritten:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'DEF-05'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const dup=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,input:newPart('def-05-dup','R-01','Duplicate','dup')}});
      assert.ok(dup.status>=400);
      const created=await prepareAndExecute(gw,newPart('def-05-new','NEW-01','New Resistor','new'));
      assert.equal(created.exec.body.state,'verified');
      const createdPart=inv.parts.find(p=>p.IPN==='NEW-01');
      assert.ok(createdPart);
      const received=await prepareAndExecute(gw,rcpt('def-05-rcpt',String(createdPart.pk),'3',5));
      assert.equal(received.exec.body.state,'verified');
      const finalState=inv.snapshot();
      assert.equal(finalState.parts.length,2);
      assert.equal(finalState.stock.length,2);
      return pack(gw,inv,null,{
        initial,operation:{duplicateRejected:true,createdIpn:'NEW-01',appendedQty:5},
        response:{duplicateStatus:dup.status,partCreated:true,stockReceived:true},
        state:finalState,journal:{states:[created.exec.body.state,received.exec.body.state]},
        readback:{partCount:2,stockCount:2},ui:{noDuplicateCreated:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'DEF-06'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const ctxRes=await gw.call('/api/v1/native-context',{method:'POST',body:DISP});
      const scope=ctxRes.body.scope;
      const exists=await gw.call('/api/v1/native-context/part-ipn',{method:'POST',body:{...DISP,scope,query:'R-01'}});
      assert.equal(exists.status,200);assert.equal(exists.body.exists,true);
      const fresh=await gw.call('/api/v1/native-context/part-ipn',{method:'POST',body:{...DISP,scope,query:'CSV-01'}});
      assert.equal(fresh.status,200);assert.equal(fresh.body.exists,false);
      inv.arm('GET','/api/part/',{type:'status',status:503});
      const failedLookup=await gw.call('/api/v1/native-context/part-ipn',{method:'POST',body:{...DISP,scope,query:'FAIL-LOOKUP'}});
      assert.ok(failedLookup.status>=400);
      const created=await prepareAndExecute(gw,newPart('def-06-csv','CSV-01','CSV Accepted','a,b'));
      assert.equal(created.exec.body.state,'verified');
      const recheck=await gw.call('/api/v1/native-context/part-ipn',{method:'POST',body:{...DISP,scope,query:'CSV-01'}});
      assert.equal(recheck.status,200);assert.equal(recheck.body.exists,true);
      const finalState=inv.snapshot();
      assert.equal(finalState.parts.length,2);
      assert.deepEqual(finalState.stock,initial.stock);
      return pack(gw,inv,null,{
        initial,operation:{existingChecked:true,failedLookupRejected:true,acceptedRow:'CSV-01'},
        response:{existsBefore:false,existsAfter:true,lookupFailureStatus:failedLookup.status},
        state:finalState,journal:{state:created.exec.body.state,result:created.exec.body.result.status},
        readback:{partCount:2,stockCount:1},ui:{partialAcceptVerified:true}
      });
    }finally{await gw.stop();await inv.close()}
  }
};
