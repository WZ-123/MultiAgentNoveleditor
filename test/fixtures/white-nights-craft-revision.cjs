'use strict';
module.exports=async({service,route,out,save,receipt,setCase,report,targetRef})=>{
 const fs=require('node:fs/promises'),path=require('node:path');const findings=report.readingAssessment.observations.filter(o=>o.status==='problem'&&o.evidence.some(e=>e.resourceRef===targetRef));
 if(!findings.length){receipt.expressionRevision={skipped:'没有定位到本版构思稿的确定表达问题，不为制造返修而改稿'};await save('result.json',receipt);return;}
 const rp=require('../../src/main/codex-runtime/roleplaySession'),store=require('../../src/main/store/chatRuns'),novels=require('../../src/main/store/novels');const s=JSON.parse(await fs.readFile(path.join(out,'style-composition-writer-session.json'),'utf8'));const novel=await novels.getNovelById(s.novelId);if(!novel)throw Error('revision novel missing');
 const run={runId:s.ownerRunId,conversationId:s.conversationId,novelId:s.novelId,entry:novel,status:'running',executionMode:'roleplay',creationProtocolVersion:1,route,items:[],requestText:s.requestText,taskConstraints:s.taskConstraints};
 run.workspace=await require('../../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel,path.join(out,'revision-workspace'));run.workspaceRoot=run.workspace.root;
 const facade={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),preparationControllers:new Map(),_emitEvent(){},_checkpointRun:async()=>store.save({...run,entry:undefined,workspace:undefined,version:(run.version=(run.version||0)+1)}),async runOneShot(o){if(/^roleplay_memory/u.test(o.purpose))throw Error('实验不产生人物记忆');return service.runOneShot(o);}};
 const feedback='仅按以下独立编辑定位的本版问题定向返修，保持事实与知情范围及有效段落。连续段落的承接应修材料次序、焦点及反应，不用删除空行或增加连接词假修复；不需要逐段统一长度。返回完整新稿，不附点评。\n'+JSON.stringify(findings);
 await save('expression-revision-feedback.json',{findings,feedback,previousCandidate:s.candidate});
 s.previousCandidate=s.candidate;s.candidate=null;s.feedback.push(feedback);s.automaticRevisionCount=1;s.status='running';s.error=null;s.errorCode=null;
 const k=s.feedback.length;s.outputs['memory-guidance:'+k]={'character:a':[],'character:b':[]};for(const ref of ['character:a','character:b'])s.outputs['memory:'+k+':'+ref]={entries:[]};
 setCase('targeted-expression-revision');await rp.execute(facade,run,s,new AbortController());await save('expression-revision-session.json',s);receipt.expressionRevision={status:s.status,error:s.error,rounds:1,factsUnchanged:true,bodyFile:null};
 if(s.candidate){const body=s.candidate.contents[s.chapterResourceRef];const file='style-composition-writer-revision-1.md';await fs.writeFile(path.join(out,file),body);receipt.expressionRevision.bodyFile=file;receipt.expressionRevision.han=[...body].filter(c=>/[\u4e00-\u9fff]/u.test(c)).length;}
 if(s.candidate){
  const jobs=require('../../src/main/codex-runtime/narrativeReviewJobs');const sources=[{resourceRef:s.chapterResourceRef,kind:'chapter',content:s.candidate.contents[s.chapterResourceRef]},{resourceRef:'chapter:reference.md',kind:'chapter',content:await fs.readFile(path.join(out,'../first-night-source.txt'),'utf8')}];
  const bundle={protocolVersion:5,craftVersion:require('../../src/main/codex-runtime/fictionCraft').version,targets:[s.chapterResourceRef],sources,citations:jobs.citationCatalogue(sources),taskConstraints:s.taskConstraints,requestText:run.requestText,taskRequestText:run.requestText,priorFindings:[]};
  setCase('revised-continuity-review');const response=await service.runOneShot({text:jobs.reviewInput(bundle)+'\n核对具体修订及残留，不因返修就判通过，不提高原有标准。原反馈：'+JSON.stringify(findings),identityInstructions:require('../../src/main/codex-runtime/executionPrinciples').narrativeReviewInstructions,outputSchema:jobs.makeReviewSchema(bundle),readOnly:true,isolatedIdentity:true,purpose:'writing_candidate_review',route});
  await save('expression-revision-review-raw.json',response);const checked=jobs.resolveReview(JSON.parse(response.text),bundle);await save('expression-revision-review.json',checked);receipt.expressionRevision.reviewDecision=checked.readingAssessment.decision;
 }
 await save('result.json',receipt);
};
