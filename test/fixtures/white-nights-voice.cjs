'use strict';
// One real standard-writing path. The client stays silent, hidden and unfocused.
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'../..'),OLD=path.join(ROOT,'artifacts/chat-chain-audit/natural-fiction-2026-10-24');
module.exports.prepare=require('./white-nights-craft.cjs').prepare;
module.exports.run=async({service,novel,out,save,shot,win,receipt,setCase,turn})=>{
 const data=require('../../src/main/store/novelData'),profiles=require('../../src/main/import/styleProfile');
 assert(!win.isVisible());assert(win.webContents.isAudioMuted());
 const route=await require('../../src/main/modelConfig').activeRoute();assert.equal(route.connection.kind,'codexSubscription');assert.equal(route.model.id,'gpt-6-luna');assert.equal(route.reasoningEffort,'max');
 receipt.calls=[];receipt.experiment={scope:'单次新版文风采集批准读取→实际标准写作聊天→初审→完整旧稿修订→复审→候选拒绝保留；无正式正文保存',model:route.model.id,effort:route.reasoningEffort,connectionKind:route.connection.kind,monetaryCost:null,startedAt:new Date().toISOString()};
 const native=service.runOneShot.bind(service);service.runOneShot=async o=>{
  assert.equal(o.route?.model?.id||route.model.id,'gpt-6-luna');assert.equal(o.route?.reasoningEffort||route.reasoningEffort,'max');
  const row={number:receipt.calls.length+1,purpose:o.purpose,startedAt:new Date().toISOString()};receipt.calls.push(row);const at=Date.now();
  await save('call-'+row.number+'-input.json',{text:o.text,purpose:o.purpose,identityInstructions:o.identityInstructions,outputSchema:o.outputSchema,sourceDocuments:o.sourceDocuments});
  try{const result=await native(o);row.durationMs=Date.now()-at;row.modelId=result.modelId;row.usage=result.usage||null;await save('call-'+row.number+'-output.json',result);return result;}
  catch(error){row.durationMs=Date.now()-at;row.error=error.message;throw error;}finally{await save('result.json',receipt);}
 };
 try{
  const reuse=process.env.MANA_LUNA_VOICE_STYLE_REUSE;
  if(reuse){
   const prior=JSON.parse(await fs.readFile(path.join(reuse,'result.json'),'utf8'));assert.equal(prior.style.status,'passed');
   const raw=await fs.readFile(path.join(reuse,'style-memory.txt'),'utf8');assert.equal(profiles.readProfile(raw).status,'supported');await data.writeStyleMemory(novel.dir,raw);
   receipt.style={...prior.style,status:'reused-approved-version',from:reuse};
   for(const name of ['full-style-profile.json','full-style.md','full-style-review.json'])await fs.copyFile(path.join(reuse,name),path.join(out,name));
  }else{setCase('voice-style-extraction');receipt.style=await require('./cooperative-style-ui.cjs')({win,novel,out,save,shot});}
  const raw=await data.readStyleMemory(novel.dir);assert.equal(profiles.contextProfile(raw).styleProfile.voice.status,'supported');await fs.writeFile(path.join(out,'style-memory.txt'),raw);
  const training=await fs.readFile(path.join(OLD,'style-training.txt'),'utf8');assert(profiles.readProfile(raw).profile.sourceSnapshot.includes(training.trim()));
  await data.writeChapterWithMeta(novel.dir,'chapter-000.md','',{}, {baseContent:await data.readChapter(novel.dir,'chapter-000.md')});
  if(process.env.MANA_LUNA_VOICE_READ_ONLY==='1'){
   setCase('voice-formal-read');
   const row=await turn('voice-formal-read','请只读取当前已保存的文风记忆，简要说明叙述者声音、具体人物声音和文化交际惯例各归谁；哪些仍未知？不要写小说，不修改或保存。',{mode:'ordinary',target:'chapter-002.md',readOnly:true});
   const run=await require('../../src/main/store/chatRuns').get(row.runId);await save('read-run.json',run);
   const items=require('../../src/main/codex-runtime/readEvidence').successfulReadItems(run.items);
   const formal=await require('../../src/main/mcp/novelResources').readResource(novel,'style:memory');
   assert(require('../../src/main/codex-runtime/readEvidence').completeReadRefs(run.items,[formal]).has('style:memory'));
   const logical=items.map(require('../../src/main/codex-runtime/readEvidence').readResult).find(r=>r.resourceRef==='style:memory'&&r.styleProfile?.voice?.status==='supported');assert(logical);assert(!JSON.stringify(logical).includes('sourceSnapshot'));
   await save('logical-read.json',logical);receipt.passed=true;receipt.formalSave=false;return;
  }
  // Exact prior task, facts and notes; only standard-writing mode and the voice
  // contract change. Never turn recorded source facts into actor reenactment.
  const old=JSON.parse(await fs.readFile(path.join(OLD,'live/standard-style-writer-run.json'),'utf8'));
  const request=(old.taskRequestText||old.requestText).replace('本次只产生实验稿，不写人物记忆或正式保存。','本次为第2章准备完整正文差异候选供我审阅，不写人物记忆；批准前不要保存。');assert(request.includes('第一夜'));await fs.writeFile(path.join(out,'request.txt'),request);
  const oldStyle=await fs.readFile(path.join(OLD,'live/style-memory.txt'),'utf8');await fs.writeFile(path.join(out,'old-style.md'),profiles.readProfile(oldStyle).body);
  await fs.copyFile(path.join(OLD,'live/standard-style-writer.md'),path.join(out,'historical-standard.md'));
  // Reload to reflect blanked sample chapter. Run through visible production
  // controls in the hidden window; decline the reviewed prose candidate.
  win.webContents.reload();let at=Date.now();while(Date.now()-at<30000&&!await win.webContents.executeJavaScript("!!document.querySelector('[data-testid=codex-input]')&&!document.querySelector('[data-testid=codex-input]').disabled"))await new Promise(r=>setTimeout(r,200));
  setCase('voice-standard-writing');receipt.standard=await turn('voice-standard-writing',request,{mode:'ordinary',target:'chapter-002.md',reject:true});
  const run=await require('../../src/main/store/chatRuns').get(receipt.standard.runId);await save('standard-run.json',run);
  const stage=run.preparationStage;assert(stage?.postwrite?.phase==='completed');assert.equal(stage.postwrite.revisionCount>=1,true);assert.equal(stage.postwrite.reviews.length>=2,true);
  const revisions=stage.postwrite.revisions;const initial=stage.postwrite.initialContents['chapter:chapter-002.md'],final=revisions.at(-1).contents['chapter:chapter-002.md'];assert(initial&&final);
  await fs.writeFile(path.join(out,'initial.md'),initial);await fs.writeFile(path.join(out,'final.md'),final);await save('postwrite.json',stage.postwrite);
  assert.equal(await data.readChapter(novel.dir,'chapter-002.md'),'');assert.equal(run.executionMode,'ordinary');assert(!run.roleplay?.id);
  receipt.passed=true;receipt.formalSave=false;receipt.literaryDecision='manual_reading_pending';await shot('voice-standard-final');
 }finally{receipt.experiment.finishedAt=new Date().toISOString();await save('result.json',receipt);}
};
