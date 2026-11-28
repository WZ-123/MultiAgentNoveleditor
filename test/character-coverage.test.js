'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),coverage=require('../src/main/import/characterCoverage');
test('coverage requires every immutable chapter region, registered identities and located evidence',()=>{
 const source='【来源章节：chapter-001.md】\n甲来了。\n【来源章节：chapter-002.md】\n乙走开。';const regions=coverage.regions(source),cards=[{id:'a'},{id:'b'}];assert.equal(regions.length,2);
 const rows=[{regionId:'chapter-001.md',entityIds:['a'],evidence:{ranges:[[2,2]]},notes:'甲已提取'},{regionId:'chapter-002.md',entityIds:['b'],evidence:{ranges:[[4,4]]},notes:'乙已提取'}];assert.deepEqual(coverage.issues(rows,cards,source),[]);assert(coverage.issues(rows.slice(0,1),cards,source).length);assert(coverage.issues([{...rows[0],entityIds:['missing']},rows[1]],cards,source).length);assert(coverage.issues([{...rows[0],evidence:{ranges:[[4,4]]}},rows[1]],cards,source).length);
});
test('chapter headings without import labels still cover every source byte and physical line region',()=>{
 const source='第一回　初见\n甲。\n\n第二回　离开\n乙。';const regions=coverage.regions(source);assert.deepEqual(regions,[{id:'section-1',startLine:1,endLine:3},{id:'section-2',startLine:4,endLine:5}]);
});

test('long-source character extraction performs an independent omissions phase and blocks an incomplete coverage claim',async()=>{
 const native=require('../src/main/import/nativeAnalysis');
 const source='【来源章节：chapter-001.md】\n'+'甲谨慎。'.repeat(13000)+'\n【来源章节：chapter-002.md】\n乙来到门口。';
 const card=(id,name,line)=>({id,name,evidence:{name:{ranges:[[line,line]]}}});
 const phases=[],rounds=[];
 const verified={status:'supported',sourceChecked:true,notes:'逐区核对'};
 const provider={async sendMessage(req){const prompt=req.messages[0].content[0].text;const phase=prompt.includes('本阶段专门核对人物遗漏')?'completeness':req.sourceDocuments.some(d=>d.name==='candidate.txt')?'verification':'extraction';phases.push(phase);
  if(phase==='extraction')assert.equal(await req.inspectResult({text:JSON.stringify({data:[card('a','甲',2)],authorConstraints:[],verification:verified}),items:[{type:'commandExecution',status:'completed'}]}),null);
  else if(phase==='verification')assert.equal(await req.inspectResult({text:JSON.stringify({verification:verified}),items:[{type:'commandExecution',status:'completed'}]}),null);
  else {
   assert.match(await req.inspectResult({text:JSON.stringify({verification:verified}),items:[{type:'commandExecution',status:'completed'}]}),/全部来源分区/);
   assert.equal(await req.inspectResult({text:JSON.stringify({dataUpdates:[{path:[1],value:card('b','乙',4)}],verification:verified,chapterCoverage:[{regionId:'chapter-001.md',entityIds:['a'],evidence:{ranges:[[2,2]]},notes:'甲'},{regionId:'chapter-002.md',entityIds:['b'],evidence:{ranges:[[4,4]]},notes:'补齐乙'}]}),items:[{type:'commandExecution',status:'completed'}]}),null);
  }
 }};
 const result=await native.analyze({provider,task:{id:'characters'},instruction:'完整提取人物',source,onRound:r=>rounds.push(r)});
 assert.deepEqual(phases,['extraction','verification','completeness']);assert.equal(JSON.parse(result.output).length,2);assert.equal(result.characterCoverage.length,2);assert.equal(rounds.filter(r=>r.phase==='completeness').length,2);
 const incomplete={async sendMessage(req){const prompt=req.messages[0].content[0].text;await req.inspectResult({text:JSON.stringify(prompt.includes('本阶段专门核对人物遗漏')?{verification:verified}:{data:[card('a','甲',2)],authorConstraints:[],verification:verified}),items:[{type:'commandExecution',status:'completed'}]});}};
 await assert.rejects(native.analyze({provider:incomplete,task:{id:'characters'},instruction:'完整提取',source}),/未完成证据核对/);
});

test('duplicate names require a model identity decision; explicit supported merges preserve the chosen card',()=>{
 const native=require('../src/main/import/nativeAnalysis'),source='甲在东院，另一个甲在西院。';
 const cards=[{id:'a',name:'甲',role:'东院'},{id:'b',name:'甲',role:'西院'}];
 assert(native.identityIssues(cards,[],source).length);
 assert.deepEqual(native.identityIssues(cards,[{entityIds:['a','b'],notes:'原文明确为两人',evidence:{ranges:[[1,1]]}}],source),[]);
 assert.deepEqual(native.mergeIdentities(cards,[{fromId:'b',intoId:'a',evidence:{ranges:[[1,1]]}}],source),[cards[0]]);
 assert.equal(cards.length,2);assert.throws(()=>native.mergeIdentities(cards,[{fromId:'b',intoId:'missing',evidence:{ranges:[[1,1]]}}],source));
});

