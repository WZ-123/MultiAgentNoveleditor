'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const postwrite=require('../src/main/codex-runtime/postwrite');
const ready=()=>({report:{issues:[],readingAssessment:{decision:'ready'}}});
test('transport reading fixture quotes chapter targets only, even with memories first',()=>{
 const jobs=require('../src/main/codex-runtime/narrativeReviewJobs');
 const sources=[{resourceRef:'character-memory:a',kind:'character-memory',content:'记忆。'},{resourceRef:'chapter:x',kind:'chapter',content:'完整正文。'},{resourceRef:'chapter:prior',kind:'chapter',content:'前文。'}];
 const bundle={craftVersion:require('../src/main/codex-runtime/fictionCraft').version,targets:['character-memory:a','chapter:x'],sources,citations:jobs.citationCatalogue(sources),taskConstraints:{}};
 const response=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:jobs.makeReviewSchema(bundle)}},input:[{type:'message',content:[{type:'input_text',text:jobs.reviewInput(bundle)}]}]});
 const report=jobs.resolveReview(JSON.parse(response.text),bundle);assert.equal(report.readingAssessment.observations.length,1);assert.equal(report.readingAssessment.observations[0].evidence[0].resourceRef,'chapter:x');
});
test('ordinary prose cannot bypass the preparation/postwrite path with a raw patch',async()=>{
 const stage=require('../src/main/codex-runtime/writingPreparationStage');
 await assert.rejects(stage.assertCommitCandidate({requestText:'write prose',taskConstraints:{operation:'other'}},[{resourceRef:'chapter:x',afterContent:'直接提交的正文。'}]),{code:'postwrite_preparation_required'});
 await stage.assertCommitCandidate({taskConstraints:{operation:'edit'}},[{resourceRef:'chapter:x',afterContent:null}]);
});
test('ready first review still requires one full-draft pass and independent re-review',async()=>{
 const state=postwrite.create(),calls=[];let body='完整旧稿。';
 await postwrite.run({state,assertCurrent(){},checkpoint:async()=>{},review:async()=>{calls.push('review:'+body);return ready();},revise:async review=>{assert.equal(review.report.issues.length,0);calls.push('revise:'+body);return {content:body};}});
 assert.deepEqual(calls,['review:完整旧稿。','revise:完整旧稿。','review:完整旧稿。']);assert.equal(state.phase,'completed');assert.equal(state.revisionCount,1);
 await postwrite.run({state,assertCurrent(){},checkpoint:async()=>{},review:async()=>assert.fail('completed work repeated'),revise:async()=>assert.fail('completed revision repeated')});
});
test('persistent hard problems share a bounded budget, retain reports and pause',async()=>{
 const state=postwrite.create();let revisions=0;
 await assert.rejects(postwrite.run({state,assertCurrent(){},checkpoint:async()=>{},review:async()=>({report:{issues:[{severity:'hard'}]}}),revise:async()=>({content:'稿'+(++revisions)})}),{code:'postwrite_revision_limit'});
 assert.equal(state.phase,'paused');assert.equal(revisions,2);assert.equal(state.reviews.length,3);assert.equal(state.revisions.length,2);
});
test('an unchanged draft with unresolved hard feedback pauses after re-review',async()=>{
 const state=postwrite.create();let reviews=0;
 await assert.rejects(postwrite.run({state,assertCurrent(){},checkpoint:async()=>{},review:async()=>{reviews++;return {report:{issues:[{severity:'hard'}]}};},revise:async()=>({unchanged:true,content:'原稿'})}),{code:'postwrite_no_progress'});
 assert.equal(reviews,2);assert.equal(state.revisionCount,1);assert.equal(state.phase,'paused');
});
test('stop after a late review never starts a revision',async()=>{
 const state=postwrite.create();let stopped=false;
 await assert.rejects(postwrite.run({state,assertCurrent(){if(stopped)throw Error('stopped');},checkpoint:async()=>{},review:async()=>{stopped=true;return ready();},revise:async()=>assert.fail('late revision')}),/stopped/);
 assert.equal(state.revisionCount,0);
});
test('interrupted persisted review resumes without repeating that review',async()=>{
 const state={...postwrite.create(),review:ready(),phase:'revising'},calls=[];
 await postwrite.run({state,assertCurrent(){},checkpoint:async()=>{},review:async()=>{calls.push('re-review');return ready();},revise:async()=>{calls.push('revise');return {content:'全文'};}});
 assert.deepEqual(calls,['revise','re-review']);
});
test('role pass receives full old prose and only the same permission-filtered writer material',async()=>{
 const creation=require('../src/main/codex-runtime/roleplayCreation'),craft=require('../src/main/codex-runtime/fictionCraft');
 const s={id:'s',generation:1,instructionVersion:'frozen',taskConstraints:{narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'}},chapterResourceRef:'chapter:x',requestText:'继续写作',context:{actors:[{card:{content:'PRIVATE_CARD'}}],sharedSources:[]},participants:[{characterRef:'character:a',selfFacts:[],subjectiveBaseline:[]},{characterRef:'character:b'}],craftContract:structuredClone(craft.contract),events:[{id:'e',round:1,origin:'speech',description:'听见的话',occurred:true},{id:'secret',round:1,origin:'other',description:'PRIVATE_EVENT',occurred:true}],perceptions:[{id:'p',eventId:'e',recipient:'character:a',description:'听见的话'}],rounds:[],outputs:{},calls:[],feedback:[],automaticRevisionCount:0,postwrite:{...postwrite.create(),budgetBase:0,content:'第一段。\n\n第二段。'}};
 const snap=creation.snapshot(s,[]),before=JSON.stringify({events:s.events,perceptions:s.perceptions});let reviews=0,writes=0;
 const service={async runOneShot(o){reviews++;assert.equal(o.isolatedIdentity,true);assert.equal(o.readOnly,true);assert(!o.text.includes('PRIVATE_CARD'));assert(!o.text.includes('PRIVATE_EVENT'));const id=o.outputSchema.properties.issues.items.properties.evidence.items.properties.citationId.enum[0];return {text:JSON.stringify({...require('./fixtures/draft-comparisons.cjs')(o),issues:[],resolutions:[],reviews:[{resourceRef:s.chapterResourceRef,aspects:['style'],conclusion:'结构测试',limitations:[]}],readingAssessment:{decision:'ready',rationale:'结构测试',observations:[{dimension:'continuity',status:'uncertain',evidence:[{citationId:id}],relationship:'结构测试不评价文学',goal:''}]}})};}};
 await require('../src/main/codex-runtime/roleplayPostwrite').run({service,run:{runId:'r',route:{}},s,snap,controller:new AbortController(),live(){},checkpoint:async()=>{},setPhase:async p=>{s.phase=p;},write:async(input,key,extra)=>{writes++;assert.equal(extra.previousProse,'第一段。\n\n第二段。');assert(extra.postwrite.review);assert(!JSON.stringify(input).includes('PRIVATE_CARD'));return {content:'修订后的完整正文。',needsReplay:false};}});
 assert.equal(writes,1);assert.equal(reviews,2);assert.equal(s.postwrite.phase,'completed');assert.equal(s.automaticRevisionCount,1);assert.equal(JSON.stringify({events:s.events,perceptions:s.perceptions}),before);
 // A completed checkpoint must neither charge the budget nor call models twice.
 await require('../src/main/codex-runtime/roleplayPostwrite').run({service,run:{},s,snap,controller:new AbortController(),live(){},checkpoint:async()=>{},setPhase:async()=>{},write:async()=>assert.fail('duplicate')});assert.equal(s.automaticRevisionCount,1);assert.equal(reviews,2);
});

test('findings-only postwrite accepts ready prose once and still repairs real findings',async()=>{
 for(const finding of [null,{severity:'hard',status:'open'},{severity:'soft',status:'open'}]){
  const state=postwrite.create();let reviews=0,writes=0;
  await postwrite.run({state,requireRevision:false,assertCurrent(){},checkpoint:async()=>{},review:async()=>{reviews++;return {report:{issues:reviews===1&&finding?[finding]:[],readingAssessment:{decision:'ready'}}};},revise:async()=>{writes++;return {content:'有具体修改的完整稿。'};}});
  assert.equal(state.phase,'completed');assert.equal(writes,finding?.severity==='hard'?1:0);assert.equal(reviews,finding?.severity==='hard'?2:1);
  await postwrite.run({state,requireRevision:false,assertCurrent(){},checkpoint:async()=>{},review:async()=>assert.fail('repeat review'),revise:async()=>assert.fail('repeat writer')});
 }
});

require('./fixtures/roleplay-author-scope.cjs');
