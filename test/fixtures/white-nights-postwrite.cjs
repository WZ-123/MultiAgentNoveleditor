'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const OLD=path.resolve(__dirname,'../../artifacts/chat-chain-audit/natural-fiction-2026-10-24/live');
module.exports.prepare=require('./white-nights-craft.cjs').prepare;
module.exports.run=async({service,novel,temp,out,save,win,receipt,setCase})=>{
 assert(!win.isVisible());assert(win.webContents.isAudioMuted());
 const data=require('../../src/main/store/novelData'),runs=require('../../src/main/store/chatRuns'),creation=require('../../src/main/codex-runtime/roleplayCreation');
 const route=await require('../../src/main/modelConfig').activeRoute();assert.equal(route.model.id,'gpt-6-luna');assert.equal(route.reasoningEffort,'max');
 const old=JSON.parse(await fs.readFile(path.join(OLD,'style-composition-writer-session.json'),'utf8'));
 const style=await fs.readFile(path.join(OLD,'style-memory.txt'),'utf8');await data.writeStyleMemory(novel.dir,style);
 await data.writeChapterWithMeta(novel.dir,'chapter-000.md','',{}, {baseContent:await data.readChapter(novel.dir,'chapter-000.md')});
 const request='按《白夜》第一夜的背景、人物关系、固定事件和知情范围，用已批准的荣如德署名中文样本文风写作。保持幻想家第一人称及姑娘独立声音，不引入后续身世或姓名；不照抄译文。现对历史初稿执行全文审查、完整旧稿修订、独立复审，重点看跨段思想承接、情绪推进和人物声音。不以篇幅不足或超长为问题，不凑字或机械合段。';
 const facts=JSON.parse(await fs.readFile(path.join(OLD,'../facts.json'),'utf8')),notes=JSON.parse(await fs.readFile(path.join(OLD,'../verification-notes.json'),'utf8'));
 receipt.calls=[];receipt.variants=[];receipt.experiment={scope:'同一批历史真实初稿接入相同写后处理，非重新生成初稿、非角色自主重演、非正式批准保存',sourceDirectory:OLD,model:route.model.id,effort:route.reasoningEffort,request,factsHash:creation.digest(facts),styleHash:creation.digest(style),postwriteVersion:require('../../src/main/codex-runtime/postwrite').version};
 const native=service.runOneShot.bind(service);
 service.runOneShot=async o=>{
  assert.equal(o.route.model.id,'gpt-6-luna');assert.equal(o.route.reasoningEffort,'max');
  const row={number:receipt.calls.length+1,purpose:o.purpose,case:receipt.activeCase,isolatedIdentity:!!o.isolatedIdentity,startedAt:new Date().toISOString()};receipt.calls.push(row);await save('call-'+row.number+'-input.json',{text:o.text,identityInstructions:o.identityInstructions,outputSchema:o.outputSchema,purpose:o.purpose});const start=Date.now();
  try{const result=await native(o);row.durationMs=Date.now()-start;row.modelId=result.modelId;row.usage=result.usage||null;await save('call-'+row.number+'-output.json',result);return result;}catch(e){row.error=e.stack;throw e;}finally{await save('result.json',receipt);}
 };
 if(process.env.MANA_LUNA_POSTWRITE_COMPARE_ONLY==='1'){
  const jobs=require('../../src/main/codex-runtime/narrativeReviewJobs'),base=path.join(OLD,'../postwrite/live');
  const key=[['chapter:sample-1.md',path.join(base,'roleplay-final.md')],['chapter:sample-2.md',path.join(OLD,'standard-style-writer-initial.md')],['chapter:sample-3.md',path.join(base,'ordinary-final.md')],['chapter:sample-4.md',path.join(OLD,'style-composition-writer.md')]];
  const sources=await Promise.all(key.map(async([resourceRef,file])=>({resourceRef,kind:'chapter',content:await fs.readFile(file,'utf8')})));
  sources.push({resourceRef:'chapter:reference.md',kind:'chapter',content:await fs.readFile(path.join(OLD,'../first-night-source.txt'),'utf8')});
  const bundle={protocolVersion:5,craftVersion:require('../../src/main/codex-runtime/fictionCraft').version,targets:key.map(x=>x[0]),sources,citations:jobs.citationCatalogue(sources),taskConstraints:{},requestText:'逐篇独立通读四稿并与参考译文比较。实验身份与新旧顺序未知，不猜标签。重点判断跨段思想承接、情绪是否持续变化、幻想家与姑娘声音。引用有作用及有问题的相邻段落，区分相同主题、添加连接词、机械合段与真正叙事推进。说明四稿差异是否明显，哪些位置接近，哪些仍差；特别注意段末反复解释和姑娘话语归属。不得因字数或段数判优劣。不以事实大体完整、审查ready或已返修代替阅读效果。rationale给出有依据的相互比较，不只分别泛评。',taskRequestText:request,priorFindings:[]};
  await save('blind-key.json',key);await save('review-input.json',bundle);receipt.activeCase='blind-comparison';setCase(receipt.activeCase);
  const response=await service.runOneShot({text:jobs.reviewInput(bundle),identityInstructions:require('../../src/main/codex-runtime/executionPrinciples').narrativeReviewInstructions,outputSchema:jobs.makeReviewSchema(bundle),readOnly:true,isolatedIdentity:true,purpose:'writing_candidate_review',route});
  const report=jobs.resolveReview(JSON.parse(response.text),bundle);await save('review.json',report);receipt.passed=true;await save('result.json',receipt);return;
 }
 const constraints=require('../../src/main/codex-runtime/taskLedger').normalizeTaskConstraints;
 const facade=run=>({activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),preparationControllers:new Map(),_emitEvent(){},_syncDeclaredRequirements:async()=>{},_checkpointRun:async()=>runs.save({...run,entry:undefined,workspace:undefined,version:(run.version=(run.version||0)+1)}),runOneShot:service.runOneShot.bind(service)});
 const make=async(mode)=>{const name=mode+'-postwrite';const run={runId:name,conversationId:name,novelId:novel.id,entry:novel,status:'running',executionMode:mode,creationProtocolVersion:1,route,items:[],requestText:request,taskRequestText:request,editorContext:{resourceRef:'chapter:chapter-002.md'},taskConstraints:constraints({operation:mode==='roleplay'?'roleplay':'write',writingMode:mode,savePolicy:'project',participantCharacterRefs:['character:a','character:b'],targetResourceRefs:['chapter:chapter-002.md'],narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'},memoryUpdateRequired:false,atomicMemoryWithChapter:false,reviewRequired:true,repairRequired:true})};run.workspace=await require('../../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel,path.join(temp,name));run.workspaceRoot=run.workspace.root;return run;};
 for(const mode of ['ordinary','roleplay']){
  receipt.activeCase=mode;setCase(mode+'-postwrite');const run=await make(mode),host=facade(run),row={mode,formalSave:false};receipt.variants.push(row);
  try{
   if(mode==='ordinary'){
    const initial=JSON.parse(await fs.readFile(path.join(OLD,'call-5-output.json'),'utf8'));const normal=host.runOneShot;
    host.runOneShot=async o=>{if(o.purpose==='writing_preparation'){row.initialReusedFrom='call-5-output.json';return initial;}return normal(o);};
    const payload={text:request+'\n宿主交付素材（事实与核验注释分开，非逐段提纲）：'+JSON.stringify({facts,verificationNotes:notes})};run.requestText=payload.text;run.taskRequestText=payload.text;
    await require('../../src/main/codex-runtime/writingPreparationStage').prepareStage(host,run,require('../../src/main/codex-runtime/ordinaryWriting').preparationInput(payload,run,[],[]));
    row.status=run.preparationStage.phase;await save(mode+'-run.json',{...run,entry:undefined,workspace:undefined});row.postwrite=run.preparationStage.postwrite;
    const material=(await runs.get(run.runId)).writingPreparations[run.preparationStage.candidate.preparationId];await fs.writeFile(path.join(out,mode+'-final.md'),material.contents['chapter:chapter-002.md']);
   }else{
    const rp=require('../../src/main/codex-runtime/roleplaySession'),s=await rp.createSession(run);
    for(const k of ['chapterResourceRef','ended','round','scene','participants','verificationNotes','events','perceptions','rounds','plotPlan','plotProgress'])s[k]=structuredClone(old[k]);
    s.outputs.setup={scene:'历史事实冻结：第一夜'};for(const ref of ['character:a','character:b'])s.outputs['memory:0:'+ref]={entries:[]};
    s.composition=structuredClone(old.composition);const snap=creation.snapshot(s,s.participants.map((p,i)=>({characterRef:p.characterRef,name:p.name,handle:'人物'+(i+1)})));s.creationBinding=snap.binding;
    const key='author:'+creation.digest({binding:snap.binding,composition:s.composition,feedback:s.feedback,previous:undefined});
    const content=await fs.readFile(path.join(OLD,'style-composition-writer.md'),'utf8');s.outputs[key]={content,needsReplay:false,feedback:'',fromRound:0};row.initialReusedFrom='style-composition-writer.md';row.compositionReused=true;
    await rp.execute(host,run,s,new AbortController());row.status=s.status;row.error=s.error;row.postwrite=s.postwrite;await save(mode+'-session.json',s);
    if(s.postwrite)await fs.writeFile(path.join(out,mode+'-final.md'),s.postwrite.content);
    assert.equal(JSON.stringify(s.events),JSON.stringify(old.events),'postwrite changed frozen events');assert.equal(JSON.stringify(s.perceptions),JSON.stringify(old.perceptions),'postwrite changed knowledge');
    row.factsAndKnowledgeUnchanged=true;
   }
  }catch(e){row.error=e.stack;await save(mode+'-failed-run.json',{...run,entry:undefined,workspace:undefined});}
  await save('result.json',receipt);
 }
 receipt.passed=receipt.variants.every(v=>['ready','prepared'].includes(v.status));receipt.finishedAt=new Date().toISOString();await save('result.json',receipt);
};
