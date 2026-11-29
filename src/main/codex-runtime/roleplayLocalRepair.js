'use strict';
const { strictCloneJson: clone } = require('../../domain/json.mjs');
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const routingSchema=object({route:{type:'string',enum:['local_expression','replay']},reason:{type:'string'}});
const routingInstructionsV7='你核对一个角色自己的未发布提案是否只需局部表达修正。依据actorPacket、previousProposal及ownReview中的实际修订目标；不能忽略核验指出的错误，只重新评价旧提案本身是否合理。ownReview是核验给路由器的意见，不是人物的新知识，也不直接交给人物。只有措辞过度具体化、重复或表达错误，且修正不改变关键动作、结果、选择、意图、已知信息和人物关系时返回local_expression。改变是否说谎、发言透露的信息、行动目标或策略属于replay；需要新增个人指导、增加新见闻、修正已发生事实或无法判断时也返回replay。reason仅简短结论，不输出推理过程。';
const routingInstructions='你核对一个角色自己的未发布提案是否只需局部表达修正。只依据actorPacket和previousProposal，不知道全局剧情。只有措辞过度具体化、重复或表达错误，且修正不改变关键动作、结果、选择、意图、已知信息和人物关系时返回local_expression。需要改变关键行为、增加新见闻、修正已发生事实或无法判断时返回replay。reason仅简短结论，不输出推理过程。';
function currentOwners(round,review){
 if(!review?.issues?.length||review.issues.some(i=>i.owner!=='actor'))return null;
 const refs=new Set();
 for(const issue of review.issues){const match=Object.entries(round.proposals).find(([,p])=>p.proposalId===issue.targetId||p.steps.some(t=>t.id===issue.targetId));if(!match)return null;refs.add(match[0]);}
 return [...refs];
}
async function repair({personalProtocolVersion=5,round,review,packetFor,call,checkpoint,bindResponse,actorSchema,verifySources=async()=>{}}){
 if(round.resolved)return false;
 const completed=round.actorRepairs?.find(j=>j.reviewIndex===round.resolutionReviews.length-1&&j.status==='completed');if(completed)return true;
 const refs=currentOwners(round,review);if(!refs)return false;
 round.actorRepairs||=[];
 // One atomic round repair may involve multiple actors, but each receives only
 // its own packet/proposal. A saved pending repair resumes before resolution.
 const reviewIndex=round.resolutionReviews.length-1;
 let job=round.actorRepairs.find(j=>j.reviewIndex===reviewIndex);
 if(!job){if(round.actorRepairs.length>=2)return false;job={reviewIndex,status:'routing',actors:refs.map(ref=>({ref,packet:clone(packetFor(ref)),previousProposal:clone(round.proposals[ref])}))};round.actorRepairs.push(job);await checkpoint();}
 if(job.status==='replay')return false;
 if(job.status==='completed')return true;
 for(const a of job.actors){
  if(!a.routing){const ids=new Set([a.previousProposal.proposalId,...a.previousProposal.steps.map(step=>step.id)]);a.routing=await call('local-routing:'+round.number+':'+reviewIndex+':'+a.ref,'local_repair_review',{actorPacket:a.packet,previousProposal:a.previousProposal,...(personalProtocolVersion>=7?{ownReview:{issues:review.issues.filter(issue=>ids.has(issue.targetId))}}:{})},routingSchema);await checkpoint();}
  if(a.routing.route!=='local_expression'){job.status='replay';await checkpoint();return false;}
 }
 job.status='correcting';await checkpoint();
 for(const a of job.actors){
  if(a.correctedProposal)continue;
  const response=await call('actor-repair:'+round.number+':'+reviewIndex+':'+a.ref,'actor',{...a.packet,...(personalProtocolVersion>=6?{reconsideration:{intendedResponse:{steps:a.previousProposal.steps.map(({id,...step})=>step),emotion:a.previousProposal.emotion,privateIntent:a.previousProposal.privateIntent,blocker:a.previousProposal.blocker},thought:'再斟酌一下刚才准备说的话或做的动作。收回自己没有依据说得太满的细节，保留原来的主要行动、意图、情绪和话语对象，不替旁人回答。'}}:{localCorrection:{previousProposal:a.previousProposal,ownInputReview:a.routing.reason,instruction:'核验发现本轮未发布提案可能有措辞过度具体化或表达问题。仅对照本人的原始输入局部收窄无依据细节；保留关键行动、意图、情绪、话语指向及已知范围，不增删关键行为，不替其他人回应。返回完整修正提案。'}})},actorSchema);
  if(JSON.stringify(response.steps.map(({id,...v})=>v))===JSON.stringify(a.previousProposal.steps.map(({id,...v})=>v))){job.status='replay';await checkpoint();return false;}
  a.correctedProposal=bindResponse(response,a.ref,a.packet);await checkpoint();
 }
 await verifySources();
 for(const a of job.actors)round.proposals[a.ref]=a.correctedProposal;
 job.status='completed';await checkpoint();return true;
}
module.exports={repair,currentOwners,routingInstructions,routingInstructionsV7,routingSchema};
