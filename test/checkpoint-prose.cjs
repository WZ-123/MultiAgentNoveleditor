'use strict';
// Read-only drafting from an accepted prefix. This never upgrades or executes
// the historical checkpoint and never marks its unfinished scene complete.
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function acceptedSnapshot(prior){
 assert.equal(prior.protocolVersion,7);assert.equal(prior.narrativeState.version,1);
 const s=structuredClone(prior),journal=s.narrativeState.journal;
 assert.equal(s.narrativeState.revision,journal.length);
 journal.forEach((entry,index)=>{assert.equal(entry.baseRevision,index);assert.equal(entry.hash,digest(Object.fromEntries(Object.entries(entry).filter(([key])=>key!=='hash'))));assert(entry.round<=s.round||(entry.round===s.round+1&&entry.key==='prepare:'+entry.round&&!Object.keys(entry.proposals||{}).length&&s.rounds.some(r=>r.number===entry.round&&r.prepared&&!r.resolved)));});
 assert.deepEqual(s.events,journal.flatMap(entry=>entry.batch.events));
 assert.deepEqual(s.perceptions,journal.flatMap(entry=>entry.batch.perceptions));
 s.rounds=s.rounds.filter(r=>r.resolved&&r.number<=s.round);
 assert.equal(s.rounds.length,s.round);assert(s.rounds.every((r,i)=>r.number===i+1));
 const cast=s.participants.map(p=>({characterRef:p.characterRef,name:p.name,handle:p.handle}));
 const snap=require('../src/main/codex-runtime/roleplayCreation').snapshot(s,cast);
 return {s,snap,receipt:{sessionId:prior.id,acceptedRounds:s.round,acceptedEvents:s.events.length,stateRevision:s.narrativeState.revision,stateHash:digest(s.narrativeState),implementationHash:s.narrativeState.implementationHash,discardedUnresolvedRounds:prior.rounds.filter(r=>!r.resolved).map(r=>r.number),mode:'read-only historical accepted prefix; no protocol migration, no scene completion, no project write'}};
}
async function draft({prior,service,route,save,writeBody,deadlineAt,requireComplete=false,scopeOverride=null}){
 const {s,snap,receipt}=acceptedSnapshot(prior),creation=require('../src/main/codex-runtime/roleplayCreation'),jobs=require('../src/main/codex-runtime/narrativeReviewJobs');
 await save('checkpoint-prose-receipt.json',receipt);
 let final,revision=0,reads=0;
 const scope='用户本次明确要求：从已经接受的'+s.round+'轮接着做，先把第81回正文写出来。现在先将现有全部已接受情节写成连续的第81回正文。场景未结束，不假称已完成整回。不得从头重新演绎、把未裁定轮次写成事实，或补出未发生的关键回答、行动和结果。你是作者，可以取舍、概括、重排表现顺序，保留人物自己的声音、有效直接对白与内心。重复盘问和等待应压缩，不按'+s.round+'轮逐轮扩写。正文从第80回结束处承接，写至当前已接受情节尽处，自然停笔；不加审计说明、创作解释或虚假的完回套语。只以提供的前80回同版资料与已接受记录为据，不采用记忆中的旧81回及后40回。旧提案只是可调整工作方案。不要为凑整回容量杜撰情节，也不要只交梗概。';
 const fullScope='优先写成完整第81回，4100至6200汉字。事实只取已接受事件与冻结前80回，不能补造未发生的关键回答、选择、秘密或未来结果。可以取舍、压缩重复询问、组织场景、展开有据内心与关系，并选择章回叙述落点。世界中的悬念未解不等于章回不能收束，但必须形成因果、转折、照应和完整阅读容量，不能截断问话或解释未知来凑字。保留有效旧稿和人物直接对白，不写梗概或审计说明，不使用记忆中的旧81回或后40回。若现有材料确实不足成一回，返回replay及具体行动缺口，不能伪造补齐。';
 const effectiveScope=scopeOverride||(requireComplete?fullScope+' 先前作者所说必须先改变家庭安排只是可调整的创作方案，不是用户硬性终点，不能自行升级为拒写条件。完整一回不要求解决所有悬念；可用已有选择、关系与认识变化形成转折、照应和章末落点。可以用前80回已确立的经历有机照应当前处境，但不能虚构新回忆或让人物获知未投递秘密。此前保留的短稿只是一部分，须结合当前已接受'+s.round+'轮的全部记录重新组织。若现有材料能形成有质量的一整回，应直接写出正文；同时不得为凑数反复盘问、描写光影或解释未知。':scope);
 const response=await service.runOneShot({text:JSON.stringify({...creation.packet(snap),checkpointDraftScope:effectiveScope}),identityInstructions:s.instructionSnapshot.author,outputSchema:creation.writerSchemaFor(snap),readOnly:true,isolatedIdentity:true,purpose:'roleplay_author',route,deadlineAt,maxTurns:8,identityDialogue:async response=>{
  const value=JSON.parse(response.text);require('../src/main/codex-runtime/roleplayProtocol').validateShape(value,creation.writerSchemaFor(snap));
  if(value.kind==='read'){assert(++reads<=3,'writer read budget exceeded');return JSON.stringify({readResult:creation.readRecorder(s,snap,value.readRequest)});}
  if(requireComplete&&value.kind==='replay'){final={content:'',reviewPassed:false,chapterComplete:false,needsEnactment:value.feedback,...receipt};await save('chapter-material-gap.json',final);return null;}
  assert.equal(value.kind,'draft','accepted-prefix draft must not request a new enactment');assert(value.content.trim());
  await writeBody('chapter-081-draft-'+revision+'.md',value.content);await writeBody('chapter-081-current.md',value.content);
  const sources=[{resourceRef:s.chapterResourceRef,kind:'chapter',hash:require('../src/main/codex-runtime/contracts').hash(value.content),content:value.content},...snap.input.referenceContext.sharedSources.filter(x=>x.resourceRef==='style:memory')];
  const bundle={protocolVersion:5,craftVersion:require('../src/main/codex-runtime/fictionCraft').version,targets:[s.chapterResourceRef],sources,citations:jobs.citationCatalogue(sources),taskConstraints:s.taskConstraints,requestText:effectiveScope,taskRequestText:effectiveScope,priorFindings:[],roleplay:{writerView:creation.packet(snap)},previousDrafts:[],previousPostwriteReview:null};
  const review=await service.runOneShot({text:jobs.reviewInput(bundle),identityInstructions:require('../src/main/codex-runtime/executionPrinciples').narrativeReviewInstructions,outputSchema:jobs.makeReviewSchema(bundle),readOnly:true,isolatedIdentity:true,purpose:'writing_candidate_review',route,deadlineAt});
  const report=jobs.resolveReview(JSON.parse(review.text),bundle);await save('chapter-081-review-'+revision+'.json',report);
  const lengthCheck=requireComplete?require('../src/main/codex-runtime/roleplayActionBeats').completionCheck(s,value.content):null;const blocked=Boolean(lengthCheck)||report.readingAssessment?.decision==='revise'||report.issues?.some(i=>i.status!=='closed');
  if(blocked&&revision<2){revision++;return JSON.stringify({previousProse:value.content,postwrite:{instructions:require('../src/main/codex-runtime/postwrite').instructions,review:report,lengthCheck},checkpointDraftScope:effectiveScope,instruction:'在同一作者身份中对照完整旧稿修订，返回完整正文JSON。关键事实或人物选择缺失不能由作者杜撰补全。'});}
  final={content:value.content,review:report,revision,reviewPassed:!blocked,chapterComplete:requireComplete&&!blocked,...receipt};return null;
 }});
 assert(final&&(final.needsEnactment||JSON.parse(response.text).content===final.content));await save('checkpoint-prose-result.json',{...final,content:undefined});return final;
}
module.exports={acceptedSnapshot,draft};
