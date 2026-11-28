'use strict';
// Semantic pacing belongs to the director/reviewer. The host bounds repetition;
// it never rewrites actors, invents outcomes or declares plot success.
const schema={type:'object',additionalProperties:false,required:['status','change','reason'],properties:{status:{type:'string',enum:['advanced','held','stalled']},change:{type:'string',description:'Concrete change in situation, information, relationship, decision or reader understanding. Empty when stalled. Do not count paraphrased promises, waiting, or the same failed attempt as new progress.'},reason:{type:'string',description:'Brief public pacing assessment against cumulative schedulingHistory; no private reasoning.'}}};
function assess(rounds,ended,version=1){let stalled=0;for(const r of [...rounds].reverse()){if(!r.resolved)continue;if(r.pacingAssessment?.status!=='stalled')break;stalled++;}
 const result={stalledRounds:stalled,forcePrepare:!ended&&stalled>=2,pause:!ended&&stalled>=4};if(version<2)return result;
 const resolved=rounds.filter(r=>r.resolved),window=resolved.slice(-6),repeated=window.filter(r=>r.pacingAssessment?.material===false).length;
 const lastReset=resolved.findLastIndex(r=>r.repetitionRescheduled),since=lastReset<0?[]:resolved.slice(lastReset+1);
 const ineffective=since.length>=2&&since.slice(-2).every(r=>r.pacingAssessment?.material===false&&r.pacingAssessment?.status==='stalled');
 return {...result,repeatedRounds:repeated,forcePrepare:result.forcePrepare||!ended&&window.length===6&&repeated>=4&&lastReset<resolved.length-2,pause:result.pause||!ended&&ineffective};
}
module.exports={schema,assess};
