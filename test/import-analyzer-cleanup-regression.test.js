'use strict';
const assert = require('node:assert/strict');
const { analyze, attachEvidence, evidenceIssues } = require('../src/main/import/nativeAnalysis');
const { assignEntityIds } = require('../src/main/store/entityIdentity');
async function main() {
  const source='作者限制：家庭未知。\n林月在港口工作。\n阿月就是林月，擅长辨认气味。';
  const inputs=[], rounds=[];
  const data=[{id:'lin',name:'林月',background:'在港口工作；擅长辨认气味；家庭未知。',evidence:{name:{quote:'阿月就是林月'},background:{quote:'林月在港口工作。',additionalQuotes:['擅长辨认气味','家庭未知']}}}];
  let calls=0;
  const provider={sendMessage:async request=>{
    calls++;inputs.push(request.messages[0].content[0].text);assert.equal(request.sourceDocuments[0].text,source);
    for(let i=0;i<request.maxTurns;i++) {
      const candidate={data,authorConstraints:['作者限制：家庭未知。'],verification:{status:'supported',sourceChecked:true}};
      // Make the first final draft cite a nonexistent quote; the next must be repaired in-thread.
      if(i===0) candidate.data=[{...data[0],evidence:{...data[0].evidence,name:{quote:'伪造姓名依据'}}}];
      const next=await request.inspectResult({text:JSON.stringify(candidate),threadId:'thread-'+calls,turnId:String(i),items:[{type:'commandExecution',status:'completed'}]});
      if(!next)return {content:[]}; inputs.push(next);
    }
    throw Error('verification exhausted');
  }};
  const result=await analyze({provider,task:{id:'characters'},instruction:'提取角色',source,onRound:r=>rounds.push(r)});
  assert.deepEqual(result.authorConstraints,['作者限制：家庭未知。']);
  const {applyUpdates}=require('../src/main/import/nativeAnalysis');
  const updated=applyUpdates(data,[{path:[0,'name'],value:'林月（阿月）'}]);
  assert.equal(updated[0].background,data[0].background);assert.equal(data[0].name,'林月');
  const supplemented=applyUpdates(data,[{path:[0,'evidence','missingField'],value:{quote:'作者限制：家庭未知。'}}]);
  assert.equal(supplemented[0].evidence.missingField.quote,'作者限制：家庭未知。');
  assert.equal(data[0].evidence.missingField,undefined);
  assert.throws(()=>applyUpdates(data,[{path:[0,'__proto__'],value:{}}]));
  assert.throws(()=>applyUpdates(data,[{path:['length'],value:0}]));
  const appended=applyUpdates(data,[{path:[data.length],value:{name:'新角色'}},{path:[data.length+1],value:{name:'另一角色'}}]);
  assert.equal(appended.length,data.length+2);assert.deepEqual(appended.slice(0,data.length),data);
  assert.throws(()=>applyUpdates(data,[{path:[data.length+1],value:{name:'越界'}}]));
  assert.throws(()=>applyUpdates(data,[{path:[data.length,'name'],value:'缺失父节点'}]));
  assert.ok(evidenceIssues({places:[{name:'港口',evidence:{name:{quote:'不存在的地点引文'}}}],evidence:{places:{quote:'林月在港口工作。'}}},source,'world').some(issue=>issue.includes('places.0')));
  assert.equal(calls,2);assert.deepEqual(JSON.parse(result.output),data);
  assert.ok(!inputs.some(text=>text.includes(source)), 'source is delivered as an intact native-readable snapshot, not application-selected excerpts');
  assert.ok(inputs.some(text=>text.includes('缺少可定位')));
  assert.equal(new Set(rounds.map(r=>r.threadId)).size,2);
  assert.ok(rounds.some(r=>r.phase==='extraction') && rounds.some(r=>r.phase==='verification'));
  let resumedCalls=0;
  const uncertain=await analyze({task:{id:'characters'},source,instruction:'提取角色',draftText:JSON.stringify({data,authorConstraints:['作者限制：家庭未知。']}),provider:{sendMessage:async request=>{
    resumedCalls++;
    assert.deepEqual(JSON.parse(request.sourceDocuments.find(doc=>doc.name==='candidate.txt').text).data,data);
    assert.equal(await request.inspectResult({text:JSON.stringify({verification:{status:'unresolved',sourceChecked:true,notes:'来源已核对，家庭仍未知。'}}),items:[{type:'commandExecution',status:'completed'}]}),null);
  }}});
  assert.deepEqual(JSON.parse(uncertain.output),data);assert.equal(uncertain.verification.status,'unresolved');assert.equal(uncertain.verification.notes,'来源已核对，家庭仍未知。');
  assert.equal(resumedCalls,1,'a completed draft resumes independent source verification, never skips verification');
  const card=attachEvidence(data[0],source);
  assert.equal(attachEvidence({name:'甲',background:''},source)._analysisCandidates.background,undefined,'empty extraction cannot authorize clearing existing facts');
  assert.equal(card.background,data[0].background);assert.equal(card._analysisConflicts,undefined);
  assert.equal(card._analysisCandidates.background[0].sources[0].citations.length,3);
  assert.equal(evidenceIssues(data,source,'characters').length,0);
  assert.ok(evidenceIssues([{...data[0],evidence:{}}],source,'characters').length);
  const rangeCard=attachEvidence({name:'林月',evidence:{name:{ranges:[[2,3]]}}},source);
  const citation=rangeCard._analysisCandidates.name[0].sources[0].citations[0];
  assert.equal(citation.quote,source.split('\n').slice(1).join('\n'));
  assert.equal(citation.sourceStart,source.indexOf('林月在港口工作。'));
  assert.ok(evidenceIssues([{name:'林月',evidence:{name:{ranges:[[0,3]]}}}],source,'characters').length);
  assert.ok(evidenceIssues([{name:'林月',evidence:{name:{ranges:[[2,9999]]}}}],source,'characters').length);
  assert.throws(()=>assignEntityIds([{name:'甲',id:'../bad'}]));
  const controller=new AbortController();controller.abort();
  await assert.rejects(analyze({provider,task:{id:'characters'},instruction:'提取',source,abortSignal:controller.signal}));
  assert.equal(require('../src/main/import/analysisJobs')._internal._sanitizeCharacterCards,undefined);
  console.log('PASS native import: complete source, independent verification, automatic evidence repair, complementary facts, citations, safe IDs, cancellation, legacy removal');
}
main().catch(e=>{console.error(e);process.exitCode=1});
