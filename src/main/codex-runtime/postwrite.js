'use strict';
const {contractError}=require('./contracts');
// Legacy writers keep their mandatory pass. New narrative sessions revise only
// for actual findings, while persisting the same review and recovery receipts.
const version=1;
const instructions='通读完整旧稿后修订，保持事实、知情范围、任务范围及有效文字。结合审查中的具体依据，检查相邻段尚未完成的注意、疑问或情绪如何影响下一段，以及人物回应是否有自己的目的与声音。对照完整旧稿保留有表现作用的直接对白、试探、打断、失言及自我修正；概述有效时可以保留间接引语。不得将不同人物声调统一转述，不机械添加文化标志，不为贴合梗概倒置实际交谈或知情先后。没有具体问题不做全章换口吻。需要时调整材料组织与表达，不逐条复读素材、不机械合段或只加连接词。不以篇幅不足或超长为修改目标，不凑字或为展示返修制造改动；无须修改的文字可以保留。返回完整候选正文。';
function blocked(review){return Boolean(review?.report?.issues?.some(i=>i.severity==='hard'&&i.status!=='closed')||review?.report?.readingAssessment?.decision==='revise'||review?.decision==='revise');}
async function run({state,review,revise,checkpoint,assertCurrent,maxRevisions=2,requireRevision=true}){
 if(state.version!==version)throw contractError('未知写后处理协议','postwrite_protocol_unknown');
 while(state.phase!=='completed'){
  assertCurrent();
  if(!state.review){state.phase='reviewing';await checkpoint();assertCurrent();state.review=await review();state.reviews=[...(state.reviews||[]),state.review];await checkpoint();assertCurrent();}
  const needsRevision=blocked(state.review);
  if((!requireRevision||state.revisionCount>=1)&&!needsRevision){state.phase='completed';await checkpoint();assertCurrent();break;}
  if(state.revisionCount>=1&&state.revisions.at(-1)?.unchanged){state.phase='paused';await checkpoint();throw contractError('全文未变且复审仍有确定问题，保留检查点等待用户反馈','postwrite_no_progress');}
  if(state.revisionCount>=maxRevisions){state.phase='paused';await checkpoint();throw contractError('写后复审仍有未解决的问题，保留各版正文与审查，等待用户反馈','postwrite_revision_limit');}
  state.phase='revising';await checkpoint();assertCurrent();
  const result=await revise(state.review);assertCurrent();
  state.revisionCount++;state.revisions=[...(state.revisions||[]),result];state.review=null;await checkpoint();assertCurrent();
 }
 return state;
}
function create(){return {version,phase:'pending',revisionCount:0,reviews:[],revisions:[],review:null};}
module.exports={version,instructions,blocked,run,create};
