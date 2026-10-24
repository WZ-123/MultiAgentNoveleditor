'use strict';
// A lossless, linked view of the recorder. No model summary, salience scoring,
// event deletion or rewriting of actor choices happens at this boundary.
function authorInput(s,cast) {
 const common={referenceContext:s.context,narrativeBrief:{request:s.requestText,taskConstraints:s.taskConstraints},cast,feedback:s.feedback,previousProse:s.previousCandidate?.contents?.[s.chapterResourceRef]||null};
 const choices=s.rounds.map(r=>({number:r.number,proposals:Object.fromEntries(Object.entries(r.proposals).map(([ref,p])=>[ref,s.taskConstraints.narrativePerspective?.mode==='omniscient'||s.taskConstraints.narrativePerspective?.focusCharacterRef===ref?p:{...p,privateIntent:'',emotion:''}]))}));
 if(![2,3].includes(s.authorInputVersion))return {...common,confirmedEvents:s.events,personalPerceptions:s.perceptions,plotPlan:s.plotPlan,plotProgress:s.plotProgress,actualResponses:choices};
 const records={speech:{},action:{},environment:{},other:{}};
 for(const [sequence,event] of s.events.entries()){
  const group=Object.hasOwn(records,event.origin)?event.origin:'other';
  records[group][event.id]={...event,sequence,perceptions:(s.perceptions||[]).filter(p=>p.eventId===event.id).map(p=>{
   const {description,...rest}=p;
   return description===event.description?{...rest,descriptionFromEvent:true}:p;
  })};
 }
 const actualChoices=choices.map(r=>({...r,proposals:Object.fromEntries(Object.entries(r.proposals).map(([ref,p])=>[ref,{...p,steps:p.steps.map(step=>{
  const linked=step.id?s.events.filter(e=>e.sourceStepId===step.id):[];
  const {text,...rest}=step;
  // Only an exact, actually published utterance may replace the duplicate.
  const speech=linked.find(e=>e.origin==='speech'&&e.occurred&&e.description.includes(text));
  return speech?{...rest,textFromEventId:speech.id,eventIds:linked.map(e=>e.id)}:{...step,eventIds:linked.map(e=>e.id)};
 })}]))}));
 const eventIds=new Set(s.events.map(e=>e.id));
 return {...common,inputVersion:2,scene:{opening:s.outputs.setup?.scene||'',current:s.scene||'',plotPlan:s.plotPlan,plotProgress:s.plotProgress},
  recorder:{records,chronology:s.events.map(e=>e.id),unlinkedPerceptions:(s.perceptions||[]).filter(p=>!eventIds.has(p.eventId)),choices:actualChoices}};
}
module.exports={authorInput};
