'use strict';
module.exports=async({service,route,out,save,receipt,setCase})=>{
 const fs=require('node:fs/promises'),path=require('node:path');const jobs=require('../../src/main/codex-runtime/narrativeReviewJobs'),craft=require('../../src/main/codex-runtime/fictionCraft');
 const base=path.resolve(__dirname,'../../artifacts/chat-chain-audit'),old=path.join(base,'white-nights-first-night-2026-10-24/live-corrected');
 const cases=[['旧甲',path.join(old,'style-composition-writer.md')],['新甲',path.join(out,'style-composition-writer.md')],['旧乙',path.join(old,'style-writer.md')],['新乙',path.join(out,'style-writer.md')],['标准',path.join(out,'standard-style-writer.md')]];
 // Label order fixed before reading. Reviewer receives arbitrary names only.
 const shuffled=[cases[3],cases[0],cases[4],cases[2],cases[1]],sources=[];const key=[];
 for(const [i,[name,file]]of shuffled.entries()){const content=await fs.readFile(file,'utf8');const resourceRef='chapter:sample-'+(i+1)+'.md';sources.push({resourceRef,kind:'chapter',content});key.push({resourceRef,name,file});}
 const source=await fs.readFile(path.join(base,'natural-fiction-2026-10-24/first-night-source.txt'),'utf8');sources.push({resourceRef:'chapter:reference.md',kind:'chapter',content:source});
 const bundle={protocolVersion:5,craftVersion:craft.version,targets:key.map(x=>x.resourceRef),sources,citations:jobs.citationCatalogue(sources),taskConstraints:{},requestText:'独立盲读：对照参考译文，逐篇通读五稿的跨段承接、情绪推进与人物声音。区分主题相近与真正持续推进，少空行不等于连贯。分别引用有作用和有问题的相邻段，说明是否反复起头及总结收尾，姑娘与幻想家的声音如何不同。允许短段和不可靠判断，不把一般比喻、补景、漏写非关键动作当事实错误。总体比较须凭具体正文，不以字数、段数、ready代替文学效果。五稿顺序不代表实验条件。',taskRequestText:'按原作第一夜背景、人物关系、事件及知情范围写作。'};
 await save('comparison-blind-key.json',key);await save('comparison-review-input.json',bundle);setCase('independent-continuity-comparison');
 const response=await service.runOneShot({text:jobs.reviewInput(bundle),identityInstructions:require('../../src/main/codex-runtime/executionPrinciples').narrativeReviewInstructions,outputSchema:jobs.makeReviewSchema(bundle),readOnly:true,isolatedIdentity:true,purpose:'writing_candidate_review',route});
 await save('comparison-review-raw.json',response);const report=jobs.resolveReview(JSON.parse(response.text),bundle);await save('comparison-review.json',report);
 await fs.writeFile(path.join(out,'comparison-review.md'),report.readingAssessment.rationale+'\n\n'+report.readingAssessment.observations.map(o=>`${o.dimension} / ${o.status}\n${o.evidence.map(e=>`${e.resourceRef} ${e.location}：${e.quote}`).join('\n')}\n${o.relationship}\n${o.goal}`).join('\n\n'));
 receipt.blindReview={completed:true,file:'comparison-review.json',conditionsHidden:true};await save('result.json',receipt);
 await require('./white-nights-craft-revision.cjs')({service,route,out,save,receipt,setCase,report,targetRef:key.find(x=>x.name==='新甲').resourceRef});
};
