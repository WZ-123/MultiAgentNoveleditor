'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const agency=require('../src/main/codex-runtime/roleplayAgency');

function fixture(){
 const packet={self:{handle:'人物1',facts:[{id:'self',text:'我在店内当值。'}]},subjectiveBaseline:[{id:'experience',text:'我厌恶被人轻慢。'}],
  currentMentalState:{intention:{current:{key:'current',value:'先等等看。'}}},currentSituation:{newPerceptionIds:['heard','not-delivered']},
  perceptions:[{id:'heard',channel:'hearing',description:'人物2请我传话。',subjectHandle:'人物2'}],
  ownResponsesAndResults:[{proposalId:'old',steps:[{id:'old-step',kind:'speak',text:'我先想一想。',target:'人物2',awaitFeedback:true}],privateIntent:'先等。'}],readable:{knownHandles:['人物1','人物2']}};
 const s={protocolVersion:7,agencyVersion:1,participants:[{characterRef:'ephemeral:keeper',handle:'人物1'},{characterRef:'character:guest',handle:'人物2'}],
  narrativeState:{actors:{'ephemeral:keeper':{baseline:[{id:'self'},{id:'experience'}],perceptions:[{id:'heard'},{id:'read-later'}],choices:[]},'character:guest':{baseline:[{id:'secret'}],perceptions:[],choices:[]}}},worldSecret:'周成的真实去向'};
 return {s,packet};
}
function response(kind='accept'){
 return {kind:'act',steps:[{kind:'speak',target:'人物2',text:'我去试着送，未必成，你在这里等我回话。',awaitFeedback:false},{kind:'act',target:'',text:'收好口信，出门试寻收话人。',awaitFeedback:true}],decision:{kind,stake:'把眼前差事接下来，省得来回传问。',basisIds:[],stepIndexes:[0,1],dependency:{kind:'external_result',stepIndex:1,target:'',condition:'看出门后能否找到收话人。'}}};
}

