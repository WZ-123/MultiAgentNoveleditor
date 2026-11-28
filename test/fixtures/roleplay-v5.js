'use strict';
function addDecision(value,input){
 if(!input.decisionContext)return value;
 const last=value.steps.at(-1),wait=last?.awaitFeedback;
 value.decision={kind:last.kind==='wait'?'wait':last.kind==='act'?'attempt':'respond',stake:value.privateIntent||'完成本人这次回应',basisIds:[],stepIndexes:value.steps.map((_,i)=>i),dependency:{kind:wait?(last.kind==='wait'?'chosen_wait':last.kind==='act'?'external_result':'other_response'):'none',stepIndex:wait?value.steps.length-1:-1,target:wait?last.target||'':'',condition:wait?'取得本次行动的实际回应或结果':''}};
 return value;
}
function participantBaseline(actor){
 const card=JSON.parse(actor.card.content),name=card.name;
 const text=name==='乙'?'我叫乙，性格沉稳，知道钥匙在井边。':name==='丙'?'我叫丙，性格直率。':'我叫甲，性格谨慎。';
 return {characterRef:actor.characterRef,selfFacts:[{text,quote:card.personality||name,sourceRef:actor.card.resourceRef}],subjectiveBaseline:[]};
}
function baseIdentityResponse(input,props,{sceneEnds=true,reviewReject=false,revision=1}={}){
 if(props.requirements)return {delivery:{memory:{policy:input.sources[0].includes('不整理人物记忆')?'preserve':'unspecified',sourceIndex:0,quote:input.sources[0].includes('不整理人物记忆')?'不整理人物记忆':'',occurrence:0}},requirements:[{key:'request',sourceIndex:0,quote:input.sources[0],occurrence:0,subjectRefs:input.cast.map(p=>p.characterRef),objectRefs:[],kind:'behavior',meaning:'测试明确交谈要求',condition:'',timeScope:'本场',sceneScope:'本场',strength:'must',temporal:'future',authority:'author',dependencies:[],conflicts:[]}]};
 if(props.intent)return {intent:'表现交谈中的判断',readerExperience:'随信息揭示理解人物',revelationStrategy:'关键交流停留，过程概述',styleClaimIds:[],factIds:input.recorder.chronology.slice(0,1)};
 if(input.setupStage==='personal'){
  const actor=input.context.actors.find(person=>person.characterRef===input.personalCharacterRef);
  return {...participantBaseline(actor),readRequest:{resourceRefs:[],cursor:0}};
 }
 if(props.readRequest&&!props.activeCharacterRefs&&!props.sceneEnded&&!props.steps&&!props.participants)return {kind:'draft',content:'甲把杯子放回桌上，听乙说了钥匙的位置，仍打算亲自核实。'+['风渐渐停了。','茶已经凉了。','树影落在门槛。'][revision%3],feedback:'',fromRound:0,readRequest:{binding:input.binding,eventIds:[],round:0,kind:'all',characterRef:'',cursor:0}};
 if(props.participants){
  const participants=input.setupStage==='scene'
   ?input.cast.filter(person=>['甲','乙','丙'].includes(person.name)).map(({characterRef})=>({characterRef,selfFacts:[],subjectiveBaseline:[]}))
   :input.context.actors.filter(actor=>actor.card?.content).map(participantBaseline);
  return {chapterResourceRef:'chapter:chapter-001.md',scene:'开场时人物在门旁',plotPlan:[{id:'talk',goal:'完成本场交谈',mandatory:true,origin:'user',sourceQuote:input.plotRequirements?.scope?.sourceText||input.request,dependencies:[],completionCriteria:'乙实际说出线索'}],participants,opening:[{description:'人物在门旁。',basis:'现场可见',sourceEventIds:[],perceptions:participants.map(p=>({recipient:p.characterRef,channel:'sight',description:'你站在门旁，看见现场其他人。',speechExcerpt:''}))}]};
 }
 if(props.activeCharacterRefs&&props.causalAssessment)return {activeCharacterRefs:input.cast.map(p=>p.characterRef),directions:[],events:[],decision:'autonomous',causalAssessment:{whyNotYet:'正在交谈',motivation:'已有目标',conditions:'近处',opportunity:'可回应',pacing:'尚有变化',nextChange:'听取回应'}};
 if(props.activeCharacterRefs){return {activeCharacterRefs:input.cast.map(p=>p.characterRef),directions:input.cast.map(p=>({characterRef:p.characterRef,objective:p.handle==='人物2'?'本轮提供你知道的钥匙线索。':p.handle==='人物3'?'离开房间，走向院子。':'争取获得下一步线索。',motivation:'完成本人当前交互',stopCondition:'等待他人新回应',sourceIds:[],nodeIds:['talk']})),events:[]};}
 if(props.steps)return {steps:[{kind:input.self.handle==='人物3'?'act':'speak',target:input.self.handle==='人物2'&&(!props.steps.items.properties.target.enum||props.steps.items.properties.target.enum.includes('人物1'))?'人物1':'',delivery:'低声',text:input.self.handle==='人物2'?'钥匙在井边。':input.self.handle==='人物3'?'走向院子':'稍后见。'}],emotion:'平静',privateIntent:'留心本人处境',blocker:''};
 if(props.sceneEnded){const outcomes=Object.entries(input.actualProposals).flatMap(([ref,p])=>p.steps.map(step=>({stepId:step.id,occurred:true,description:step.kind==='speak'?'':step.text,basis:'本人步骤实际执行，屋内近处能听见，院外不能听见',perceptions:(ref==='character:c'?[ref]:['character:a','character:b']).map(recipient=>({recipient,channel:step.kind==='speak'?'hearing':'sight',description:step.kind==='speak'?'听到发言。':step.text,speechExcerpt:step.kind==='speak'?step.text:''}))})));return {...(props.pacingAssessment?{pacingAssessment:{status:'advanced',change:'人物实际交谈并取得先前未知的消息',reason:'本轮消息交接改变后续选择'}}:{}),...(props.nextActiveCharacterRefs?{nextActiveCharacterRefs:[]}:{}),...(props.continuation?{continuation:'next_round'}:{}),outcomes,events:[],scene:'交谈后',sceneEnded:sceneEnds,blocker:'',plotProgress:input.plotPlan.map(n=>({nodeId:n.id,status:sceneEnds?'completed':'active',eventIds:[],eventIndexes:sceneEnds?[Math.min(1,outcomes.length-1)]:[]}))};}
 if(props.route)return {route:'replay',reason:'需要改变关键行为'};
 if(props.decision)return {decision:reviewReject?'revise':'ready',feedback:reviewReject?'裁定与角色步骤冲突':'',issues:reviewReject?[{targetId:'talk',owner:'director',sourceIds:[],revisionGoal:'忠实于本人实际步骤'}]:[]};
 if(props.needsReplay)return {content:'甲把杯子放回桌上。乙凑近，压低了声音。\n\n“钥匙在井边。”\n\n甲心里仍打算亲自核实。门外，丙正朝院子走去。\n'+['风渐渐停了。','茶已经凉了。','树影落在门槛。'][revision%3],needsReplay:false,feedback:'',fromRound:0};
 if(props.entries){const p=input.perceptions.find(p=>p.kind==='statement'&&p.description.includes('钥匙'))||input.perceptions.at(-1);return {entries:p?[{category:'factsKnown',summary:input.self.handle==='人物3'?'我离开房间，走向院子。':input.self.handle==='人物2'?'我向甲说了钥匙位置。':'乙告诉我钥匙在井边，我尚未核实。',basis:input.self.handle==='人物1'?'heard':'experienced',sourcePerceptionIds:[p.id],sourceProposalIds:[],supersedes:[]}]:[]};}
 if(Object.keys(props).every(k=>k.startsWith('character:')))return Object.fromEntries(Object.keys(props).map(ref=>[ref,[{check:'uncertainty',sourceIds:[],targetMemoryId:''}]]));
 return null;
}
function identityResponse(input,props,options){
 const value=baseIdentityResponse(input,props,options);if(!value)return value;
 if(props.delivery?.properties.cast)value.delivery.cast={policy:'unspecified',sourceIndex:0,quote:'',occurrence:0};
 if(props.actorIssues)value.actorIssues=[];
 if(props.chapterEnded){value.chapterEnded=input.enactmentScope==='scene'?false:value.sceneEnded;value.nextScene='';}
 if(props.stateChanges)value.stateChanges=[];
 if(props.admissions)value.admissions=[];
 if(props.readRequest&&(props.activeCharacterRefs||props.sceneEnded||props.participants))value.readRequest={resourceRefs:[],cursor:0};
 if(props.readRequest?.properties.sourceRefs)value.readRequest.sourceRefs=[];
 if(props.steps&&props.kind){value.kind='act';value.readRequest={binding:input.viewBinding,kind:'perceptions',cursor:0};value.mentalChanges=[];value.steps=value.steps.map(step=>({...step,awaitFeedback:true}));}
 if(props.steps&&props.decision)addDecision(value,input);
 if(props.pacingAssessment?.properties.material){value.pacingAssessment.material=true;value.pacingAssessment.eventIndexes=value.outcomes.length?[0]:[];}
 return value;
}
module.exports={identityResponse,addDecision};
