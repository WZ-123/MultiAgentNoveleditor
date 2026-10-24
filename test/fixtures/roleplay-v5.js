'use strict';
function identityResponse(input,props,{sceneEnds=true,reviewReject=false,revision=1}={}){
 if(props.intent)return {intent:'表现交谈中的判断',readerExperience:'随信息揭示理解人物',revelationStrategy:'关键交流停留，过程概述',styleClaimIds:[],factIds:input.recorder.chronology.slice(0,1)};
 if(props.readRequest)return {kind:'draft',content:'甲把杯子放回桌上，听乙说了钥匙的位置，仍打算亲自核实。'+['风渐渐停了。','茶已经凉了。','树影落在门槛。'][revision%3],feedback:'',fromRound:0,readRequest:{binding:input.binding,eventIds:[],round:0,kind:'all',characterRef:'',cursor:0}};
 if(props.participants){
  const actors=input.context.actors.filter(a=>a.card?.content),participants=actors.map(a=>{const card=JSON.parse(a.card.content),name=card.name;const text=name==='乙'?'我叫乙，性格沉稳，知道钥匙在井边。':name==='丙'?'我叫丙，性格直率。':'我叫甲，性格谨慎。';return {characterRef:a.characterRef,selfFacts:[{text,quote:card.personality||name,sourceRef:a.card.resourceRef}],subjectiveBaseline:[]};});
  return {chapterResourceRef:'chapter:chapter-001.md',scene:'开场时人物在门旁',plotPlan:[{id:'talk',goal:'完成本场交谈',mandatory:true,origin:'user',sourceQuote:input.request,dependencies:[],completionCriteria:'乙实际说出线索'}],participants,opening:[{description:'人物在门旁。',basis:'现场可见',sourceEventIds:[],perceptions:participants.map(p=>({recipient:p.characterRef,channel:'sight',description:'你站在门旁，看见现场其他人。',speechExcerpt:''}))}]};
 }
 if(props.activeCharacterRefs){return {activeCharacterRefs:input.cast.map(p=>p.characterRef),directions:input.cast.map(p=>({characterRef:p.characterRef,objective:p.handle==='人物2'?'本轮提供你知道的钥匙线索。':p.handle==='人物3'?'离开房间，走向院子。':'争取获得下一步线索。',motivation:'完成本人当前交互',stopCondition:'等待他人新回应',sourceIds:[],nodeIds:['talk']})),events:[]};}
 if(props.steps)return {steps:[{kind:input.self.handle==='人物3'?'act':'speak',target:input.self.handle==='人物2'?'人物1':'',delivery:'低声',text:input.self.handle==='人物2'?'钥匙在井边。':input.self.handle==='人物3'?'走向院子':'稍后见。'}],emotion:'平静',privateIntent:'留心本人处境',blocker:''};
 if(props.sceneEnded){const outcomes=Object.entries(input.actualProposals).flatMap(([ref,p])=>p.steps.map(step=>({stepId:step.id,occurred:true,description:step.kind==='speak'?'':step.text,basis:'本人步骤实际执行，屋内近处能听见，院外不能听见',perceptions:(ref==='character:c'?[ref]:['character:a','character:b']).map(recipient=>({recipient,channel:step.kind==='speak'?'hearing':'sight',description:step.kind==='speak'?'听到发言。':step.text,speechExcerpt:step.kind==='speak'?step.text:''}))})));return {...(props.continuation?{continuation:'next_round'}:{}),outcomes,events:[],scene:'交谈后',sceneEnded:sceneEnds,blocker:'',plotProgress:input.plotPlan.map(n=>({nodeId:n.id,status:sceneEnds?'completed':'active',eventIds:[],eventIndexes:sceneEnds?[Math.min(1,outcomes.length-1)]:[]}))};}
 if(props.route)return {route:'replay',reason:'需要改变关键行为'};
 if(props.decision)return {decision:reviewReject?'revise':'ready',feedback:reviewReject?'裁定与角色步骤冲突':'',issues:reviewReject?[{targetId:'talk',owner:'director',sourceIds:[],revisionGoal:'忠实于本人实际步骤'}]:[]};
 if(props.needsReplay)return {content:'甲把杯子放回桌上。乙凑近，压低了声音。\n\n“钥匙在井边。”\n\n甲心里仍打算亲自核实。门外，丙正朝院子走去。\n'+['风渐渐停了。','茶已经凉了。','树影落在门槛。'][revision%3],needsReplay:false,feedback:'',fromRound:0};
 if(props.entries){const p=input.perceptions.find(p=>p.kind==='statement'&&p.description.includes('钥匙'))||input.perceptions.at(-1);return {entries:p?[{category:'factsKnown',summary:input.self.handle==='人物3'?'我离开房间，走向院子。':input.self.handle==='人物2'?'我向甲说了钥匙位置。':'乙告诉我钥匙在井边，我尚未核实。',basis:input.self.handle==='人物1'?'heard':'experienced',sourcePerceptionIds:[p.id],sourceProposalIds:[],supersedes:[]}]:[]};}
 if(Object.keys(props).every(k=>k.startsWith('character:')))return Object.fromEntries(Object.keys(props).map(ref=>[ref,[{check:'uncertainty',sourceIds:[],targetMemoryId:''}]]));
 return null;
}
module.exports={identityResponse};