test('repairs after a merge bind existing changes to entity IDs instead of stale array offsets',()=>{
 const native=require('../src/main/import/nativeAnalysis'),source='甲与乙。',cards=[{id:'a',name:'甲'},{id:'duplicate',name:'甲'},{id:'b',name:'乙'}];
 const merged=native.mergeIdentities(cards,[{fromId:'duplicate',intoId:'a',evidence:{ranges:[[1,1]]}}],source);
 assert.throws(()=>native.applyUpdates(merged,[{path:[1,'role'],value:'本是甲的说明'}],{requireEntityIds:true}),/entityId/);
 assert.equal(native.applyUpdates(merged,[{entityId:'a',path:['role'],value:'甲的说明'}],{requireEntityIds:true})[0].role,'甲的说明');
 assert.equal(native.applyUpdates(merged,[{entityId:'b',path:['role'],value:'乙的说明'}],{requireEntityIds:true})[1].role,'乙的说明');
 assert.throws(()=>native.applyUpdates(merged,[{entityId:'gone',path:['role'],value:'坏'}]),/已有身份/);
});

test('covered draft recheck keeps malformed output from poisoning the valid draft and receives review questions outside the source',async()=>{
 const native=require('../src/main/import/nativeAnalysis'),source='【来源章节：chapter-001.md】\n'+'甲谨慎。'.repeat(13000)+'\n【来源章节：chapter-002.md】\n乙来到。';
 const cards=[{id:'a',name:'甲',evidence:{name:{ranges:[[2,2]]}}},{id:'b',name:'乙',evidence:{name:{ranges:[[4,4]]}}}],rows=[{regionId:'chapter-001.md',entityIds:['a'],evidence:{ranges:[[2,2]]},notes:'甲'},{regionId:'chapter-002.md',entityIds:['b'],evidence:{ranges:[[4,4]]},notes:'乙'}],verification={status:'supported',sourceChecked:true,notes:'核对原文'};
 let calls=0;const provider={async sendMessage(req){calls++;assert(req.messages[0].content[0].text.includes('审阅者要求重新核对的问题'));assert.equal(req.sourceDocuments[0].text,source);
  assert.match(await req.inspectResult({text:JSON.stringify({data:{bad:true},verification,authorConstraints:[]}),items:[{type:'commandExecution',status:'completed'}]}),/资料必须/);
  assert.equal(await req.inspectResult({text:JSON.stringify({data:{dataUpdates:[{entityId:'b',path:['role'],value:'来到者'},{entityId:'b',path:['evidence','role'],value:{ranges:[[4,4]]}}],chapterCoverage:rows},verification,authorConstraints:[]}),items:[{type:'commandExecution',status:'completed'}]}),null);
 }};
 const result=await native.analyze({provider,task:{id:'characters'},instruction:'提取人物',source,draftText:JSON.stringify({data:cards,chapterCoverage:rows,verification,authorConstraints:[]}),reviewFeedback:'请核对乙的身份。'});
 assert.equal(calls,1);assert.equal(JSON.parse(result.output)[1].role,'来到者');assert.equal(JSON.parse(result.output).length,2);
 const ambiguous={data:{dataUpdates:[],unexpected:'保留拒绝'}};assert.deepEqual(native.normalizeEnvelope(ambiguous),ambiguous);
});

test('structured character patches accept nullable data and bind redundant old indices through the explicit identity',()=>{
 const native=require('../src/main/import/nativeAnalysis'),cards=[{id:'a',name:'甲'},{id:'b',name:'乙'}];
 const patch=native.normalizeEnvelope({data:null,dataUpdates:[{entityId:'b',path:[9,'role'],value:'乙的说明'}]});assert(!Object.hasOwn(patch,'data'));
 const updated=native.applyUpdates(cards,patch.dataUpdates,{requireEntityIds:true});assert.equal(updated[1].role,'乙的说明');assert.equal(updated[0].role,undefined);
 assert.equal(native.applyUpdates(cards,[{entityId:'c',path:[2],value:{id:'c',name:'丙'}}]).length,3);
 assert.throws(()=>native.applyUpdates(cards,[{entityId:'c',path:[0],value:{id:'c',name:'丙'}}]));
 const schema=require('../src/main/import/characterAnalysisSchema').schema;assert.equal(schema.additionalProperties,false);assert.deepEqual(new Set(schema.required),new Set(Object.keys(schema.properties)));
});
