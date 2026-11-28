'use strict';
// Seed only the recorder, then exercise the production author, preparation,
// independent review and revise rendezvous. Memory generation is a fixture;
// neither approval nor a formal transaction is simulated as a live-model pass.
module.exports=async function({nativeService,novel,temp,out,name,input,save,literalDraft=false}){
 const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
 const rp=require('../../src/main/codex-runtime/roleplaySession'),store=require('../../src/main/store/roleplaySessions'),runs=require('../../src/main/store/chatRuns');
 const route=await require('../../src/main/modelConfig').activeRoute();
 const workspace=await require('../../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel,path.join(temp,name+'-workspace'));
 const run={runId:'live-'+name,conversationId:'writer-chain-'+name,novelId:novel.id,entry:novel,workspace,workspaceRoot:workspace.root,route,creationProtocolVersion:0,executionMode:'roleplay',status:'running',requestText:input.narrativeBrief.request,items:[],explicitTaskConstraints:{memoryUpdateRequired:false,atomicMemoryWithChapter:false},taskConstraints:require('../../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({...input.narrativeBrief.taskConstraints,writingMode:'roleplay',operation:'roleplay',participantCharacterRefs:['character:a','character:b'],targetResourceRefs:['chapter:chapter-002.md'],savePolicy:'project',memoryUpdateRequired:false,atomicMemoryWithChapter:false})};
 const row={name,component:true,syntheticRecorder:true,memoryGeneration:'fixture_empty_entries',versions:[],eventCount:input.confirmedEvents.length,styleSampleProvided:true,passed:false};
 const persist=async()=>runs.save({...run,entry:undefined,workspace:undefined,version:(run.version=(run.version||0)+1)});
 let call=0;
 const facade={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),preparationControllers:new Map(),emit(){},_emitEvent(){},_syncDeclaredRequirements:async()=>{},_checkpointRun:persist,
  runOneShot:async options=>{
   if(options.purpose==='roleplay_memory_guidance')return {text:JSON.stringify({'character:a':[],'character:b':[]})};
   if(options.purpose==='roleplay_memory')return {text:'{"entries":[]}'};
   if(options.purpose==='roleplay_author')await save(name+'-author-input-'+(++call)+'.json',JSON.parse(options.text));
   return nativeService.runOneShot(options);
  }};
 const session=await rp.createSession(run);
 session.chapterResourceRef='chapter:chapter-002.md';session.ended=true;session.round=1;session.scene='南星离开，北辰保住报酬。';session.outputs.setup={scene:'两位成年人在茶馆相对而坐。'};
 session.participants=input.cast.map(p=>({...p,selfFacts:[],subjectiveBaseline:[],memory:null}));
 session.events=input.confirmedEvents;session.perceptions=input.personalPerceptions;session.plotPlan=input.plotPlan;session.plotProgress=input.plotProgress;session.rounds=input.actualResponses;
 if(literalDraft){session.outputs['author:0']={content:input.confirmedEvents.map(e=>e.description).join('\n'),needsReplay:false,feedback:'',fromRound:0};row.initialDraft='fixture_literal_recorder_not_a_model_generation';}
 let host,stopReview;
 const original=await require('../../src/main/store/novelData').readChapter(novel.dir,'chapter-002.md');
 try{
  await persist();await rp.execute(facade,run,session,new AbortController());assert.equal(session.status,'ready',session.error);
  host=rp.attachHost(facade);stopReview=require('../../src/main/codex-runtime/narrativeReviewHost').attachJobHost(facade);
  let current=session,priorPreparation;
  const tool=require('../../src/main/mcp/writingTools').WRITING_TOOLS.find(t=>t.name==='prepare_novel_patch');
  for(let revision=0;revision<3;revision++){
   const content=current.candidate.contents[current.chapterResourceRef];
   await fs.writeFile(path.join(out,name+'-v'+(revision+1)+'.md'),content);
   const args={roleplaySessionId:current.id,roleplayRevision:current.candidate.revision,...(priorPreparation?{preparationId:priorPreparation}:{})};
   const draft=(await tool.handler(args,{novel,novelDir:novel.dir,expectedRunId:run.runId,runId:run.runId})).structuredContent;
   const review=draft.candidateReview;
   row.versions.push({revision:current.candidate.revision,content,review,preparationId:draft.preparationId,patchReleased:!!draft.patch});await save(name+'-chain.json',row);
   if(review.decision==='ready'){row.passed=true;break;}
   assert.equal(draft.patch,undefined);assert.match(draft.instruction,/revise_roleplay/);
   if(revision===2)break;
   priorPreparation=draft.preparationId;
   await rp.request(run,'revise',{feedback:JSON.stringify({summary:review.summary,report:review.report}),replay:false});
   const start=Date.now();
   while(Date.now()-start<600000){current=await store.get(session.id);if(['ready','failed','paused','interrupted'].includes(current.status))break;await new Promise(r=>setTimeout(r,200));}
   assert.equal(current.status,'ready',current.error);assert.deepEqual(current.events,session.events);
  }
  assert.equal(await require('../../src/main/store/novelData').readChapter(novel.dir,'chapter-002.md'),original);
  row.formalContentUnchanged=true;row.ledgerUnchanged=true;row.sessionId=session.id;
  await save(name+'-session.json',await store.get(session.id));await save(name+'-chain.json',row);return row;
 }finally{host?.stop();await host?.settled();await stopReview?.();facade.activeRuns.delete(run.runId);}
};
