import {test} from 'node:test';import assert from 'node:assert/strict';import {bumpPatch,compareVersions,mergeReleaseHistory,parseTagRefs,planRelease,validateHistory} from '../web/scripts/release-info.mjs';
test('semantic versions and unique release gate',()=>{assert.equal(compareVersions('0.10.0','0.9.9'),1);assert.deepEqual(planRelease('0.3.0',[]),{tag:'v0.3.0',publish:true});assert.equal(planRelease('0.3.0',[{tag_name:'v0.3.0',draft:false}]).publish,false);assert.throws(()=>planRelease('0.3.0',[{tag_name:'v0.4.0'}]));assert.throws(()=>planRelease('0.3.0',[{tag_name:'v0.3.0',draft:true}]))});
test('release history requires new notes and descending unique versions',()=>{const r={version:'0.3.0',title:'Preview',changes:['Change']};assert.deepEqual(validateHistory([r],'0.3.0'),[r]);assert.throws(()=>validateHistory([r],'0.3.1'));assert.throws(()=>validateHistory([r,r],'0.3.0'));assert.throws(()=>validateHistory([{...r,changes:[]}],'0.3.0'))});
test('autoBump increments patch above highest published release and respects idempotent commit retries',()=>{
  const sha='a'.repeat(40);
  const other='b'.repeat(40);
  assert.deepEqual(planRelease('0.3.40',[],{autoBump:true}),{tag:'v0.3.40',version:'0.3.40',publish:true,autoBumped:false,previousTag:null});
  assert.deepEqual(planRelease('0.3.40',[{tag_name:'v0.3.39',draft:false}],{autoBump:true,commitSha:sha}),{tag:'v0.3.40',version:'0.3.40',publish:true,autoBumped:false,previousTag:'v0.3.39'});
  assert.deepEqual(planRelease('0.3.40',[{tag_name:'v0.3.40',draft:false},{tag_name:'v0.3.39',draft:false}],{autoBump:true,commitSha:sha,tagRefs:new Map([['v0.3.40',other]])}),{tag:'v0.3.41',version:'0.3.41',publish:true,autoBumped:true,previousTag:'v0.3.40'});
  assert.deepEqual(planRelease('0.3.40',[{tag_name:'v0.3.42',draft:false}],{autoBump:true,commitSha:sha,tagRefs:new Map([['v0.3.42',other]])}),{tag:'v0.3.43',version:'0.3.43',publish:true,autoBumped:true,previousTag:'v0.3.42'});
  assert.deepEqual(planRelease('0.3.40',[{tag_name:'v0.3.41',draft:false}],{autoBump:true,commitSha:sha,tagRefs:new Map([['v0.3.41',sha]])}),{tag:'v0.3.41',version:'0.3.41',publish:false,autoBumped:false,previousTag:'v0.3.41'});
  assert.throws(()=>planRelease('0.3.40',[{tag_name:'v0.3.40',draft:false},{tag_name:'v0.3.41',draft:true}],{autoBump:true}));
  assert.equal(bumpPatch('0.3.40'),'0.3.41');
});
test('parseTagRefs prefers dereferenced annotated tag targets and mergeReleaseHistory preserves intermediate releases',()=>{
  const sha1='1'.repeat(40),sha2='2'.repeat(40),sha3='3'.repeat(40);
  const refs=parseTagRefs(`${sha1}\trefs/tags/v0.3.40\n${sha2}\trefs/tags/v0.3.40^{}\n${sha3}\trefs/tags/v0.3.41\n`);
  assert.equal(refs.get('v0.3.40'),sha2);
  assert.equal(refs.get('v0.3.41'),sha3);
  const base=[{version:'0.3.40',title:'Base',changes:['Base change']}];
  const releases=[
    {tag_name:'v0.3.41',name:'Smart Inventory Studio v0.3.41',draft:false,body:'# 自动发布 v0.3.41\n\n- PR #220 修复\n'},
  ];
  const merged=mergeReleaseHistory(base,releases,'0.3.42',{version:'0.3.42',title:'自动发布 v0.3.42',changes:['PR #221 更新']});
  assert.deepEqual(merged.map(x=>x.version),['0.3.42','0.3.41','0.3.40']);
  assert.deepEqual(merged[1],{version:'0.3.41',title:'自动发布 v0.3.41',changes:['PR #220 修复']});
});
