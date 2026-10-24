'use strict';
module.exports=async({service,novel,temp,out,save,receipt,setCase,route,style,request,facts,notes})=>{
 const fs=require('node:fs/promises'),path=require('node:path');const data=require('../../src/main/store/novelData');await data.writeStyleMemory(novel.dir,style);
 const name='standard-style-writer';setCase(name);const start=Date.now(),row={name,architecture:'ordinary-writing-preparation',style:true,callsStart:receipt.calls.length,formalSave:false};receipt.variants.push(row);
 const constraints=require('../../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'write',writingMode:'ordinary',savePolicy:'project',participantCharacterRefs:['character:a','character:b'],targetResourceRefs:['chapter:chapter-002.md'],narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'},memoryUpdateRequired:false,atomicMemoryWithChapter:false,reviewRequired:true,repairRequired:true,minBodyCjk:5500,maxBodyCjk:7500});
 const run={runId:name,conversationId:name,novelId:novel.id,entry:novel,status:'running',executionMode:'ordinary',route,items:[],requestText:request,taskRequestText:request,taskConstraints:constraints,editorResourceRef:'chapter:chapter-002.md',editorContext:{resourceRef:'chapter:chapter-002.md'},memoryBaselines:{}};
 run.workspace=await require('../../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel,path.join(temp,name));run.workspaceRoot=run.workspace.root;
 const facade={activeRuns:new Map([[name,run]]),runRecords:new Map(),preparationControllers:new Map(),_emitEvent(){},_syncDeclaredRequirements:async()=>{},_checkpointRun:async()=>require('../../src/main/store/chatRuns').save({...run,entry:undefined,workspace:undefined,version:(run.version=(run.version||0)+1)}),runOneShot:service.runOneShot.bind(service)};
 const payload={text:request+'\n宿主交付素材（事实与核验注释分开，非逐段提纲）：'+JSON.stringify({facts,verificationNotes:notes}),editorContext:{resourceRef:'chapter:chapter-002.md'}};
 run.requestText=payload.text;run.taskRequestText=payload.text;
 try{const prepared=await require('../../src/main/codex-runtime/writingPreparationStage').prepareStage(facade,run,require('../../src/main/codex-runtime/ordinaryWriting').preparationInput(payload,run,[],[]));row.status=run.preparationStage.phase;row.passed=!!prepared.preparedOnly;row.preparation=prepared;}catch(e){row.error=e.stack;row.status=run.preparationStage?.phase;row.passed=false;}
 // Preserve every authored body even if independent review fails or refuses it.
 for(const c of receipt.calls.slice(row.callsStart))if(['writing_preparation','writing_revision'].includes(c.purpose)){
  const raw=JSON.parse(await fs.readFile(path.join(out,'call-'+c.number+'-output.json'),'utf8'));const value=JSON.parse(raw.text);const body=value.changes?.find(x=>x.resourceRef==='chapter:chapter-002.md')?.content;
  if(body){const file=name+(c.purpose==='writing_preparation'?'-initial':'-revision')+'.md';await fs.writeFile(path.join(out,file),body);row.file=file;row.han=[...body].filter(x=>/[\u4e00-\u9fff]/u.test(x)).length;await fs.writeFile(path.join(out,name+'.md'),body);}
 }
 row.durationMs=Date.now()-start;await save(name+'-run.json',{...run,entry:undefined,workspace:undefined});await save('result.json',receipt);
 try{await require('./white-nights-craft-review.cjs')({service,route,out,save,receipt,setCase});}catch(e){receipt.blindReview={error:e.stack};await save('result.json',receipt);}
};