test('frozen versions receive neither the new input, schema nor decision requirement',()=>{
 const {s,packet}=fixture(),schema={type:'object',properties:{steps:{type:'array'}},required:['steps']};
 for(const old of [{...s,agencyVersion:undefined},{...s,protocolVersion:6},{...s,agencyVersion:999}]){
  assert.equal(agency.enrichInput(old,packet),packet);assert.equal(agency.decorateSchema(old,'actor',schema,packet),schema);
  assert.equal(agency.bindDecision(old,{},packet),null);assert.equal(agency.instructionSuffix(old,'actor'),'');
 }
});
test('decision context preserves only already delivered personal inputs and treats intentions as revisable',()=>{
 const {s,packet}=fixture(),before=structuredClone(packet),value=agency.enrichInput(s,packet);
 assert.deepEqual(packet,before);assert.deepEqual(value.decisionContext.personalBasis,{selfIds:['self'],experienceIds:['experience']});
 assert.equal(value.decisionContext.currentIntentionsAreRevisable,true);assert.deepEqual(value.decisionContext.newPerceptionIds,['heard']);
 assert.equal(value.decisionContext.lastBoundary.text,'我先想一想。');assert.equal('unresolved' in value.decisionContext.lastBoundary,false);
 assert.equal(JSON.stringify(value).includes('周成的真实去向'),false);assert.equal(JSON.stringify(value).includes('secret'),false);
});
test('actor schema includes own decision and only known handles without changing the old schema',()=>{
 const {s,packet}=fixture(),schema={type:'object',properties:{steps:{type:'array'}},required:['steps']},out=agency.decorateSchema(s,'actor',schema,packet);
 assert.deepEqual(out.properties.decision.properties.dependency.properties.target.enum,['','人物1','人物2']);
 assert.equal(schema.properties.decision,undefined);assert.equal(agency.decorateSchema(s,'director',schema,packet),schema);
});
test('taking responsibility for a new attempt does not require historical evidence or a guarantee',()=>{
 const {s,packet}=fixture(),value=response(),before=structuredClone(value),bound=agency.bindDecision(s,value,packet);
 assert.deepEqual(value,before);assert.deepEqual(bound,value.decision);assert.notEqual(bound,value.decision);assert.deepEqual(bound.basisIds,[]);
 assert.equal('world' in bound,false);assert.equal('occurred' in bound,false);
});
test('refusal, a lie, a changed intention and an effective pause are not rejected for failing to advance',()=>{
 const {s,packet}=fixture();
 for(const [kind,text]of [['decline','我不替你跑这趟。'],['respond','他已经走了。'],['withdraw','我不等了，先回去报个信。']]){
  const value=response(kind);value.steps=[{kind:'speak',target:'人物2',text,awaitFeedback:false}];value.decision.stepIndexes=[0];value.decision.dependency={kind:'none',stepIndex:-1,target:'',condition:''};
  assert.equal(agency.bindDecision(s,value,packet).kind,kind);
 }
 const pause=response('wait');pause.steps=[{kind:'wait',target:'',text:'坐下压住火气，等对方先开口。',awaitFeedback:true}];pause.decision.stepIndexes=[0];pause.decision.dependency={kind:'chosen_wait',stepIndex:0,target:'人物2',condition:'等对方先开口。'};
 assert.equal(agency.bindDecision(s,pause,packet).kind,'wait');
});
test('binding validates an actual external boundary without inferring that a reply or success occurred',()=>{
 const {s,packet}=fixture(),value=response();value.steps=[{kind:'speak',target:'人物2',text:'你肯不肯亲自去？',awaitFeedback:true}];value.decision.stepIndexes=[0];value.decision.dependency={kind:'other_response',stepIndex:0,target:'人物2',condition:'对方是否肯亲自去。'};
 assert.equal(agency.bindDecision(s,value,packet).dependency.kind,'other_response');
 value.decision.dependency.target='';assert.throws(()=>agency.bindDecision(s,value,packet),{code:'roleplay_response_invalid'});
 value.decision.dependency.target='人物2';value.decision.dependency.stepIndex=1;assert.throws(()=>agency.bindDecision(s,value,packet),{code:'roleplay_response_invalid'});
 value.decision.dependency.stepIndex=0;value.steps[0].awaitFeedback=false;assert.throws(()=>agency.bindDecision(s,value,packet),{code:'roleplay_response_invalid'});
});
test('invented history, another actor evidence and hidden handles cannot support a decision',()=>{
 const {s,packet}=fixture();
 for(const basis of ['secret','global-event','self_choice','outline:master']){const value=response();value.decision.basisIds=[basis];assert.throws(()=>agency.bindDecision(s,value,packet),{code:'roleplay_response_invalid'});}
 const value=response();value.decision.dependency.target='人物99';assert.throws(()=>agency.bindDecision(s,value,packet),{code:'roleplay_response_invalid'});
 value.decision.dependency.target='';value.decision.basisIds=['read-later'];assert.deepEqual(agency.bindDecision(s,value,packet).basisIds,['read-later']);
});
test('a remembered decision remains personal data, not a command or knowledge sent to another actor',()=>{
 const {s,packet}=fixture();packet.ownResponsesAndResults[0].decision=response().decision;
 const one=agency.enrichInput(s,packet);assert.equal(one.decisionContext.recentChoices[0].decision.kind,'accept');
 one.decisionContext.recentChoices[0].decision.stake='changed';assert.notEqual(packet.ownResponsesAndResults[0].decision.stake,'changed');
 const other=agency.enrichInput(s,{self:{handle:'人物2',facts:[]},perceptions:[],ownResponsesAndResults:[],readable:{knownHandles:['人物2']}});
 assert.deepEqual(other.decisionContext.recentChoices,[]);assert.equal(JSON.stringify(other).includes('把眼前差事'),false);
});
test('read requests carry no new choice or feedback claim',()=>{
 const {s,packet}=fixture(),read={kind:'read',steps:[],decision:{kind:'read',stake:'',basisIds:[],stepIndexes:[],dependency:{kind:'none',stepIndex:-1,target:'',condition:''}}};
 assert.equal(agency.bindDecision(s,read,packet).kind,'read');read.decision.stake='已经决定替他办好';assert.throws(()=>agency.bindDecision(s,read,packet),{code:'roleplay_response_invalid'});
});
test('empty and contradictory decision metadata cannot pass silently as an action',()=>{
 const {s,packet}=fixture();
 for(const mutate of [v=>v.decision.stake='',v=>v.decision.stepIndexes=[],v=>v.decision.stepIndexes=[3],v=>v.decision.dependency={kind:'none',stepIndex:-1,target:'',condition:''},v=>v.decision.dependency.kind='chosen_wait']){
  const value=response();mutate(value);assert.throws(()=>agency.bindDecision(s,value,packet),{code:'roleplay_response_invalid'});
 }
});
test('new frozen actor prompt replaces blanket waiting while preserving knowledge and explicit input boundaries',()=>{
 const {s}=fixture(),base=require('../src/main/codex-runtime/roleplayAutonomyPrompts').actor;
 const text=agency.actorPrompt(s,base);
 assert.equal(text.includes('等待实际反馈再选择'),false);assert.ok(text.includes('可以承担失败或得罪人的可能'));
 assert.ok(text.includes('不凭空补造旧经历、职位权限、秘密或原著后文'));
 assert.ok(text.includes('self.facts是你认识的自己'));assert.equal(agency.actorPrompt({...s,agencyVersion:undefined},base),base);
});

test('speaker feedback survives exact quote projection without extending a listener or frozen protocol',()=>{
 const protocol=require('../src/main/codex-runtime/roleplayProtocol');
 const s={protocolVersion:7,agencyVersion:1,participants:[{characterRef:'character:a',handle:'人物1'},{characterRef:'character:b',handle:'人物2'}],events:[]};
 const round={number:1,proposals:{'character:a':{proposalId:'p',steps:[{id:'step',kind:'speak',text:'有人在么？',awaitFeedback:true}]}}};
 const outcomes=[{stepId:'step',occurred:true,description:'',basis:'本人出声后未听见应答；不证明屋内无人。',perceptions:[{recipient:'character:a',channel:'hearing',description:'话说完后，未听见应声。',speechExcerpt:'有人在么？'},{recipient:'character:b',channel:'hearing',description:'此附带描述不得扩入他人听闻。',speechExcerpt:'有人在么？'}]}];
 const batch=protocol.materialize(s,round,outcomes);
 assert.deepEqual(batch.perceptions.filter(p=>p.recipient==='character:a').map(p=>[p.kind,p.description]),[['statement','人物1说：“有人在么？”'],['observation','话说完后，未听见应声。']]);
 assert.deepEqual(batch.perceptions.filter(p=>p.recipient==='character:b').map(p=>p.description),['人物1说：“有人在么？”']);
 assert.equal(protocol.materialize({...s,agencyVersion:0},round,outcomes).perceptions.length,2);
 assert(batch.perceptions.every(p=>p.eventId===batch.events[0].id&&p.sourceStepId==='step'));
});
