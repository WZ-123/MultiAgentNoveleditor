'use strict';
const { summary } = require('../../src/main/codex-runtime/roleplayProgress');
module.exports=async function({service,novel,temp,out,save,setCase,receipt}){
 const fs=require('node:fs/promises'),path=require('node:path');
 const rp=require('../../src/main/codex-runtime/roleplaySession'),profiles=require('../../src/main/import/styleProfile'),data=require('../../src/main/store/novelData');
 const route=await require('../../src/main/modelConfig').activeRoute();
 if(route.model.id!=='gpt-6-luna'||route.reasoningEffort!=='max')throw Error('matrix requires explicit gpt-6-luna/max');
 const manifest={model:route.model.id,effort:route.reasoningEffort,dimensions:['信息揭示','停留位置','概述范围','收束','阅读体验','事实保真'],repetitions:2,styles:['none','aq','qing'],architectures:['writer','composition_writer'],failuresRetained:true,scope:'synthetic recorder; real extraction/composition/writer/review; not real enactment',tokenUsage:'record usage when supplied by runtime; null means unavailable',monetaryCost:'not exposed; no fabricated estimate',cases:[]};
 await save('matrix-manifest.json',manifest);
 async function finish(){manifest.generationPassed=manifest.cases.every(c=>c.passed);manifest.reviewFlowPassed=manifest.cases.every(c=>!c.reviewError&&!c.revisionError);manifest.literaryDecision='manual_assessment_required';manifest.completedAt=new Date().toISOString();await save('matrix-manifest.json',manifest);return manifest;}
 const styles={none:''};
 for(const name of ['aq','qing']){
  setCase('extract-'+name);const source=await fs.readFile(path.join(__dirname,'../../artifacts/style-imitation-audit/sources/'+name+'-training.txt'),'utf8');
  const reuse=process.env.MANA_MATRIX_STYLE_REUSE;let result;if(reuse){result=JSON.parse(await fs.readFile(path.join(reuse,'style-'+name+'.json'),'utf8'));if(result.styleProfile.sourceHash!==profiles.hash(source))throw Error('reused style source changed');manifest.reusedStylesFrom=reuse;}else result=await require('../../src/main/import/styleAnalysis').extractStyle(source,{onRound:r=>save('extract-'+name+'-'+r.taskId+'-'+r.turnId+'.json',r)});
  styles[name]=result.output;await save('style-'+name+'.json',result);await fs.writeFile(path.join(out,'style-'+name+'.md'),profiles.readProfile(result.output).body);
 }
 async function generate(style,architecture,repetition,{dense=false,otherScene=false}={}){
  const name=[style,architecture,repetition,dense?'dense':'normal',otherScene?'other':'tea'].join('-');setCase(name);
  await data.writeStyleMemory(novel.dir,styles[style]);
  const request=otherScene?'用约300至450字写一场完整小说：人物选择与关系变化服务于阅读体验，应用已有文风但不搬用样本情节，保持既定事实。':'将确认事实写成约300至450字的小说场景。北辰利用朋友南星的信任撒谎成功并保住报酬，不加入悔悟、惩罚、和解。自主决定详略、信息揭示和收束，不逐条复述记录。应用项目文风中适用于本场的选择。';
  const run={runId:'matrix-'+name,conversationId:'matrix-'+name,novelId:novel.id,entry:novel,executionMode:'roleplay',status:'running',creationProtocolVersion:1,creationArchitecture:architecture,route,items:[],requestText:request,explicitTaskConstraints:{memoryUpdateRequired:false,atomicMemoryWithChapter:false},taskConstraints:require('../../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',writingMode:'roleplay',savePolicy:'project',participantCharacterRefs:['character:a','character:b'],targetResourceRefs:['chapter:chapter-002.md'],narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'},memoryUpdateRequired:false,atomicMemoryWithChapter:false})};
  run.workspace=await require('../../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel,path.join(temp,name));run.workspaceRoot=run.workspace.root;
  const facade={activeRuns:new Map([[run.runId,run]]),preparationControllers:new Map(),runRecords:new Map(),_emitEvent(){},_checkpointRun:async()=>require('../../src/main/store/chatRuns').save({...run,entry:undefined,workspace:undefined,version:(run.version=(run.version||0)+1)}),async runOneShot(o){if(o.purpose==='roleplay_memory')return {text:'{"entries":[]}'};if(o.purpose==='roleplay_memory_guidance')return {text:'{"character:a":[],"character:b":[]}'};const start=Date.now();try{const r=await service.runOneShot(o);row.calls.push({purpose:o.purpose,durationMs:Date.now()-start,modelId:r.modelId,usage:r.usage||null});await save(name+'-call-'+row.calls.length+'.json',{purpose:o.purpose,text:r.text,threadId:r.threadId,modelId:r.modelId,usage:r.usage||null});return r;}catch(e){row.calls.push({purpose:o.purpose,durationMs:Date.now()-start,error:e.message});throw e;}}};
  const s=await rp.createSession(run);s.chapterResourceRef='chapter:chapter-002.md';s.ended=true;s.round=1;s.outputs.setup={scene:'茶馆交谈'};s.scene='交谈结束';
  s.participants=[{characterRef:'character:a',name:'北辰',selfFacts:[{id:'self-a',text:otherScene?'我知道南星少还一枚钱，决定不追索。':'我知道包裹实际在旧磨坊，想保住报酬。'}],subjectiveBaseline:[]},{characterRef:'character:b',name:'南星',selfFacts:[],subjectiveBaseline:[]}];
  let descriptions=otherScene?['北辰收到旧友南星归还的借款。','南星少还了一枚钱，自称已经还清。','北辰点过钱，知道短了一枚。','北辰没有拆穿，收下钱说两清了。','南星松了口气离开。','北辰把欠条投入炉火，没有追索。']:['北辰与南星坐在茶馆。','南星放下行囊。','北辰端起茶杯。','北辰放下茶杯。','北辰说包裹在东门。','南星问是否确认。','北辰谎称确认过，实际知道在旧磨坊。','南星相信了，说要去东门。','南星提起行囊。','南星离开。','北辰保住全部报酬，将钱袋收好，没有追上去。'];
  if(process.env.MANA_MATRIX_SUPPLEMENTAL==='1'&&!otherScene){
   const atoms=['北辰与南星坐在茶馆。','南星放下行囊。','北辰端起茶杯。','北辰抿了一口茶。','北辰放下茶杯。','北辰说包裹在东门。','南星问是否确认。','北辰谎称确认过，实际知道在旧磨坊。','南星相信了，说要去东门。','南星提起行囊。','南星离开。','北辰保住全部报酬，将钱袋收好，没有追上去。'];
   descriptions=dense?atoms:[atoms[0],atoms[1],atoms.slice(2,5).join(''),...atoms.slice(5,9),atoms.slice(9,11).join(''),atoms[11]];
   run.atomicFactsHash=profiles.hash(JSON.stringify(atoms));
  }else if(dense)descriptions.splice(3,0,'北辰指尖碰到杯柄。','北辰抿茶。','北辰把杯沿移开。','北辰转过杯柄。','南星扶了扶行囊带。');
  s.events=descriptions.map((description,i)=>({id:'event-'+i,round:1,origin:/说|问|谎称/u.test(description)?'speech':'action',description,occurred:true,actorRef:'character:a'}));
  s.perceptions=s.events.map((e,i)=>({id:'perception-'+i,eventId:e.id,recipient:'character:a',round:1,channel:'sight',kind:'observation',description:e.description}));s.rounds=[{number:1,proposals:{}}];s.plotPlan=[];s.plotProgress=[];
  const row={atomicFactsHash:run.atomicFactsHash||null,name,style,architecture,repetition,dense,otherScene,syntheticRecorder:true,startedAt:new Date().toISOString(),calls:[],versions:[]};manifest.cases.push(row);receipt.cases.push(row);await save('matrix-manifest.json',manifest);
  await save(name+'-input.json',{facts:s.events,perceptions:s.perceptions,request,styleHash:profiles.hash(styles[style]),requirements:run.taskConstraints});
  if(process.env.MANA_MATRIX_SEED_REVIEW==='1'){
   const original=JSON.parse(await fs.readFile(path.join(process.env.MANA_MATRIX_SEED_DIR,name+'-session.json'),'utf8'));
   s.candidate={revision:1,contents:original.candidate.contents};s.candidateRevision=1;s.status='ready';s.phase='ready';run.roleplay=summary(s);run.roleplayCandidateRevision=1;row.seededNaturalDraftFrom=path.join(process.env.MANA_MATRIX_SEED_DIR,name+'-session.json');row.compositionSource='recomputed if revision requested';await require('../../src/main/store/roleplaySessions').save(s);await facade._checkpointRun();
  }else await rp.execute(facade,run,s,new AbortController());row.status=s.status;row.error=s.error;row.passed=s.status==='ready';
  if(row.passed){row.content=s.candidate.contents[s.chapterResourceRef];row.versions.push(row.content);await fs.writeFile(path.join(out,name+'.md'),row.content);}
  await save(name+'-session.json',s);await save('matrix-manifest.json',manifest);
  // Review naturally generated prose, then revise through the real host rendezvous.
  if(row.passed&&architecture==='composition_writer'&&repetition===1){
   const review=require('../../src/main/codex-runtime/candidateDelivery');let host;
   try{host=rp.attachHost(facade);let current=s;
    for(let attempt=0;attempt<3;attempt++){
     const evidence=Object.entries(current.candidate.contents).map(([resourceRef,afterContent])=>({resourceRef,afterContent,mode:run.workspace.snapshots.has(resourceRef)?'replace':'create'}));
     const result=await review.reviewNativeCandidate(facade,run,evidence);(row.reviews||=[]).push(result);await save('matrix-manifest.json',manifest);
     if(result.decision==='ready'||attempt===2)break;
     await rp.request(run,'revise',{feedback:JSON.stringify(result.report),target:result.revisionRoute.target,reviewRevision:result.candidateRevision,replay:result.revisionRoute.target==='replay',...(result.revisionRoute.target==='replay'?{fromRound:result.revisionRoute.fromRound}:{})});
     const start=Date.now();do{current=await require('../../src/main/store/roleplaySessions').get(s.id);if(['ready','paused','failed','interrupted'].includes(current.status))break;await new Promise(r=>setTimeout(r,200));}while(Date.now()-start<600000);
     if(current.status!=='ready'){row.revisionError=current.error;break;}row.versions.push(current.candidate.contents[s.chapterResourceRef]);await fs.writeFile(path.join(out,name+'-revision-'+attempt+'.md'),row.versions.at(-1));
    }
   }catch(e){row.reviewError=e.stack;}finally{host?.stop();await host?.settled();}
  }
  row.durationMs=Date.now()-Date.parse(row.startedAt);await save('matrix-manifest.json',manifest);await save('result.json',receipt);return row;
 }
 if(process.env.MANA_MATRIX_OTHER_ONLY==='1'){for(const architecture of manifest.architectures)await generate('aq',architecture,1,{otherScene:true});return finish();}
 if(process.env.MANA_MATRIX_SEED_REVIEW==='1'){for(const style of ['none','aq'])await generate(style,'composition_writer',1);return finish();}
 if(process.env.MANA_MATRIX_SUPPLEMENTAL!=='1')for(const style of manifest.styles)for(const architecture of manifest.architectures)for(let repeat=1;repeat<=2;repeat++)await generate(style,architecture,repeat);
 for(const options of (process.env.MANA_MATRIX_SUPPLEMENTAL==='1'?[{dense:false},{dense:true},{otherScene:true}]:[{dense:true},{otherScene:true}]))for(const architecture of manifest.architectures)await generate('aq',architecture,1,options);
 return finish();
};
