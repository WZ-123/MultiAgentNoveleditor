'use strict';
// Literary comparison uses the same original-source frozen recorder in every
// variant. No actor response, enactment or formal save is claimed by this replay.
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const DIR=path.resolve(__dirname,'../../artifacts/chat-chain-audit/natural-fiction-2026-10-24');
module.exports.prepare=require('./white-nights-craft.cjs').prepare;
module.exports.run=async({service,novel,temp,out,save,win,receipt,setCase})=>{
 assert(!win.isVisible());assert(win.webContents.isAudioMuted());
 const data=require('../../src/main/store/novelData'),runs=require('../../src/main/store/chatRuns'),rp=require('../../src/main/codex-runtime/roleplaySession'),creation=require('../../src/main/codex-runtime/roleplayCreation');
 const route=await require('../../src/main/modelConfig').activeRoute();assert.equal(route.model.id,'gpt-6-luna');assert.equal(route.reasoningEffort,'max');
 const facts=JSON.parse(await fs.readFile(path.join(DIR,'facts.json'),'utf8')),notes=JSON.parse(await fs.readFile(path.join(DIR,'verification-notes.json'),'utf8')),style=await fs.readFile(path.join(DIR,'live/style-memory.txt'),'utf8');
 await data.writeStyleMemory(novel.dir,style);await data.writeChapterWithMeta(novel.dir,'chapter-000.md','',{}, {baseContent:await data.readChapter(novel.dir,'chapter-000.md')});
 const request='依照以下同一份原作剧情梗概，用已批准文风写《白夜》第一夜完整小说正文。彼得堡背景，幻想家第一人称，保留孤独自述、城外漫游、运河初见、援助、交谈及约定再见的先后和关键结果。姑娘的内心只能由言行推测。两人本夜不互通姓名，不称她娜斯简卡；不知她等待谁、家庭、年龄、房客或后来剧情；哭泣缘由保密。不添加打人、接吻或爱情表白。幻想家的想象不是实际事件，保留他的冲动、自我辩解和临时修正，勿提前写成通透的旁观者。姑娘有自己的回应、疑虑和边界。自主决定详略与对白，不逐条扩写梗概，不复述验收说明，不照抄原译文。正文写完后必须全文审查、携带完整旧稿修订、再审查；不以篇幅不足为问题，不凑字、机械合段或反复总结。重点看跨段思想承接、情绪推进和人物声音。只交实验稿，不整理记忆或正式保存。\n同一梗概：\n'+facts.map(f=>'['+f.id+'] '+f.description).join('\n')+'\n仅供核验、不得写成旁白：'+JSON.stringify(notes);
 receipt.calls=[];receipt.variants=[];receipt.experiment={scope:'三种写作模式的冻结原作事实回放组件对照；小剧场作者真实调用，但不声称角色自主重演、UI批准保存整链',model:route.model.id,effort:route.reasoningEffort,factsHash:creation.digest(facts),requestHash:creation.digest(request),styleHash:creation.digest(style),request,repetitions:1,monetaryCost:null,startedAt:new Date().toISOString()};
 await save('facts.json',facts);await fs.writeFile(path.join(out,'request.txt'),request);await fs.writeFile(path.join(out,'style-memory.txt'),style);
 const native=service.runOneShot.bind(service);
 service.runOneShot=async o=>{assert.equal(o.route.model.id,'gpt-6-luna');assert.equal(o.route.reasoningEffort,'max');const row={number:receipt.calls.length+1,purpose:o.purpose,case:receipt.activeCase,isolatedIdentity:!!o.isolatedIdentity,startedAt:new Date().toISOString()};receipt.calls.push(row);await save('call-'+row.number+'-input.json',{text:o.text,identityInstructions:o.identityInstructions,outputSchema:o.outputSchema,purpose:o.purpose});const start=Date.now();try{const r=await native(o);row.durationMs=Date.now()-start;row.modelId=r.modelId;row.usage=r.usage||null;await save('call-'+row.number+'-output.json',r);return r;}catch(e){row.error=e.stack;throw e;}finally{row.durationMs=Date.now()-start;await save('result.json',receipt);}};
 const make=async(mode)=>{const name='three-'+mode;const run={runId:name,conversationId:name,novelId:novel.id,entry:novel,status:'running',executionMode:mode,creationProtocolVersion:1,route,items:[],requestText:request,taskRequestText:request,editorContext:{resourceRef:'chapter:chapter-002.md'},explicitTaskConstraints:{memoryUpdateRequired:false,atomicMemoryWithChapter:false},taskConstraints:require('../../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:mode==='ordinary'?'write':'roleplay',writingMode:mode==='ordinary'?'ordinary':'roleplay',savePolicy:'project',participantCharacterRefs:['character:a','character:b'],targetResourceRefs:['chapter:chapter-002.md'],narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'},memoryUpdateRequired:false,atomicMemoryWithChapter:false,reviewRequired:true,repairRequired:true})};run.workspace=await require('../../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel,path.join(temp,name));run.workspaceRoot=run.workspace.root;return run;};
 const facade=run=>({activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),preparationControllers:new Map(),_emitEvent(){},_syncDeclaredRequirements:async()=>{},_checkpointRun:async()=>runs.save({...run,entry:undefined,workspace:undefined,version:(run.version=(run.version||0)+1)}),runOneShot:service.runOneShot.bind(service)});
 const freeze=(s,subset)=>{s.chapterResourceRef='chapter:chapter-002.md';s.ended=true;s.round=1;s.outputs.setup={scene:'原作来源冻结记录回放，不是自主演绎'};s.scene='第一夜相见结束，约定明晚，未互通姓名';s.participants=[{characterRef:'character:a',name:'幻想家',selfFacts:[{id:'self-a',text:'我二十六岁，在彼得堡住了八年，几乎没有熟人。'}],subjectiveBaseline:[]},{characterRef:'character:b',name:'陌生姑娘',selfFacts:[],subjectiveBaseline:[]}];s.verificationNotes=notes;s.events=subset.map(f=>({id:f.id,round:1,origin:'other',description:f.description,occurred:true,actorRef:'character:a'}));s.perceptions=s.events.map((e,i)=>({id:'p'+i,eventId:e.id,recipient:'character:a',round:1,channel:'sight',kind:'observation',description:e.description}));s.rounds=[{number:1,proposals:{}}];s.plotPlan=[];s.plotProgress=[];for(const ref of ['character:a','character:b'])s.outputs['memory:0:'+ref]={entries:[]};};
 for(const mode of (process.env.MANA_THREE_MODES_ONLY?process.env.MANA_THREE_MODES_ONLY.split(','):['ordinary','roleplay','auto_roleplay'])){
  receipt.activeCase=mode;setCase(mode);const row={mode,formalSave:false,callStart:receipt.calls.length};receipt.variants.push(row);const run=await make(mode),host=facade(run);let state;
  try{
   if(mode==='ordinary'){
    await require('../../src/main/codex-runtime/writingPreparationStage').prepareStage(host,run,require('../../src/main/codex-runtime/ordinaryWriting').preparationInput({text:request,editorContext:run.editorContext},run,[],[]));state=run.preparationStage;row.status=state.phase;
   }else{
    const s=await rp.createSession(run);state=s;
    if(mode==='roleplay')freeze(s,facts);
    else{
     // Run the production selector/passage orchestration. Only the theatre
     // executor is replaced by a disclosed frozen-source recorder replay.
     run.roleplay=s;
     await require('../../src/main/codex-runtime/automaticRoleplay').prepare({service:host,run,s,controller:new AbortController(),live:()=>{},checkpoint:async()=>{await save(mode+'-checkpoint.json',s);},executeTheatre:async(childHost,childRun,child,controller)=>{
      assert.equal(s.automaticPlan.interactions.length,1,'first-night frozen archive covers one continuous encounter only');
      const scene=s.automaticPlan.interactions.find(x=>childRun.runId.endsWith(':theatre:'+x.id));
      const scope='本场只覆盖与下列开场/结束条件对应的原作交互；前后独白交给标准writer，不重写前文。开场：'+scene.entryState+'；结束：'+scene.exitCondition;
      freeze(child,facts.filter(f=>Number(f.id.slice(1))>=8&&Number(f.id.slice(1))<=52));child.requestText+='\n'+scope;child.archiveOrigin={kind:'original_source_frozen_replay',notAutonomousActors:true};
      await rp.execute(childHost,childRun,child,controller);
     }});
     s.verificationNotes=notes;
    }
    await rp.execute(host,run,s,new AbortController());row.status=s.status;row.error=s.error;await save(mode+'-session.json',s);
   }
   row.postwrite=state.postwrite;row.error=state.error||null;row.passed=['ready','prepared'].includes(row.status);
  }catch(e){row.error=e.stack;row.passed=false;}
  await save(mode+'-state.json',state||{...run,entry:undefined,workspace:undefined});
  // Every draft, including failed or unaccepted versions, remains accessible.
  const post=state?.postwrite; if(post){const ref='chapter:chapter-002.md';const initial=post.initialContent||post.initialContents?.[ref];if(initial)await fs.writeFile(path.join(out,mode+'-initial.md'),initial);for(const [i,v]of(post.revisions||[]).entries()){const body=v.content||v.contents?.[ref];if(body)await fs.writeFile(path.join(out,mode+'-revision-'+(i+1)+'.md'),body);}const final=post.content||post.revisions?.at(-1)?.contents?.[ref];if(final)await fs.writeFile(path.join(out,mode+'-final.md'),final);}
  if(state?.automaticDraft)await fs.writeFile(path.join(out,mode+'-assembled-initial.md'),state.automaticDraft);
  for(const call of receipt.calls.slice(row.callStart))if(['writing_preparation','writing_revision','roleplay_author','automatic_standard_part'].includes(call.purpose)&&!call.error){const raw=JSON.parse(await fs.readFile(path.join(out,'call-'+call.number+'-output.json'),'utf8'));const v=JSON.parse(raw.text),body=v.appendText||v.content||v.changes?.find(x=>x.resourceRef==='chapter:chapter-002.md')?.content;if(body)await fs.writeFile(path.join(out,mode+'-call-'+call.number+'-'+call.purpose+'.md'),body);}
  await save('result.json',receipt);
 }
 receipt.passed=receipt.variants.every(v=>v.passed);receipt.finishedAt=new Date().toISOString();await save('result.json',receipt);
};
