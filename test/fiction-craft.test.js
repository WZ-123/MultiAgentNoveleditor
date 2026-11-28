'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const craft=require('../src/main/codex-runtime/fictionCraft'),creation=require('../src/main/codex-runtime/roleplayCreation'),jobs=require('../src/main/codex-runtime/narrativeReviewJobs');
function scene(){return {id:'s',generation:1,instructionVersion:'frozen',taskConstraints:{narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'}},context:{actors:[],sharedSources:[]},participants:[{characterRef:'character:a',selfFacts:[],subjectiveBaseline:[]},{characterRef:'character:b'}],craftContract:structuredClone(craft.contract),events:[{id:'e',round:1,origin:'action',description:'她在窗前站住。',occurred:true},{id:'private',round:1,origin:'other',description:'另一人秘密',occurred:true}],perceptions:[{id:'p',eventId:'e',recipient:'character:a',description:'她在窗前站住。'}],rounds:[],outputs:{},feedback:[],verificationNotes:[{recipient:'character:a',sourceEventIds:['e'],note:'仅核验：窗外去向未定，不是人物心声。'},{recipient:'character:b',sourceEventIds:['e'],note:'OTHER_PRIVATE'},{recipient:'character:a',sourceEventIds:['private'],note:'HIDDEN_EVENT'}]};}
test('host annotations remain outside lossless facts, obey identity scope and invalidate bindings',()=>{
 const s=scene(),before=JSON.stringify(s.events),snap=creation.snapshot(s,[]);assert.equal(snap.input.verificationNotes.length,1);assert(!JSON.stringify(snap.input).includes('OTHER_PRIVATE'));assert(!JSON.stringify(snap.input).includes('HIDDEN_EVENT'));assert.equal(snap.input.recorder.records.action.e.description,'她在窗前站住。');assert.equal(JSON.stringify(s.events),before);
 s.verificationNotes[0].note+='更新';assert.notEqual(creation.snapshot(s,[]).binding,snap.binding);
 s.craftContract.progression+='新契约';assert.notEqual(creation.snapshot(s,[]).binding,snap.binding);
 const unbound=scene();unbound.taskConstraints.narrativePerspective={};unbound.verificationNotes=[{sourceEventIds:['e'],note:'未归属注释'}];assert.equal(creation.visibleInput(unbound,[]).verificationNotes.length,0);
 const legacy=scene();delete legacy.craftContract;assert.equal(creation.visibleInput(legacy,[]).writingContract,undefined);
});
function bundle(){const sources=[{resourceRef:'chapter:x',kind:'chapter',content:'他以为所有人都走了。\n\n窗前还有人叫卖花的小贩。'}];return {craftVersion:craft.version,targets:['chapter:x'],sources,citations:jobs.citationCatalogue(sources),taskConstraints:{}};}
function report(b,decision='ready',status='effective'){return {issues:[],resolutions:[],reviews:[{resourceRef:'chapter:x',aspects:['style'],conclusion:'当前正文。',limitations:[]}],readingAssessment:{decision,rationale:'观察改变前段判断，而非新话题报幕。',observations:[{dimension:'continuity',status,evidence:b.citations.map(c=>({citationId:c.citationId})),relationship:'两段由尚未完成的观察相连。',goal:status==='problem'?'恢复前段尚未结束的感受，不指定段长。':''}]}};}
test('same evidence contract applies to ordinary and roleplay, missing assessment cannot pass',()=>{
 for(const roleplay of [undefined,{events:[]}]){const b={...bundle(),roleplay};assert(jobs.makeReviewSchema(b).properties.readingAssessment);assert.throws(()=>jobs.resolveReview({issues:[],resolutions:[],reviews:[]},b),/reading_assessment_missing/);const r=jobs.resolveReview(report(b),b);assert.equal(r.issues.length,0);assert.equal(r.readingAssessment.observations[0].evidence.length,2);}
});
test('evidenced flow revisions enter existing hard finding/repair channel, preferences do not',()=>{
 const b=bundle(),r=jobs.resolveReview(report(b,'revise','problem'),b);assert.equal(r.issues[0].category,'narrative_continuity');assert.equal(r.issues[0].severity,'hard');assert.match(r.issues[0].contradiction,/改善目标/);
 assert.equal(jobs.resolveReview(report(b,'ready','preference'),b).issues.length,0);
 assert.throws(()=>jobs.resolveReview(report(b,'revise','effective'),b),/revision_without_problem/);
 const bad=report(b);bad.readingAssessment.observations[0].evidence=[{citationId:'fabricated'}];assert.throws(()=>jobs.resolveReview(bad,b),/citation_unknown/);
 const missing=report(b);missing.readingAssessment.observations=[];assert.throws(()=>jobs.resolveReview(missing,b),/target_missing/);
});

test("empty chapter needs no invented reading evidence",()=>{const b=bundle();b.sources[0].content="";assert.equal(jobs.resolveReview({issues:[],resolutions:[],reviews:[]},b).issues.length,0);});
test('reading schema cites target prose while factual issues retain reference citations',()=>{
 const b=bundle();b.sources.push({resourceRef:'source:request',kind:'source',content:'请写完整章节。'});b.citations=jobs.citationCatalogue(b.sources);
 const s=jobs.makeReviewSchema(b),ids=s.properties.readingAssessment.properties.observations.items.properties.evidence.items.properties.citationId.enum;
 assert.deepEqual(ids,b.citations.slice(0,2).map(c=>c.citationId));assert.equal(s.properties.issues.items.properties.evidence.items.properties.citationId.enum.length,3);
 const bad=report(b);assert.throws(()=>jobs.resolveReview(bad,b),/reading_assessment_invalid_evidence/);
});
test('large citation catalogues keep a compact native schema and still reject invented IDs',()=>{
 const b=bundle();b.citations=Array.from({length:1000},(_,i)=>({...b.citations[0],citationId:'c'+String(i+1).padStart(5,'0')}));
 const schema=jobs.makeReviewSchema(b);assert.equal(schema.properties.issues.items.properties.evidence.items.properties.citationId.enum,undefined);assert(JSON.stringify(schema).length<10000);
 const valid=report(b);assert.equal(jobs.resolveReview(valid,b).issues.length,0);valid.readingAssessment.observations[0].evidence=[{citationId:'c99999'}];assert.throws(()=>jobs.resolveReview(valid,b),/citation_unknown/);
});

test('legacy frozen creation binding remains byte-for-byte compatible with the prior protocol',()=>{
 const s=scene();delete s.craftContract;const snap=creation.snapshot(s,[]),i=snap.input;
 assert.equal(i.verificationNotes,undefined);assert.equal(i.writingContract,undefined);
 const original=creation.digest({id:s.id,novelId:s.novelId,conversationId:s.conversationId,ownerRunId:s.ownerRunId,generation:s.generation,facts:{recorder:i.recorder,personalBaselines:i.personalBaselines,referenceContext:i.referenceContext,scene:i.scene},style:i.referenceContext.sharedSources.find(x=>x.resourceRef==='style:memory'),requirements:s.taskConstraints,directions:s.userDirections||[],instructions:s.instructionVersion,inputVersion:3});
 assert.equal(snap.binding,original);
});

test('a pure reading rejection cannot authorize factual replay',()=>{
 const raw={readingAssessment:{decision:'revise'},issues:[],revisionRoute:{target:'replay',fromRound:1,reason:'段落破碎'}};
 assert.deepEqual(craft.constrainRevisionRoute(raw).revisionRoute,{target:'writer',fromRound:0,reason:'本版只有表达审查要求返修，没有改变演绎事实的硬问题；交原writer按引用改善。'});
 const factual={readingAssessment:{decision:'revise'},issues:[{severity:'hard',category:'knowledge'}],revisionRoute:{target:'replay',fromRound:1,reason:'需要改变知情'}};assert.equal(craft.constrainRevisionRoute(factual).revisionRoute.target,'replay');
});
