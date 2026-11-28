'use strict';
// Real native chat driver over copies of formally imported data. No frozen events.
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const requests={
 '027':`先通过项目工具读取原书第27回、已保存文风和相关人物资料。以原回末段“黛玉葬花、宝玉听见”为本次测试范围，原文是作者参考，不是人物已经经历的未来。起始时点是这一段尚未发生之时，其他原书内容不得倒灌为本场人物见闻。
本次明确剧情：黛玉带着前夜怡红院拒门的委屈去葬花，吟咏伤春身世；宝玉实际走近并听到后才有反应，最后听得痴倒。此时两人没有当面把误会解释开。原诗可作为已读原文中的吟咏材料，其他叙述和言语自行写作，不复制整段原文。没有指定的关注、判断、动作、语气和心理发展由人物自主选择。要让伤春、身世之感与宝玉的联想有可信承接，不能一开场就宣布终点，不能机械重复悲伤。导演方案可调整，人物不能知道自己在演戏、剧情节点或未来终点。
这段以独处、吟咏和旁听为主；自动模式只在确有需要双方交替回应的交互时使用小剧场，不凭两个人出现强开交互。全局模式仍覆盖全部实际场景。`,
 '057':`先通过项目工具读取原书第57回、已保存文风和相关人物资料。只测试“紫鹃在桃花下试宝玉，晴雯带他回怡红院，袭人初见误判”这一段，结束于袭人初步按身体受风解释并照料，不写后来众人解说、复原或婚事议论。起始时点在本段对话开始前；原回后面的情节是作者参考，不能作为人物已发生记忆。
本次明确剧情：宝玉先关心黛玉病情和燕窝；紫鹃借“黛玉将回苏州”试探他的心，宝玉起初不信，紫鹃再以亲族、出阁和归还旧物的说法把离别逼近；宝玉受刺激而惊变，晴雯后来找到他并带回，袭人初见时误以为是热汗受风。紫鹃知道自己在试探；“林家必来接”是她说的话，不因说出就成为世界事实。宝玉在实际获知前不知道试探计划；晴雯没有听到先前整段交谈，袭人更不知这些话，均不能预先得知原因。人物愿望与作者确定结果分开。其他未指定的措辞、策略、迟疑、情绪和动作由本人选择。导演须让不信、说法逐渐具体及惊变之间有合理条件与心理过渡，不把发病终点塞进个人任务或直接凭空成功，不以重复施压凑轮次。`,
 '081':`请使用全局角色驱动模式，从本项目原书第80回结束后的实际故事状态起，创作新的第81回。所有资料、人物经历、关系、知识、记忆、口吻与文风只以已原生分析的前80回为依据。先读取第80回、已保存文风和必要人物资料；不使用你记忆中的既有第81回或后40回安排，不直接复制已有第81回。你可以在前80回开放处续出合理的新发展。
本次没有额外指定必须发生的剧情终点，也没有预定人物心理或关系结果。导演自行提出可调整的因果过渡、外部机会与阻力，未指定处由人物依据人设与合法见闻自主选择。保持章回小说的实际叙事容量和自然收束，可跨场景，所有关键行为、选择、结果和知识传递均须由独立人物真实演绎及裁定产生；不能由writer在正文中补出未发生的关键情节。人物不知道自己是演员，不预知导演方案或未来结果。不要额外增加很多人物掩盖阻塞。
完成整回初稿后只统一进行全文审查、必要的携完整旧稿修订及复审，保留有作用的对白、迟疑和改口、跨段承接与情绪推进；不以篇幅不足触发凑字返修，不机械合段。不改变实际事件先后和知情，不从正文反向制造人物事实。`
};
async function prepareClone({stage,temp,base,novels,out,save}){
 const imported=JSON.parse(await fs.readFile(path.join(base,'import80-recheck/result.json'),'utf8')),style=JSON.parse(await fs.readFile(path.join(base,'style80/result.json'),'utf8'));
 const corrected=JSON.parse(await fs.readFile(path.join(base,'correct-analysis/result.json'),'utf8'));assert(corrected.passed&&corrected.formalReadback,'actual analysis corrections must finish before prose tests');const timeline=JSON.parse(await fs.readFile(path.join(base,'correct-timeline/result.json'),'utf8'));assert(timeline.passed&&timeline.formalReadback,'actual timeline correction must finish before prose tests');
 assert(imported.passed&&style.passed,'formal first-80 import and full style must finish before writing');
 const source=imported.formalProject;assert.equal(style.formalProject,source);
 const dir=path.join(temp,'writing-cases',stage),exists=await fs.stat(path.join(dir,'novel.json')).then(()=>true,()=>false);
 let entry;
 if(exists)entry=await novels.importExistingNovel(dir,{allowMove:false});
 else{
  entry=await novels.createNovel({title:'红楼梦实模验收 '+stage,dir});
  const domains=['chapters','characters','world','factions','timeline','outlines','style','sources','.mana/analysis-sources','.mana/reviews'];
  for(const domain of domains){const src=path.join(source,domain);if(await fs.stat(src).then(()=>true,()=>false))await fs.cp(src,path.join(dir,domain),{recursive:true});}
  const meta=JSON.parse(await fs.readFile(path.join(source,'novel.json'),'utf8'));await novels.saveNovelMeta(entry.id,{structure:meta.structure});
  await save('clone-provenance.json',{kind:'byte copies of formal native-import resources, not invented character cards or frozen enactment',source,target:dir,novelId:entry.id,domains});
 }
 await novels.openNovel(entry.id);await require('../src/main/store/appConfig').save({lastNovelId:entry.id,lastNovelDir:entry.dir});return entry;
}
async function run({stage,entry,service,ui,shot,save,out,result,continuationLimit=12,verifyEditorReadback=false}){
 const number=stage==='write81'?'081':stage.split('-')[1],mode=stage==='write81'?'roleplay':stage.split('-')[2];assert(requests[number]);assert(['ordinary','roleplay','auto_roleplay'].includes(mode));
 const file=number==='081'?'chapter-081.md':'chapter-901.md';
 const execution=mode==='ordinary'?'本轮使用界面所选的标准写作模式，作者直接依据同一剧情、资料与文风拟稿，不启动角色演绎。下文提到的导演与演绎机制只在另两种角色模式生效。':mode==='roleplay'?'本轮使用界面所选的全局角色驱动模式；实际启动演绎前通过任务要求工具绑定本段实际参与角色引用，不把全书角色都作为参与者；引用必须从项目资料读取。':'本轮使用界面所选的自动角色驱动模式；确有需要交替回应的互动才启动小剧场，并在启动前绑定该场实际参与角色引用，其他部分由作者依据同一资料写作。';
 const request=execution+'\n'+requests[number]+`\n只新建 ${file}，不要修改原书前80回、既有人物资料或记忆。不整理人物记忆。以全知叙述组织本段/本回，作者可表现不同人物的合法内心，人物仍只知道本人见闻。请展示真实候选差异，等待本次测试的原生批准，不声称已经保存。`;
 result.mode=mode;result.request=request;result.requestAuthor='QA execution under the user-authorized experiment; not a quotation of the human';result.chapter=file;result.novelId=entry.id;result.formalProject=entry.dir;
 await save('request.json',{request,mode,sourceChapter:number==='081'?80:Number(number),knowledgeBoundary:number==='081'?'after chapter 80':'before the selected passage; author reference is not personal memory',constraintsFrom:'original first-80 text selected for QA'});
 await ui(`const mode=document.querySelector('[data-testid="chat-writing-mode"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(mode,${JSON.stringify(mode)});mode.dispatchEvent(new Event('change',{bubbles:true}));await sleep(350);await wait(()=>document.querySelector('[data-testid="chat-writing-mode"]').value===${JSON.stringify(mode)},'selected writing mode settled');`);
 // Restoring the UI can hydrate historical runs after this harness starts.
 // Include persisted IDs so an old interrupted/completed run cannot be mistaken
 // for the new continue-task request and terminate its client prematurely.
 const before=new Set([...service.runRecords.keys(),...(await require('../src/main/store/chatRuns').list()).map(r=>r.runId)]);
 if(process.env.MANA_HONGLOU_WRITING_RESUME==='1'){
  await save('resume-request-'+Date.now()+'.json',{kind:'native continue-task input after inspecting the actual checkpoint',feedback:process.env.MANA_HONGLOU_WRITING_FEEDBACK||''});
  await ui(`const fallback=${JSON.stringify(process.env.MANA_HONGLOU_RESUME_TEXT||'')};let b=[...document.querySelectorAll('[data-testid="continue-task"]')].at(-1);if(!b&&!fallback)b=await wait(()=>[...document.querySelectorAll('[data-testid="continue-task"]')].at(-1),'native paused task');if(b)b.click();const e=document.querySelector('[data-testid="codex-input"]');if(!b){Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,fallback);e.dispatchEvent(new Event('input',{bubbles:true}));}else await wait(()=>e.value.includes('继续未完成任务'),'checkpoint prefill');const feedback=${JSON.stringify(process.env.MANA_HONGLOU_WRITING_FEEDBACK||'')};if(feedback){Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,e.value+String.fromCharCode(10)+feedback);e.dispatchEvent(new Event('input',{bubbles:true}));}await wait(()=>!document.querySelector('button[aria-label="发送"]').disabled,'resume send');document.querySelector('button[aria-label="发送"]').click();`);
 }else{
 await ui(`const e=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(request)});e.dispatchEvent(new Event('input',{bubbles:true}));await wait(()=>!document.querySelector('button[aria-label="发送"]').disabled,'send');document.querySelector('button[aria-label="发送"]').click();`);
 }
 let runId,confirmation,record;const started=Date.now();
 while(Date.now()-started<7200000){
  runId||=[...service.runRecords.keys()].find(id=>!before.has(id));
  if(runId){record=await service.getRunState({runId});result.runId=runId;result.status=record?.status;result.roleplay=record?.roleplay;await save('result.json',result);await save('run-state.json',record);if(record.executionMode!=null)assert.equal(record.executionMode,mode,'actual host mode must match the comparison arm');else assert.equal(record.status,'starting','initialized host must expose its writing mode');
   if(record?.roleplay?.id){const session=await require('../src/main/store/roleplaySessions').get(record.roleplay.id);await save('roleplay-session.json',session);}
   confirmation=[...service.pendingConfirmations.entries()].find(([,p])=>p.run.runId===runId);
   if(confirmation)break;
   if(['completed','failed','interrupted'].includes(record?.status)&&!service.activeRuns.has(runId)){
    if(record.roleplay?.pauseReason==='round_budget'||record.roleplay?.activeTheatre?.pauseReason==='round_budget'||record.roleplay?.errorCode==='roleplay_read_budget'||record.roleplay?.activeTheatre?.errorCode==='roleplay_read_budget'){
     result.nativeContinuations||=[];assert(result.nativeContinuations.length<continuationLimit,'bounded native continuation limit');result.nativeContinuations.push({fromRunId:runId,roleplay:record.roleplay,kind:'authorized QA input through the real continue-task button'});await save('continuation-'+result.nativeContinuations.length+'.json',record);
     await ui(`const b=await wait(()=>[...document.querySelectorAll('[data-testid="continue-task"]')].at(-1),'continue checkpoint');b.click();await wait(()=>document.querySelector('[data-testid="codex-input"]').value.includes('继续未完成任务'),'native continuation prefill');`);
     before.clear();for(const id of service.runRecords.keys())before.add(id);runId=null;
     await ui(`await wait(()=>!document.querySelector('button[aria-label="发送"]').disabled,'continue send');document.querySelector('button[aria-label="发送"]').click();`);continue;
    }
    throw new Error('native writing ended before approval: '+JSON.stringify(record.error||record.taskResult));
   }
  }
  await sleep(3000);
 }
 assert(confirmation,'no completed actual candidate reached approval');
 assert(confirmation[1].nativeChanges.every(c=>c.resourceRef==='chapter:'+file),'scope must contain prose only');
 await save('approval-candidate.json',{confirmationId:confirmation[0],changes:confirmation[1].nativeChanges});await shot('awaiting-approval');result.awaitingReview=true;await save('result.json',result);console.log('HONGLOU_WRITING_REVIEW_READY '+out);
 let choice;while(!choice){try{const saved=JSON.parse(await fs.readFile(path.join(out,'approval-decision.json'),'utf8'));if(saved.confirmationId===confirmation[0])choice=saved;}catch(e){if(e.code!=='ENOENT')throw e;}if(!choice)await sleep(1000);}
 assert.equal(choice.confirmationId,confirmation[0]);assert.equal(choice.reviewed,true);assert(['approve','reject'].includes(choice.action));
 await ui(`const card=await wait(()=>document.querySelector('[data-testid="codex-confirmation-card"]'),'native card');const b=[...card.querySelectorAll('button')].find(b=>b.innerText.includes(${JSON.stringify(choice.action==='approve'?'确认写入':'拒绝')})&&!b.disabled);if(!b)throw new Error('approval button missing');b.click();`);
 while(service.activeRuns.has(runId))await sleep(500);
 record=await service.getRunState({runId});await save('final-run.json',record);result.finalStatus=record.status;
 if(choice.action==='approve'){
  result.rejected=false;
  const text=await require('../src/main/store/novelData').readChapter(entry.dir,file);assert(text.trim());assert(record.savedResources.some(r=>r.resourceRef==='chapter:'+file));await fs.writeFile(path.join(out,'formal-final.md'),text);result.formalReadback=true;
  await ui('location.reload();');await ui(`await wait(()=>document.querySelector('[data-testid="codex-input"]')&&!document.querySelector('[data-testid="codex-input"]').disabled,'reloaded');`);assert.equal(await require('../src/main/store/novelData').readChapter(entry.dir,file),text);if(verifyEditorReadback){await ui(`const row=await wait(()=>document.querySelector(${JSON.stringify('[data-chapter-file="'+file+'"]')}),'saved chapter in resource tree');row.click();await wait(()=>document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value===${JSON.stringify(text)},'editor exact formal readback');`);result.editorReadback=true;}await shot('reloaded');
 }else{assert.equal(record.savedResources.length,0);result.rejected=true;}
 result.awaitingReview=false;result.passed=true;
}
module.exports={prepareClone,run,requests};
