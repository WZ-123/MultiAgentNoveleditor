'use strict';
// A lossless, linked view of the recorder. No model summary, salience scoring,
// event deletion or rewriting of actor choices happens at this boundary.
function orderedAuthorNotes(s,notes){
 const allowed=new Set(notes),active=(s.feedback||[]).filter(text=>allowed.has(text));
 // Automatic retargeting keeps old requests for citations while retiring their active feedback.
 if(s.automaticReplayFeedback)return active;
 const recorded=new Set(active);
 return [...notes.filter(text=>!recorded.has(text)),...active];
}
function authorFeedback(s){
 if(require('./roleplayAgency').lean(s))return orderedAuthorNotes(s,[...(s.userDirections||[]),...(s.proseFeedback||[])]);
 if(s.protocolVersion!==7||s.taskConstraints.narrativePerspective?.mode==='omniscient')return s.feedback;
 return (s.feedback||[]).map(text=>{if((s.userDirections||[]).includes(text))return text;let stateFeedback=(s.stateReviewFeedback||[]).includes(text);try{const value=JSON.parse(text);stateFeedback||=typeof value.stage==='string'&&Array.isArray(value.issues)&&Object.hasOwn(value,'feedback');}catch{}return stateFeedback?'先前状态核验已处理；只依本人合法基线、见闻和已接受记录创作，不引用后台审查说明。':text;});
}
const unboundLimitedVersion='limited-unbound-v1';
const unboundLimitedNotice='有限视角尚未绑定焦点人物，本次只依据用户明确给出的材料和文风资料写作。不要猜测人物知情或补写幕后事实。';
function unboundLimitedFocus(s){
 const perspective=s.taskConstraints?.narrativePerspective;
 return perspective?.mode==='limited'&&!perspective.focusCharacterRef;
}
function authorInput(s,cast) {
 const perspective=s.taskConstraints.narrativePerspective||{};
 const unboundLimited=unboundLimitedFocus(s);
 const common={referenceContext:s.context,narrativeBrief:{request:s.requestText,taskConstraints:s.taskConstraints,...(s.plotRequirements?{plotRequirements:s.plotRequirements}:{})},cast,feedback:authorFeedback(s),previousProse:s.previousCandidate?.contents?.[s.chapterResourceRef]||s.partialDraft?.content||null};
 if(unboundLimited){
  // No identity owns this view. Keep the user's brief and style guidance while
  // withholding all actor-side material, including earlier ambiguous drafts.
  common.referenceContext={actors:[],sharedSources:s.context.sharedSources.filter(source=>source.resourceRef==='style:memory')};
  common.cast=[];
  common.feedback=orderedAuthorNotes(s,s.userDirections||[]);
  common.previousProse=null;
  common.perspectiveNotice=unboundLimitedNotice;
 }
 const events=unboundLimited?[]:s.events,perceptions=unboundLimited?[]:s.perceptions;
 const choices=(unboundLimited?[]:s.rounds).map(r=>({number:r.number,proposals:Object.fromEntries(Object.entries(r.proposals).map(([ref,p])=>[ref,require('./roleplayAgency').lean(s)?require('./roleplayAgency').choiceForInput(p):perspective.mode==='omniscient'||perspective.focusCharacterRef===ref?p:{...p,privateIntent:'',emotion:'',...(p.mentalChanges?{mentalChanges:[]}:{}),...(p.readRequest?{readRequest:null}:{})}]))}));
 const plotPlan=unboundLimited?[]:s.plotPlan,plotProgress=unboundLimited?[]:s.plotProgress;
 if(![2,3].includes(s.authorInputVersion))return {...common,confirmedEvents:events,personalPerceptions:perceptions,plotPlan,plotProgress,actualResponses:choices};
 const inherited=require('./roleplayAgency').lean(s)&&s.fragmentOnly?new Set((s.narrativeSeed?.journal||[]).flatMap(j=>j.batch.events.map(e=>e.id))):new Set();
 const inheritedPerceptions=new Set((s.narrativeSeed?.journal||[]).flatMap(j=>j.batch.perceptions.map(p=>p.id)));
 const sceneEvents=events.filter(e=>!inherited.has(e.id));
 const records={speech:{},action:{},environment:{},other:{}};
 for(const [sequence,event] of sceneEvents.entries()){
  const group=Object.hasOwn(records,event.origin)?event.origin:'other';
  records[group][event.id]={...event,sequence,perceptions:(perceptions||[]).filter(p=>p.eventId===event.id).map(p=>{
   const {description,...rest}=p;
   return description===event.description?{...rest,descriptionFromEvent:true}:p;
  })};
 }
 const actualChoices=choices.filter(r=>!inherited.size||r.proposals&&Object.values(r.proposals).some(p=>p.steps.some(step=>sceneEvents.some(e=>e.sourceStepId===step.id)))).map(r=>({...r,proposals:Object.fromEntries(Object.entries(r.proposals).map(([ref,p])=>[ref,{...p,steps:p.steps.map(step=>{
  const linked=step.id?sceneEvents.filter(e=>e.sourceStepId===step.id):[];
  const {text,...rest}=step;
  // Only an exact, actually published utterance may replace the duplicate.
  const speech=linked.find(e=>e.origin==='speech'&&e.occurred&&e.description.includes(text));
  return speech?{...rest,textFromEventId:speech.id,eventIds:linked.map(e=>e.id)}:{...step,eventIds:linked.map(e=>e.id)};
 })}]))}));
 const eventIds=new Set(sceneEvents.map(e=>e.id));
 return {...common,inputVersion:2,scene:{opening:unboundLimited?'':s.outputs.setup?.scene||'',current:unboundLimited?'':s.scene||'',plotPlan,plotProgress},
  recorder:{records,chronology:sceneEvents.map(e=>e.id),unlinkedPerceptions:(perceptions||[]).filter(p=>!eventIds.has(p.eventId)&&(!inherited.size||!inheritedPerceptions.has(p.id))),choices:actualChoices}};
}
module.exports={authorInput,authorFeedback,unboundLimitedFocus,unboundLimitedNotice,unboundLimitedVersion};
