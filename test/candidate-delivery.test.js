'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
async function main(){
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-candidate-delivery-'));
 process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const data=require('../src/main/store/novelData');
 const novel=await require('../src/main/store/novels').createNovel({title:'候选交付',dir:path.join(temp,'novel')});
 const {readResource}=require('../src/main/mcp/novelResources');
 const {hash}=require('../src/main/codex-runtime/contracts');
 const delivery=require('../src/main/codex-runtime/candidateDelivery');
 const baseline={events:[{id:'a',description:'Original value\nwith a line break',nested:{kept:true}}]};
 const view=delivery.beforeView([{resourceRef:'timeline:all',mode:'replace',beforeContent:JSON.stringify(baseline,null,2),afterContent:'NEW_CANDIDATE_ONLY_IN_SOURCES'},{resourceRef:'chapter:x',mode:'replace',beforeContent:'Original prose\n\nsecond paragraph',afterContent:'NEW_PROSE_ONLY_IN_SOURCES'}]);
 assert.deepEqual(view[0].beforeData,baseline);assert.equal(view[1].beforeContent,'Original prose\n\nsecond paragraph');assert(!JSON.stringify(view).includes('ONLY_IN_SOURCES'));
 const before=[{id:'a',kept:'UNCHANGED',value:null,removed:2},{id:'b',nested:{x:1}}],after=[{id:'a',kept:'UNCHANGED',value:3,added:null},{id:'b',nested:{x:2}}];
 const fields=delivery.beforeView([{resourceRef:'timeline:all',beforeContent:JSON.stringify(before),afterContent:JSON.stringify(after)}])[0].changedFields;
 assert.equal(fields.length,4);assert(!JSON.stringify(fields).includes('UNCHANGED'));const restored=structuredClone(after);
 for(const f of fields){let target=restored;for(const key of f.path.slice(0,-1))target=target[key];const key=f.path.at(-1);if(f.before.exists)target[key]=f.before.value;else delete target[key];}
 assert.deepEqual(restored,before,'field view retains every original value and distinguishes absent from null');
 const original='她停在门外。\n';const candidate='她敲了两下门，侧过脸笑了。\n';
 const ref='chapter:chapter-001.md';
 await data.writeChapterWithMeta(novel.dir,'chapter-001.md',original,{}, {baseContent:''});
 const source=await readResource(novel,ref);
 const evidence=[{resourceRef:ref,mode:'replace',beforeHash:source.sourceHash,afterHash:hash(candidate),beforeContent:original,afterContent:candidate}];
 let responseMode='revise',calls=0,delay;
 const events=[];
 const service={activeRuns:new Map(),preparationControllers:new Map(),_checkpointRun:async()=>{},_emitEvent:e=>events.push(e),runOneShot:async args=>{
  calls++;assert.equal(args.readOnly,true);assert.equal(args.purpose,'writing_candidate_review');assert.ok(args.text.includes(candidate.trim())&&args.text.includes(original.trim()));
  assert.equal(args.identityInstructions,require('../src/main/codex-runtime/executionPrinciples').narrativeReviewInstructions);
  if(delay)await delay;
  const citationId=args.outputSchema.properties.issues.items.properties.evidence.items.properties.citationId.enum[0];
  const raw={readingAssessment:require('./fixtures/reading-assessment.cjs')(args),decision:responseMode,summary:'按当前候选的具体表达提出意见。',issues:responseMode==='revise'?[{affectedResourceRefs:[ref],category:'style',severity:'preference',contradiction:'需要更贴近人物当下的表达。',evidence:[{citationId}]}]:[],resolutions:[],reviews:[{resourceRef:ref,aspects:['style','character'],conclusion:'已对照原文和用户要求。',limitations:['片段评阅不能代替全书判断。']}]};
  if(responseMode==='invalid')raw.reviews[0].aspects=['character'];
  return {text:JSON.stringify(raw),modelId:'fixture'};
 }};
 const fresh=id=>{const run={runId:id,entry:novel,requestText:'请修改对白',taskConstraints:{requiredReadResourceRefs:[]},items:[],workspace:{snapshots:new Map([[ref,source]])}};service.activeRuns.set(id,run);return run;};
 let count=0;const pass=name=>{count++;console.log('PASS candidate-delivery '+name);};
 try{
  const run=fresh('review');const first=await delivery.reviewNativeCandidate(service,run,evidence);
  assert.equal(first.decision,'revise');assert.equal(first.report.issues[0].evidence[0].quote,candidate.trim());
  assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),original);pass('reviews exact unsaved bytes with resolved citations and no writes');
  await delivery.reviewNativeCandidate(service,run,evidence);assert.equal(calls,1);pass('same immutable candidate reuses the actual opinion');
  responseMode='ready';const revised='她笑了：“让我一直等着？”\n';
  service.runOneShot=async args=>({text:JSON.stringify({readingAssessment:require('./fixtures/reading-assessment.cjs')(args),decision:'ready',summary:'可供用户审阅。',issues:[],resolutions:[],reviews:[{resourceRef:ref,aspects:['style'],conclusion:'当前候选意见。',limitations:[]}]}),modelId:'fixture'});
  const second=await delivery.reviewNativeCandidate(service,run,[{...evidence[0],afterContent:revised,afterHash:hash(revised)}]);
  assert.notEqual(second.key,first.key);assert.equal(second.decision,'ready');pass('changed candidate requires a new version-bound review');
  await data.writeChapterWithMeta(novel.dir,'chapter-001.md','外部修改。\n',{}, {baseContent:original});
  await assert.rejects(delivery.assertDependencies(novel,second.dependencies),e=>e.code==='candidate_review_stale');
  await assert.rejects(delivery.reviewNativeCandidate(service,fresh('stale'),evidence),e=>e.code==='candidate_review_stale');pass('changed formal source invalidates review and cannot reach approval');
  await data.writeChapterWithMeta(novel.dir,'chapter-001.md',original,{}, {baseContent:'外部修改。\n'});
  const theatreRun=fresh('replayed-theatre');
  const deferred='chapter:chapter-000.md', retained='chapter:chapter-000a.md';
  await data.writeChapterWithMeta(novel.dir,'chapter-000a.md','子场查阅的前文。',{}, {baseContent:''});
  const retainedDocument=await readResource(novel,retained);
  const session={id:'replayed-session',ownerRunId:theatreRun.runId,novelId:novel.id,protocolVersion:7,
   revision:1,generation:1,status:'ready',round:2,rounds:[],events:[],participants:[],taskConstraints:{},
   chapterResourceRef:ref,candidate:{revision:1,contents:{[ref]:candidate}},context:{sharedSources:[],actors:[],deferredChapterRefs:[deferred,retained]},
   sources:[{resourceRef:deferred,hash:'former-version'},{resourceRef:retained,hash:retainedDocument.sourceHash}],
   theatres:[{id:'accepted-first-scene',session:{sources:[{resourceRef:retained,hash:retainedDocument.sourceHash}],consumedSources:[retained],context:{deferredChapterRefs:[retained]}}}]};
  session.narrativeState=require('../src/main/codex-runtime/narrativeState').create(session);
  await require('../src/main/store/roleplaySessions').save(session);
  theatreRun.roleplay={id:session.id};theatreRun.roleplayCandidateRevision=1;
  const readyResponse=service.runOneShot;
  service.runOneShot=async args=>{
   const response=await readyResponse(args),raw=JSON.parse(response.text);
   raw.narrativeAssessment={focus:'敲门',expanded:[],compressed:[],decision:'ready',rationale:'动作与当前对话一致。',revisionGoal:''};
   return {...response,text:JSON.stringify(raw)};
  };
  const theatreReview=await delivery.reviewNativeCandidate(service,theatreRun,evidence);
  assert.equal(theatreReview.decision,'ready');
  assert(!theatreReview.dependencies.some(d=>d.resourceRef===deferred));
  assert(theatreReview.dependencies.some(d=>d.resourceRef===retained&&d.hash===retainedDocument.sourceHash));
  theatreRun.taskConstraints.requiredReadResourceRefs=[deferred];
  await assert.rejects(delivery.reviewNativeCandidate(service,theatreRun,evidence),e=>e.code==='ENOENT');
  theatreRun.taskConstraints.requiredReadResourceRefs=[];
  await data.writeChapterWithMeta(novel.dir,'chapter-000a.md','子场前文已变。',{}, {baseContent:'子场查阅的前文。'});
  await assert.rejects(delivery.assertDependencies(novel,theatreReview.dependencies),e=>e.code==='candidate_review_stale');
  pass('replayed candidate skips an unused missing chapter and binds the chapter actually read by a retained scene');
  service.runOneShot=async args=>({text:JSON.stringify({readingAssessment:require('./fixtures/reading-assessment.cjs')(args),decision:'ready',summary:'缺文风检查',issues:[],resolutions:[],reviews:[{resourceRef:ref,aspects:['character']}]}),modelId:'fixture'});
  await assert.rejects(delivery.reviewNativeCandidate(service,fresh('invalid'),evidence),e=>e.code==='candidate_review_invalid');pass('incomplete review is surfaced and never treated as ready');
  let release,entered;const waiting=new Promise(r=>entered=r);delay=new Promise(r=>release=r);
  service.runOneShot=async()=>{entered();await delay;return {text:'{}'};};
  const stopped=fresh('stopped');const pending=delivery.reviewNativeCandidate(service,stopped,evidence);await waiting;
  stopped.interruptionRequested=true;service.preparationControllers.get(stopped.runId).abort();release();
  await assert.rejects(pending,e=>e.code==='turn_interrupted');assert.equal(stopped.candidateReviews,undefined);pass('late review after stop cannot publish an opinion');
  // Real MCP tool wrapper -> existing job host -> independent opinion -> tool
  // result. No native approval RPC can discard the author's revision feedback.
  const staged=fresh('staged');
  staged.preparationStage={phase:'prepared'};
  staged.taskConstraints=require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({});
  staged.workspace=await require('../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel,path.join(temp,'workspaces'));
  service._syncDeclaredRequirements=async()=>{};
  await require('../src/main/store/chatRuns').save({runId:staged.runId,novelId:novel.id,status:'running',version:1,workspaceRoot:staged.workspace.root,taskConstraints:staged.taskConstraints});
  await require('../src/main/mcp/readVersionReceipts').rememberReadVersion({novel},{resourceRef:ref,hash:source.sourceHash});
  let reviewCount=0;
  service.runOneShot=async args=>{
    assert.equal(args.purpose,'writing_candidate_review');
    reviewCount++;const citationId=args.outputSchema.properties.issues.items.properties.evidence.items.properties.citationId.enum[0];
    return {text:JSON.stringify({readingAssessment:require('./fixtures/reading-assessment.cjs')(args),decision:reviewCount===1?'revise':'ready',summary:'具体候选表达建议',issues:reviewCount===1?[{affectedResourceRefs:[ref],category:'style',severity:'preference',contradiction:'请减少解释性的动作，保留人物发问。',evidence:[{citationId}]}]:[],resolutions:[],reviews:[{resourceRef:ref,aspects:['style'],conclusion:'已检查当前候选',limitations:[]}]}),modelId:'fixture'};
  };
  const stopHost=require('../src/main/codex-runtime/narrativeReviewHost').attachJobHost(service);
  try {
    const tool=require('../src/main/mcp/writingTools').WRITING_TOOLS.find(item=>item.name==='prepare_novel_patch');
    const firstDraft=(await tool.handler({changes:[{resourceRef:ref,content:candidate}]},{novel,novelDir:novel.dir})).structuredContent;
    assert.equal(firstDraft.status,'candidate_revision_required');assert.equal(firstDraft.patch,undefined);
    assert.ok(firstDraft.candidateReview.report.issues[0].contradiction.includes('保留人物发问'));
    const finalDraft=(await tool.handler({preparationId:firstDraft.preparationId,changes:[{resourceRef:ref,content:revised}]},{novel,novelDir:novel.dir})).structuredContent;
    assert.equal(finalDraft.preparedOnly,true);assert.ok(finalDraft.patch.includes(revised.trim()));
    assert.equal(finalDraft.preparationRevision,firstDraft.preparationRevision+1);assert.equal(reviewCount,2);
    assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),original);
    pass('MCP returns concrete revision feedback without a patch, then reviews changed bytes before releasing a patch');
  }finally{await stopHost();}
  console.log('candidate-delivery: ok ('+count+' scenarios)');
 }finally{await fs.rm(temp,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
