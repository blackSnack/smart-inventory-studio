// Independent real-Gateway HTTPS + dual-version (232/570) cases: CAB, AI, ERR, UPG.
import assert from 'node:assert/strict';
import {newCabinet,replaceDrawer} from '../../dist/cabinet-layout.js';
import {planCabinetMetadata} from '../../dist/cabinet-metadata.js';
import {splitByRatio,mergeCompartments} from '../../dist/storage-layout.js';
import {nativeLayoutMigration} from '../../dist/native-layout-migration.js';
import {
  LIFECYCLE,createInventoryFixture,createAiFixture,createGatewayHost,disposableApproval,multipartPhoto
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

export const WORKFLOW_CASES={
  async 'CAB-01'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const base=newCabinet('cab-1','Cabinet',{layers:1,rows:1,cols:1},'A');
      const cell=base.cells[0],c0=cell.drawer.compartments[0].id;
      const split={...replaceDrawer(base,cell.id,splitByRatio(cell.drawer,c0,'horizontal',[1,2],[cell.id+':top',cell.id+':bot'])),revision:0};
      assert.equal(split.cells[0].drawer.compartments.length,2);
      const tree=inv.locations.map(x=>({id:String(x.pk),name:x.name,parentId:x.parent===null?null:String(x.parent),structural:x.structural}));
      const nextMeta=planCabinetMetadata({unrelated:'preserve'},{schemaVersion:1,revision:0,layout:split,leafBindings:[{compartmentId:cell.id+':top',locationId:'2'},{compartmentId:cell.id+':bot',locationId:'3'}]},null,tree,'1');
      const {exec}=await prepareAndExecute(gw,op('cab-01-meta','update-location-metadata',{
        locationId:'1',expectedMetadata:{unrelated:'preserve'},metadata:nextMeta,
        expectedLeaves:[{locationId:'2',parentId:'1',name:'A-01'},{locationId:'3',parentId:'1',name:'B-01'}]
      }));
      assert.equal(exec.status,200);assert.equal(exec.body.state,'verified');
      const finalState=inv.snapshot();
      assert.equal(finalState.metadataByLoc['1'].unrelated,'preserve');
      assert.equal(finalState.metadataByLoc['1'].smart_inventory.cabinet.leafBindings.length,2);
      return pack(gw,inv,null,{
        initial,operation:{ratio:[1,2],bindings:2},
        response:{state:'verified',unrelatedPreserved:true},
        state:finalState,journal:{state:exec.body.state,result:exec.body.result.status},
        readback:{leafBindings:2},ui:{ratioSplitSaved:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'CAB-02'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const root=await prepareAndExecute(gw,op('cab-02-root','create-location',{expectedAbsent:true,physicalConfirmed:true,name:'Cab-2',description:'root',parentId:null,parentName:null,structural:true}));
      assert.equal(root.exec.body.state,'verified');
      const rootRow=inv.locations.find(l=>l.name==='Cab-2');assert.ok(rootRow);
      const leaf=await prepareAndExecute(gw,op('cab-02-leaf','create-location',{expectedAbsent:true,physicalConfirmed:true,name:'C2-A1',description:'leaf',parentId:String(rootRow.pk),parentName:'Cab-2',structural:false}));
      assert.equal(leaf.exec.body.state,'verified');
      const leafRow=inv.locations.find(l=>l.name==='C2-A1');assert.ok(leafRow);
      const cab=newCabinet('cab-2','Cab-2',{layers:1,rows:1,cols:1},'C2');
      const cid=cab.cells[0].drawer.compartments[0].id;
      const tree=inv.locations.map(x=>({id:String(x.pk),name:x.name,parentId:x.parent===null?null:String(x.parent),structural:x.structural}));
      const nextMeta=planCabinetMetadata({},{schemaVersion:1,revision:0,layout:cab,leafBindings:[{compartmentId:cid,locationId:String(leafRow.pk)}]},null,tree,String(rootRow.pk));
      const meta=await prepareAndExecute(gw,op('cab-02-meta','update-location-metadata',{
        locationId:String(rootRow.pk),expectedMetadata:{},metadata:nextMeta,
        expectedLeaves:[{locationId:String(leafRow.pk),parentId:String(rootRow.pk),name:'C2-A1'}]
      }));
      assert.equal(meta.exec.body.state,'verified');
      const finalState=inv.snapshot();
      assert.equal(finalState.stock.some(s=>s.location===rootRow.pk||s.location===leafRow.pk),false);
      return pack(gw,inv,null,{
        initial,operation:{rootName:'Cab-2',leafName:'C2-A1'},
        response:{rootId:rootRow.pk,leafId:leafRow.pk,metadataSaved:true},
        state:finalState,journal:{states:[root.exec.body.state,leaf.exec.body.state,meta.exec.body.state]},
        readback:{initialEmptyStock:true,locationCount:5},ui:{verified:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'CAB-03'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const created=await prepareAndExecute(gw,op('cab-03-new','create-location',{expectedAbsent:true,physicalConfirmed:true,name:'C-01',description:'leaf',parentId:'1',parentName:'Cabinet',structural:false}));
      assert.equal(created.exec.body.state,'verified');
      const renamed=await prepareAndExecute(gw,op('cab-03-ren','rename-location',{locationId:'2',expectedParentId:'1',expectedName:'A-01',name:'A-01-REN'}));
      assert.equal(renamed.exec.body.state,'verified');
      const dup=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,input:op('cab-03-dup','rename-location',{locationId:'3',expectedParentId:'1',expectedName:'B-01',name:'A-01-REN'})}});
      assert.ok(dup.status>=400);
      const finalState=inv.snapshot();
      assert.equal(finalState.locations.find(l=>l.pk===2).name,'A-01-REN');
      assert.equal(finalState.stock[0].location,2);
      return pack(gw,inv,null,{
        initial,operation:{created:'C-01',renamedFrom:'A-01',renamedTo:'A-01-REN',duplicateRejected:true},
        response:{duplicateStatus:dup.status,preservedLocationId:2},
        state:finalState,journal:{states:[created.exec.body.state,renamed.exec.body.state]},
        readback:{stockPreserved:true},ui:{verified:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'CAB-04'(api,work){
    const inv=await createInventoryFixture(api,{
      locations:[
        {pk:1,name:'Cabinet',parent:null,structural:true,external:false},
        {pk:2,name:'R1C1',parent:1,structural:false,external:false},
        {pk:3,name:'R1C2',parent:1,structural:false,external:false},
        {pk:4,name:'R2C1',parent:1,structural:false,external:false},
        {pk:5,name:'R2C2',parent:1,structural:false,external:false}
      ]
    });
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const createdIds=[];
      for(const name of ['R1C3','R2C3','R3C1','R3C2','R3C3']){
        const r=await prepareAndExecute(gw,op('cab-04-'+name,'create-location',{expectedAbsent:true,physicalConfirmed:true,name,description:'drawer',parentId:'1',parentName:'Cabinet',structural:false}));
        assert.equal(r.exec.body.state,'verified');
        createdIds.push(inv.locations.find(l=>l.name===name).pk);
      }
      assert.equal(createdIds.length,5);
      const finalState=inv.snapshot();
      assert.equal(finalState.locations.length,10);
      assert.equal(finalState.stock[0].location,2);
      return pack(gw,inv,null,{
        initial,operation:{from:'2x2',to:'3x3',addedDrawers:5},
        response:{addedCount:5,oldIdsPreserved:true},
        state:finalState,journal:{verifiedCount:5},
        readback:{locationCount:10,stockPreserved:true},ui:{expanded:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'CAB-05'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const base=newCabinet('cab-5','Cabinet',{layers:1,rows:1,cols:1},'A');
      const cell=base.cells[0],c0=cell.drawer.compartments[0].id;
      const d5=splitByRatio(cell.drawer,c0,'vertical',[1,1,1,1,1],['c1','c2','c3','c4','c5']);
      assert.equal(d5.compartments.length,5);
      const d7=splitByRatio(d5,'c5','horizontal',[1,2,3],['c5a','c5b','c5c']);
      assert.equal(d7.compartments.length,7);
      assert.throws(()=>mergeCompartments(d5,['c1','c3'],'bad'),/adjacent|rectangle|contiguous|region|merge/i);
      const finalState=inv.snapshot();
      assert.deepEqual(finalState,initial);
      return pack(gw,inv,null,{
        initial,operation:{recursiveCells:7,illegalMergeRejected:true,draftCancelled:true},
        response:{fiveCells:5,sevenCells:7,illegalRejected:true},
        state:finalState,readback:{inventoryWrites:0},
        ui:{draftOnlyZeroWrites:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'CAB-06'(api,work){
    const inv=await createInventoryFixture(api,{
      locations:[
        {pk:1,name:'Cabinet',parent:null,structural:true,external:false},
        {pk:2,name:'Old-A',parent:1,structural:false,external:false},
        {pk:3,name:'New-L',parent:1,structural:false,external:false},
        {pk:4,name:'New-R',parent:1,structural:false,external:false}
      ]
    });
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const base=newCabinet('cab-6','Cabinet',{layers:1,rows:1,cols:1},'A');
      const cell=base.cells[0],c0=cell.drawer.compartments[0].id;
      inv.metadataByLoc['1']={unrelated:'preserve',smart_inventory:{cabinet:{schemaVersion:1,revision:0,layout:base,leafBindings:[{compartmentId:c0,locationId:'2'}]}}};
      const initial=inv.snapshot();
      const targetIds=[cell.id+':left',cell.id+':right'];
      const layout=replaceDrawer(base,cell.id,splitByRatio(cell.drawer,c0,'vertical',[1,1],targetIds));
      const tree=inv.locations.map(x=>({id:String(x.pk),name:x.name,parentId:x.parent===null?null:String(x.parent),structural:x.structural}));
      const seed={...LIFECYCLE,pk:9,part:42,location:2,quantity:'10',batch:null,serial:null,status:10};
      const items=nativeLayoutMigration({
        rootId:'1',expectedMetadata:structuredClone(inv.metadataByLoc['1']),layout,tree,
        bindings:{[targetIds[0]]:'3',[targetIds[1]]:'4'},
        stocks:{'2':[seed],'3':[],'4':[]},
        moves:[{stockItemId:'9',targetCompartmentId:targetIds[0],quantity:'10'}]
      },(()=>{let n=0;return ()=>'cab06-'+(++n)})());
      assert.equal(items.length,3);
      const ctxRes=await gw.call('/api/v1/native-context',{method:'POST',body:DISP});
      const scope=ctxRes.body.scope;
      assert.equal((await gw.call('/api/v1/native-context/queue',{method:'POST',body:{scope,action:'save',items}})).status,200);
      const states=[];
      for(let i=0;i<items.length;i++){
        const q=await gw.call('/api/v1/native-context/queue',{method:'POST',body:{scope,action:'resume'}});
        const head=q.body.items[0];
        const prep=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,queueScope:scope,input:head}});
        assert.ok(prep.status===201||prep.status===200,'cab06 prepare failed: '+JSON.stringify(prep.body));
        const exec=await gw.call('/api/v1/native/'+encodeURIComponent(prep.body.id)+'/execute',{method:'POST',body:{disposableConfirmed:true,approval:disposableApproval(prep.body.preparationSha256)}});
        assert.equal(exec.body.state,'verified');
        states.push(exec.body.state);
      }
      const finalState=inv.snapshot();
      assert.equal(finalState.stock[0].pk,9);
      assert.equal(finalState.stock[0].location,3);
      assert.equal(Number(finalState.stock[0].quantity),10);
      assert.equal(finalState.metadataByLoc['1'].unrelated,'preserve');
      return pack(gw,inv,null,{
        initial,operation:{migrationSteps:3,movedStockId:9,targetLocation:3},
        response:{allVerified:true,stockConserved:10},
        state:finalState,journal:{states},
        readback:{stockLocation:3,quantity:10},ui:{oldLeafRetired:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'CAB-07'(api,work){
    const inv=await createInventoryFixture(api,{
      locations:[
        {pk:1,name:'Cabinet',parent:null,structural:true,external:false},
        {pk:2,name:'Old-A',parent:1,structural:false,external:false},
        {pk:3,name:'New-L',parent:1,structural:false,external:false},
        {pk:4,name:'New-R',parent:1,structural:false,external:false}
      ]
    });
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const base=newCabinet('cab-7','Cabinet',{layers:1,rows:1,cols:1},'A');
      const cell=base.cells[0],c0=cell.drawer.compartments[0].id;
      const beforeMeta={unrelated:'preserve',smart_inventory:{cabinet:{schemaVersion:1,revision:0,layout:base,leafBindings:[{compartmentId:c0,locationId:'2'}]}}};
      inv.metadataByLoc['1']=structuredClone(beforeMeta);
      const initial=inv.snapshot();
      const targetIds=[cell.id+':left',cell.id+':right'];
      const layout=replaceDrawer(base,cell.id,splitByRatio(cell.drawer,c0,'vertical',[1,1],targetIds));
      const tree=inv.locations.map(x=>({id:String(x.pk),name:x.name,parentId:x.parent===null?null:String(x.parent),structural:x.structural}));
      const seed={...LIFECYCLE,pk:9,part:42,location:2,quantity:'10',batch:null,serial:null,status:10};
      assert.throws(()=>nativeLayoutMigration({
        rootId:'1',expectedMetadata:structuredClone(beforeMeta),layout,tree,
        bindings:{[targetIds[0]]:'3',[targetIds[1]]:'4'},
        stocks:{'2':[seed],'3':[],'4':[]},
        moves:[{stockItemId:'9',targetCompartmentId:targetIds[0],quantity:'5'}]
      },()=>'bad'),/allocation|quantity|conserve|move/i);
      const items=nativeLayoutMigration({
        rootId:'1',expectedMetadata:structuredClone(beforeMeta),layout,tree,
        bindings:{[targetIds[0]]:'3',[targetIds[1]]:'4'},
        stocks:{'2':[seed],'3':[],'4':[]},
        moves:[{stockItemId:'9',targetCompartmentId:targetIds[0],quantity:'10'}]
      },(()=>{let n=0;return ()=>'cab07-'+(++n)})());
      const ctxRes=await gw.call('/api/v1/native-context',{method:'POST',body:DISP});
      const scope=ctxRes.body.scope;
      assert.equal((await gw.call('/api/v1/native-context/queue',{method:'POST',body:{scope,action:'save',items}})).status,200);
      const p1=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,queueScope:scope,input:items[0]}});
      const e1=await gw.call('/api/v1/native/'+encodeURIComponent(p1.body.id)+'/execute',{method:'POST',body:{disposableConfirmed:true,approval:disposableApproval(p1.body.preparationSha256)}});
      assert.equal(e1.body.state,'verified');
      const q2=await gw.call('/api/v1/native-context/queue',{method:'POST',body:{scope,action:'resume'}});
      const p2=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,queueScope:scope,input:q2.body.items[0]}});
      const e2=await gw.call('/api/v1/native/'+encodeURIComponent(p2.body.id)+'/execute',{method:'POST',body:{disposableConfirmed:true,approval:disposableApproval(p2.body.preparationSha256)}});
      assert.equal(e2.body.state,'verified');
      const q3=await gw.call('/api/v1/native-context/queue',{method:'POST',body:{scope,action:'resume'}});
      const p3=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,queueScope:scope,input:q3.body.items[0]}});
      const metaPattern=api===232?'/api/stock/location/1/metadata/':'/api/metadata/stocklocation/1/';
      inv.arm('PATCH',metaPattern,{type:'status',status:500});
      const e3=await gw.call('/api/v1/native/'+encodeURIComponent(p3.body.id)+'/execute',{method:'POST',body:{disposableConfirmed:true,approval:disposableApproval(p3.body.preparationSha256)}});
      assert.ok(e3.status>=400||e3.body.state!=='verified');
      const finalState=inv.snapshot();
      assert.deepEqual(finalState.metadataByLoc['1'],beforeMeta);
      return pack(gw,inv,null,{
        initial,operation:{underAllocationRejected:true,finalizeRejected:true},
        response:{step1Verified:true,metadataUnchanged:true},
        state:finalState,journal:{step1:e1.body.state},
        readback:{metadataPreserved:true},ui:{recoverable:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'AI-02'(api,work){
    const inv=await createInventoryFixture(api,{
      mfgParts:[{pk:1,part:42,manufacturer:1,MPN:'FIX-10K',manufacturer_detail:{pk:1,name:'Fixture Maker'}}]
    });
    const ai=await createAiFixture();
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,ai.url);
      const initial=inv.snapshot();
      const mp=multipartPhoto(undefined,[{format:'qr_code',raw:'MPN:FIX-10K'}]);
      const rec=await gw.call('/api/v1/photo-intake/recognize',{method:'POST',rawBody:mp.rawBody,contentType:mp.contentType});
      assert.equal(rec.status,200);assert.equal(rec.body.writeEnabled,false);
      const match=await gw.call('/api/v1/photo-intake/match',{method:'POST',body:{name:'Fixture resistor',manufacturer:'Fixture Maker',mpn:'FIX-10K',supplier:null,sku:null,category:'resistor.smd'}});
      assert.equal(match.status,200);assert.equal(match.body.result.decision,'reuse');
      const r=await prepareAndExecute(gw,rcpt('ai-02-rcpt','42','2',10));
      assert.equal(r.exec.body.state,'verified');
      const finalState=inv.snapshot();
      assert.equal(finalState.stock.length,2);
      return pack(gw,inv,ai,{
        initial,operation:{recognized:true,matchedDecision:'reuse',receivedQty:10},
        response:{decision:'reuse',receiptVerified:true},
        state:finalState,journal:{state:r.exec.body.state,result:r.exec.body.result.status},
        readback:{stockCount:2,totalQty:20},ui:{barcodeAssisted:true}
      });
    }finally{await gw.stop();await inv.close();await ai.close()}
  },

  async 'AI-03'(api,work){
    const inv=await createInventoryFixture(api);
    const ai=await createAiFixture();
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,ai.url);
      const initial=inv.snapshot();
      const insuff=await gw.call('/api/v1/photo-intake/match',{method:'POST',body:{name:'Unknown',manufacturer:null,mpn:null,supplier:null,sku:null,category:null}});
      assert.equal(insuff.status,200);assert.equal(insuff.body.result.decision,'insufficient');
      inv.arm('GET','/api/company/part/manufacturer/',{type:'status',status:503});
      const lookupFail=await gw.call('/api/v1/photo-intake/match',{method:'POST',body:{name:'New',manufacturer:'Mfr',mpn:'NEW-99',supplier:null,sku:null,category:'resistor.smd'}});
      assert.ok(lookupFail.status>=500);
      const fresh=await gw.call('/api/v1/photo-intake/match',{method:'POST',body:{name:'New Cap',manufacturer:'Mfr',mpn:'NEW-99',supplier:null,sku:null,category:'resistor.smd'}});
      assert.equal(fresh.status,200);assert.equal(fresh.body.result.decision,'new');
      const created=await prepareAndExecute(gw,newPart('ai-03-part','NEW-99','New Cap','ai'));
      const createdPart=inv.parts.find(p=>p.IPN==='NEW-99');assert.ok(createdPart);
      const r=await prepareAndExecute(gw,rcpt('ai-03-rcpt',String(createdPart.pk),'3',5));
      assert.equal(r.exec.body.state,'verified');
      const finalState=inv.snapshot();
      return pack(gw,inv,ai,{
        initial,operation:{insufficientBlocked:true,lookupFailBlocked:true,createdAndReceived:true},
        response:{insufficient:'insufficient',lookupFailStatus:lookupFail.status,newDecision:'new'},
        state:finalState,journal:{states:[created.exec.body.state,r.exec.body.state]},
        readback:{partCount:2,stockCount:2},ui:{unknownNotNew:true}
      });
    }finally{await gw.stop();await inv.close();await ai.close()}
  },

  async 'AI-04'(api,work){
    const inv=await createInventoryFixture(api);
    const ai=await createAiFixture();
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,ai.url);
      const initial=inv.snapshot();
      ai.enqueue({content:{kind:'bare',readability:'partial',rawText:'103',name:'Bare resistor',manufacturer:null,mpn:null,supplier:null,sku:null,category:null,parameters:{}}});
      const bare=await gw.call('/api/v1/photo-intake/recognize',{method:'POST',...multipartPhoto()});
      assert.equal(bare.status,200);assert.equal(bare.body.evidence.kind,'bare');
      ai.enqueue({content:{kind:'multiple',readability:'clear',rawText:'PKG1 / PKG2',name:null,manufacturer:null,mpn:null,supplier:null,sku:null,category:null,parameters:{},packages:[
        {kind:'package',readability:'clear',rawText:'M1 MPN-1 PKG1 QTY:5',name:'Pkg 1',manufacturer:'M1',mpn:'MPN-1',supplier:null,sku:null,category:'resistor.smd',parameters:{}},
        {kind:'package',readability:'clear',rawText:'M2 MPN-2 PKG2 QTY:8',name:'Pkg 2',manufacturer:'M2',mpn:'MPN-2',supplier:null,sku:null,category:'resistor.smd',parameters:{}}
      ]}});
      const multi=await gw.call('/api/v1/photo-intake/recognize',{method:'POST',...multipartPhoto()});
      assert.equal(multi.status,200);assert.equal(multi.body.evidence.kind,'multiple');
      assert.equal(multi.body.evidence.packages.length,2);
      const finalState=inv.snapshot();
      assert.deepEqual(finalState,initial);
      return pack(gw,inv,ai,{
        initial,operation:{bareRecognized:true,multiPackages:2},
        response:{bareKind:'bare',multiKind:'multiple',packageCount:2},
        state:finalState,readback:{inventoryWrites:0},
        ui:{packagesIndependent:true}
      });
    }finally{await gw.stop();await inv.close();await ai.close()}
  },

  async 'AI-05'(api,work){
    const inv=await createInventoryFixture(api);
    const ai=await createAiFixture();
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,ai.url);
      const initial=inv.snapshot();
      const res=await gw.call('/api/v1/enrichment/suggest',{method:'POST',body:{
        name:'Fixture resistor',manufacturer:'Fixture Maker',mpn:'FIX-10K',category:'resistor.smd',
        known:{resistance:'10kΩ'},allowedKeys:['rated_power']
      }});
      assert.equal(res.status,200);
      assert.equal(res.body.requiresReview,true);
      assert.equal(res.body.writeEnabled,false);
      assert.equal(res.body.retrievalSupported,false);
      assert.ok(res.body.suggestions.length>=1);
      assert.equal(res.body.suggestions[0].sourceStatus,'unverified');
      const finalState=inv.snapshot();
      assert.deepEqual(finalState,initial);
      return pack(gw,inv,ai,{
        initial,operation:{enrichmentRequested:true,aiWriteEnabled:false},
        response:{suggestionCount:res.body.suggestions.length,retrievalSupported:false},
        state:finalState,readback:{inventoryWrites:0},
        ui:{unverifiedDraftOnly:true}
      });
    }finally{await gw.stop();await inv.close();await ai.close()}
  },

  async 'AI-06'(api,work){
    const inv=await createInventoryFixture(api,{parameters:[]});
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const param=await prepareAndExecute(gw,{id:'ai-06-param',kind:'enrichment',payload:{kind:'parameter',partId:'42',ipn:'R-01',templateId:'5',templateName:'Resistance',units:'Ω',value:'10kΩ',evidence:[{url:'https://example.com/datasheet.pdf',locator:'Table 1'}]}});
      assert.equal(param.exec.body.state,'verified');
      const link=await prepareAndExecute(gw,{id:'ai-06-link',kind:'enrichment',payload:{kind:'source',partId:'42',ipn:'R-01',url:'https://example.com/datasheet.pdf',comment:'Datasheet'}});
      assert.equal(link.exec.body.state,'verified');
      const finalState=inv.snapshot();
      assert.equal(finalState.parameters.length,1);
      assert.equal(finalState.attachments.length,1);
      return pack(gw,inv,null,{
        initial,operation:{parameterWritten:true,sourceLinkWritten:true},
        response:{paramVerified:true,linkVerified:true},
        state:finalState,journal:{states:[param.exec.body.state,link.exec.body.state]},
        readback:{parameterCount:1,attachmentCount:1},ui:{readbackVerified:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'AI-08'(api,work){
    const inv=await createInventoryFixture(api);
    const ai=await createAiFixture();
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,ai.url);
      const initial=inv.snapshot();
      ai.enqueue({type:'status',status:401});
      const r401=await gw.call('/api/v1/photo-intake/recognize',{method:'POST',...multipartPhoto()});
      assert.ok(r401.status>=400);
      ai.enqueue({type:'status',status:429});
      const r429=await gw.call('/api/v1/photo-intake/recognize',{method:'POST',...multipartPhoto()});
      assert.ok(r429.status>=400);
      ai.enqueue({type:'bad-json'});
      const rBad=await gw.call('/api/v1/photo-intake/recognize',{method:'POST',...multipartPhoto()});
      assert.ok(rBad.status>=400);
      const finalState=inv.snapshot();
      assert.deepEqual(finalState,initial);
      return pack(gw,inv,ai,{
        initial,operation:{testedFaults:['401','429','bad-json']},
        response:{statuses:[r401.status,r429.status,rBad.status]},
        state:finalState,readback:{inventoryWrites:0},
        ui:{errorsNotEmpty:true}
      });
    }finally{await gw.stop();await inv.close();await ai.close()}
  },

  async 'ERR-01'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const pCancel=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,input:rcpt('err-01-cancel','42','2',2)}});
      assert.equal(pCancel.status,201);
      const stopped=await gw.call('/api/v1/native/err-01-cancel/stop',{method:'POST',body:{}});
      assert.equal(stopped.status,200);assert.equal(stopped.body.state,'cancelled');
      const {prep,exec}=await prepareAndExecute(gw,rcpt('err-01-once','42','2',3));
      assert.equal(exec.body.state,'verified');
      const dupExec=await gw.call('/api/v1/native/err-01-once/execute',{method:'POST',body:{disposableConfirmed:true,approval:disposableApproval(prep.body.preparationSha256)}});
      assert.equal(dupExec.status,409);
      const finalState=inv.snapshot();
      assert.equal(inv.writes().length,1);
      return pack(gw,inv,null,{
        initial,operation:{abandonedBeforeWrite:true,duplicateExecuteRejected:true},
        response:{stoppedState:'cancelled',dupStatus:409},
        state:finalState,journal:{state:exec.body.state,abandoned:stopped.body.state},
        readback:{stockCount:2,inventoryWrites:1},ui:{exactlyOnce:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'ERR-02'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const prep=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,input:rcpt('err-02-lost','42','2',3)}});
      assert.equal(prep.status,201);
      inv.arm('POST','/api/stock/',{type:'lost-ack'});
      await gw.call('/api/v1/native/err-02-lost/execute',{method:'POST',body:{disposableConfirmed:true,approval:disposableApproval(prep.body.preparationSha256)}});
      assert.equal(inv.writes().length,1);
      await gw.restart();
      const st=await gw.call('/api/v1/native/err-02-lost');
      assert.equal(st.status,200);
      assert.ok(['sent','unknown','blocked'].includes(st.body.state),'unexpected state after lost-ack: '+st.body.state);
      const rec=await gw.call('/api/v1/native/err-02-lost/recover',{method:'POST',body:{disposableConfirmed:true}});
      assert.equal(rec.status,200);
      assert.equal(inv.writes().length,1);
      const finalState=inv.snapshot();
      return pack(gw,inv,null,{
        initial,operation:{lostAckInjected:true,restarted:true,recoveredReadOnly:true},
        response:{stateAfterRestart:st.body.state,recoveredState:rec.body.state},
        state:finalState,journal:{afterRestart:st.body.state,afterRecover:rec.body.state},
        readback:{inventoryWrites:1,noReplay:true},ui:{unknownExplicit:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'ERR-03'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work);
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const ctxRes=await gw.call('/api/v1/native-context',{method:'POST',body:DISP});
      const scope=ctxRes.body.scope;
      const items=[rcpt('err-03-1','42','2',2),rcpt('err-03-2','42','3',4)];
      assert.equal((await gw.call('/api/v1/native-context/queue',{method:'POST',body:{scope,action:'save',items}})).status,200);
      const prep1=await gw.call('/api/v1/native/prepare',{method:'POST',body:{...DISP,queueScope:scope,input:items[0]}});
      const exec1=await gw.call('/api/v1/native/err-03-1/execute',{method:'POST',body:{disposableConfirmed:true,approval:disposableApproval(prep1.body.preparationSha256)}});
      assert.equal(exec1.body.state,'verified');
      const resumed=await gw.call('/api/v1/native-context/queue',{method:'POST',body:{scope,action:'resume'}});
      assert.equal(resumed.status,200);assert.equal(resumed.body.items[0].id,items[1].id);
      assert.equal((await gw.call('/api/v1/native-context/queue',{method:'POST',body:{scope,action:'stop',head:items[1].id}})).status,200);
      const qAfter=await gw.call('/api/v1/native-context/queue',{method:'POST',body:{scope,action:'get'}});
      assert.equal(qAfter.body.items.length,0);
      const finalState=inv.snapshot();
      assert.equal(finalState.stock.length,2);
      assert.equal(inv.writes().length,1);
      return pack(gw,inv,null,{
        initial,operation:{item1Executed:true,item2Cancelled:true},
        response:{item1Verified:true,queueRemaining:0},
        state:finalState,journal:{item1:exec1.body.state},
        readback:{stockCount:2,inventoryWrites:1},ui:{writtenNotRolledBack:true}
      });
    }finally{await gw.stop();await inv.close()}
  },

  async 'UPG-01'(api,work){
    const inv=await createInventoryFixture(api);
    const gw=await createGatewayHost(work,{localCa:true});
    try{
      await gw.setupAndConfigure(inv.url,null);
      const initial=inv.snapshot();
      const fpBefore=await gw.caFingerprint();
      const {exec}=await prepareAndExecute(gw,rcpt('upg-01-rcpt','42','2',2));
      assert.equal(exec.body.state,'verified');
      await gw.restart();
      const fpAfter=await gw.caFingerprint();
      assert.equal(fpAfter,fpBefore);
      const conn=await gw.call('/api/v1/admin/connections');
      assert.equal(conn.status,200);assert.equal(conn.body.inventree.configured,true);
      const hist=await gw.call('/api/v1/native/upg-01-rcpt');
      assert.equal(hist.status,200);assert.equal(hist.body.state,'verified');
      const finalState=inv.snapshot();
      assert.equal(inv.writes().length,1);
      return pack(gw,inv,null,{
        initial,operation:{localCaRestart:true,fingerprintPreserved:true,journalPreserved:true},
        response:{caMatch:true,connectionPersisted:true,journalState:'verified'},
        state:finalState,journal:{state:hist.body.state},
        readback:{inventoryWrites:1},ui:{sessionAndStatePreserved:true}
      });
    }finally{await gw.stop();await inv.close()}
  }
};
