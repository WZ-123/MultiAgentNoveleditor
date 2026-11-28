'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
async function main(){
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-author-chain-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const rp=require('../src/main/codex-runtime/roleplaySession'),store=require('../src/main/store/roleplaySessions'),runs=require('../src/main/store/chatRuns'),data=require('../src/main/store/novelData');
 const novel=await require('../src/main/store/novels').createNovel({title:'作者交接',dir:path.join(temp,'novel')});
 await data.writeChapterWithMeta(novel.dir,'chapter-001.md','正式正文。\n',{}, {baseContent:''});
 await data.writeCharacter(novel.dir,{id:'a',name:'甲',personality:'谨慎'});await data.writeStyleMemory(novel.dir,'关键判断展开，重复过程可以概述。');
 const workspace=await require('../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel,path.join(temp,'workspace'));
 const run={runId:'author-chain',conversationId:'conversation',novelId:novel.id,entry:novel,workspace,workspaceRoot:workspace.root,creationProtocolVersion:0,executionMode:'roleplay',status:'running',requestText:'写出甲的选择，自主组织详略，不能逐条复述事件。',items:[],taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({writingMode:'roleplay',operation:'roleplay',participantCharacterRefs:['character:a'],targetResourceRefs:['chapter:chapter-001.md'],savePolicy:'project'})};
 const persist=async()=>runs.save({...run,entry:undefined,workspace:undefined,version:(run.version=(run.version||0)+1)});
 let count=0;const pass=name=>{count++;console.log('PASS author-chain '+name);};
 let host,reviewHost;
 try{
  const s=await rp.createSession(run);s.chapterResourceRef='chapter:chapter-001.md';s.participants=[{characterRef:'character:a',name:'甲',selfFacts:[],subjectiveBaseline:[],memory:null}];s.ended=true;s.round=1;s.scene='交谈完成';
  s.events=[{id:'e1',round:1,origin:'speech',occurred:true,description:'人物1说：“我不去。”',sourceStepId:'step',actorRef:'character:a'}];
  s.perceptions=[{id:'p1',eventId:'e1',recipient:'character:a',round:1,description:s.events[0].description,channel:'hearing'},{id:'p2',eventId:'e1',recipient:'character:a',round:1,description:'只听清“不去”',channel:'hearing'}];
  s.rounds=[{number:1,proposals:{'character:a':{proposalId:'proposal',privateIntent:'保持距离',emotion:'迟疑',steps:[{id:'step',kind:'speak',target:'',text:'我不去。'},{id:'unpublished',kind:'act',text:'想要离开'}]}}}];
  const frozen=JSON.stringify(s),input=require('../src/main/codex-runtime/roleplayAuthorInput').authorInput(s,[{characterRef:'character:a',name:'甲',handle:'人物1'}]);
  assert.equal(JSON.stringify(s),frozen);assert.deepEqual(input.recorder.chronology,['e1']);assert.equal(input.recorder.records.speech.e1.perceptions[0].descriptionFromEvent,true);assert.equal(input.recorder.records.speech.e1.perceptions[1].description,'只听清“不去”');assert.equal(input.recorder.choices[0].proposals['character:a'].steps[0].textFromEventId,'e1');assert.equal(input.recorder.choices[0].proposals['character:a'].steps[1].text,'想要离开');
  assert.equal(input.recorder.choices[0].proposals['character:a'].privateIntent,'');assert.equal(input.confirmedEvents,undefined);pass('linked recorder preserves chronology, partial hearing and unpublished attempts without repeated canonical text or private leakage');
  assert.ok(require('../src/main/codex-runtime/roleplayAuthorInput').authorInput({...s,authorInputVersion:undefined},[]).confirmedEvents);pass('frozen legacy scene still receives its legacy input');
  const authorInputs=[];let reviewCount=0;
  const service={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),preparationControllers:new Map(),_emitEvent(){},_checkpointRun:persist,_syncDeclaredRequirements:async()=>{},runOneShot:async options=>{
   await options.onStarted?.({runId:'child',threadId:'thread',turnId:'turn'});
   if(options.purpose==='roleplay_author'){const i=JSON.parse(options.text);authorInputs.push(i);return {text:JSON.stringify({content:i.previousProse?'甲把邀请推了回去。“我不去。”\n':'甲拿杯，喝水，放杯，坐下。“我不去。”\n',needsReplay:false,feedback:'',fromRound:0})};}
   if(options.purpose==='roleplay_memory_guidance')return {text:JSON.stringify({'character:a':[]})};
   if(options.purpose==='roleplay_memory')return {text:'{"entries":[]}'};
   assert.equal(options.purpose,'writing_candidate_review');assert.ok(options.text.includes('关键判断展开'));reviewCount++;
   const citationId=options.outputSchema.properties.issues.items.properties.evidence.items.properties.citationId.enum[0];
   const c=options.text.match(/"citationId":"(c\d+)","text":"甲/)[1];
   return {text:JSON.stringify({readingAssessment:require('./fixtures/reading-assessment.cjs')(options),decision:'ready',summary:'对照叙事要求及文风检查。',narrativeAssessment:{focus:'人物的选择',expanded:[{citationId:c}],compressed:[],decision:reviewCount===1?'revise':'ready',rationale:'第一版仍为动作清单，第二版改变叙事组织。',revisionGoal:reviewCount===1?'重新组织叙事重心。':''},issues:[],resolutions:[],reviews:options.outputSchema.properties.reviews.items.properties.resourceRef.enum.map(resourceRef=>({resourceRef,aspects:resourceRef.startsWith('chapter:')?['style']:['character'],conclusion:'已核对本版。',limitations:[]}))}),modelId:'fixture'};
  }};
  await persist();await rp.execute(service,run,s,new AbortController());assert.equal(s.status,'ready',s.error);const first=s.candidate.contents[s.chapterResourceRef];
  host=rp.attachHost(service);reviewHost=require('../src/main/codex-runtime/narrativeReviewHost').attachJobHost(service);
  let tools=require('../src/main/mcp/writingTools');
  if(process.env.MANA_AUTHOR_CHAIN_BASELINE){
   const Module=require('node:module'),filename=require.resolve('../src/main/mcp/writingTools');const baseline=new Module(filename,module);baseline.filename=filename;baseline.paths=module.paths;
   baseline._compile(await fs.readFile(path.resolve(process.env.MANA_AUTHOR_CHAIN_BASELINE),'utf8'),filename);tools=baseline.exports;
  }
  const ctx={novel,novelDir:novel.dir,expectedRunId:run.runId,runId:run.runId};
  const tool=tools.WRITING_TOOLS.find(t=>t.name==='prepare_novel_patch');
  const draft=(await tool.handler({roleplaySessionId:s.id,roleplayRevision:s.candidate.revision},ctx)).structuredContent;
  assert.equal(draft.status,'candidate_revision_required');assert.equal(draft.patch,undefined);
  assert.ok(draft.candidateReview.report.issues.some(i=>i.category==='narrative_structure'&&i.contradiction.includes('重心')));
  if(!process.env.MANA_AUTHOR_CHAIN_BASELINE){assert.match(draft.instruction,/revise_roleplay/);assert.ok(!draft.instruction.includes('preparationId加changes'));}
  else console.log('BASELINE_REVIEW_INSTRUCTION '+draft.instruction);
  pass('independent style review returns cited feedback to the role author, withholds patch and carries actual style source');
  await rp.request(run,'revise',{feedback:JSON.stringify(draft.candidateReview),replay:false});
  let revised;for(let i=0;i<300;i++){revised=await store.get(s.id);if(revised.status==='ready')break;await new Promise(r=>setTimeout(r,20));}
  assert.equal(revised.status,'ready',revised.error);assert.equal(authorInputs.at(-1).previousProse,first);assert.ok(JSON.stringify(authorInputs.at(-1).feedback).includes('动作清单'));assert.deepEqual(revised.events,s.events);pass('real host revise passes previous prose and specific feedback to a new author call without replaying events');
  const args={preparationId:draft.preparationId,roleplaySessionId:s.id,roleplayRevision:revised.candidate.revision};
  await assert.rejects(tools.prepareNovelPatch({...args,expectedRevision:999},ctx),{code:'preparation_revision_changed'});
  const next=(await tool.handler(args,ctx)).structuredContent;assert.equal(next.candidateReview.decision,'ready');assert.ok(next.patch.includes('邀请'));assert.ok(!next.patch.includes('甲拿杯'));assert.equal(reviewCount,2);assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'正式正文。\n');pass('new author revision replaces stale preparation bytes, receives a new review, preserves stale-version rejection and leaves formal content unchanged');
  const native=service.runOneShot;service.runOneShot=async options=>{const r=await native(options);const value=JSON.parse(r.text);delete value.narrativeAssessment;return {...r,text:JSON.stringify(value)};};run.candidateReviews=[];
  const evidence=Object.entries(revised.candidate.contents).map(([resourceRef,afterContent])=>({resourceRef,afterContent,mode:workspace.snapshots.has(resourceRef)?'replace':'create'}));
  await assert.rejects(require('../src/main/codex-runtime/candidateDelivery').reviewNativeCandidate(service,run,evidence),{code:'candidate_review_invalid'});service.runOneShot=native;pass('missing narrative assessment cannot be treated as review success');
  await data.writeStyleMemory(novel.dir,'并发变更文风');await assert.rejects(rp.candidateFor(run,s.id,revised.candidate.revision),{code:'roleplay_sources_changed'});pass('style version change invalidates the authored candidate');
  console.log('author-chain: '+count+' tests passed');
 }finally{host?.stop();await host?.settled();await reviewHost?.();await fs.rm(temp,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
