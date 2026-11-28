'use strict';

// A current choice is not a historical fact. This contract records who owns
// the choice and where its next real dependency lies; it never chooses for an
// actor, establishes a world outcome, or grades a refusal as failed progress.
const {contractError}=require('./contracts');
const version=2;
const kinds=['respond','attempt','accept','decline','delegate','wait','withdraw','read'];
const dependencies=['none','other_response','external_result','chosen_wait'];
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const string={type:'string'};
const fail=message=>{throw contractError(message,'roleplay_response_invalid');};
const enabled=s=>s?.protocolVersion===7&&[1,2].includes(s.agencyVersion);
const lean=s=>s?.protocolVersion===7&&s.agencyVersion===2;

function choiceForInput(p){return {proposalId:p.proposalId,steps:structuredClone(p.steps||[])};}
function mindForInput(mind={}){
 return Object.fromEntries(Object.entries(mind).map(([domain,slots])=>[domain,Object.fromEntries(Object.entries(slots).filter(([,v])=>!['emotion','intention'].includes(domain)||v.key!=='current'))]));
}

function personalIds(packet){
 return new Set([...(packet.self?.facts||[]),...(packet.subjectiveBaseline||[]),...(packet.perceptions||[])].map(x=>x.id)
  .concat((packet.ownResponsesAndResults||[]).map(x=>x.proposalId)).filter(Boolean));
}

function handles(packet){
 // Do not accept a cast list or inspect the shared session here.
 return [...new Set([packet.self?.handle,...(packet.perceptions||[]).map(p=>p.subjectHandle),
  ...(packet.readable?.knownHandles||[]),...(packet.ownResponsesAndResults||[]).flatMap(p=>(p.steps||[]).map(step=>step.target))]
  .filter(x=>typeof x==='string'&&/^人物\d+$/u.test(x)))];
}

function enrichInput(s,packet){
 if(!enabled(s))return packet;
 if(lean(s))return {...packet,currentMentalState:mindForInput(packet.currentMentalState),ownResponsesAndResults:(packet.ownResponsesAndResults||[]).map(choiceForInput)};
 const recent=packet.ownResponsesAndResults||[],last=recent.at(-1);
 const lastStep=last?.steps?.at(-1);
 const visiblePerceptions=new Set((packet.perceptions||[]).map(p=>p.id));
 const intentions=Object.values(packet.currentMentalState?.intention||{}).filter(x=>x&&typeof x.key==='string'&&typeof x.value==='string');
 return {...packet,decisionContext:{
  version,
  personalBasis:{selfIds:(packet.self?.facts||[]).map(x=>x.id),experienceIds:(packet.subjectiveBaseline||[]).map(x=>x.id)},
  currentIntentions:intentions.map(({key,value})=>({key,value})),
  currentIntentionsAreRevisable:true,
  newPerceptionIds:(packet.currentSituation?.newPerceptionIds||[]).filter(id=>visiblePerceptions.has(id)),
  recentChoices:recent.map(p=>({proposalId:p.proposalId,...(p.decision?{decision:structuredClone(p.decision)}:{})})),
  // A historical boundary is not labelled unresolved: only the actor's own
  // newly delivered results can tell them whether it has since been answered.
  lastBoundary:lastStep?.awaitFeedback?{proposalId:last.proposalId,stepId:lastStep.id||'',kind:lastStep.kind,target:lastStep.target||'',text:lastStep.text}:null,
 }};
}

function decisionSchema(packet){
 return object({
  kind:{type:'string',enum:kinds},
  stake:{type:'string',description:'一句本人的当前利害或想得到/避免什么；可自主形成新意图，不补造旧经历。不写推理过程。补读时为空。'},
  basisIds:{type:'array',items:string,description:'只引用本人实际见闻、个人基线或本人旧选择；自主新意图可为空，不需要找历史证明自己有权选择。'},
  stepIndexes:{type:'array',items:{type:'integer',minimum:0},description:'本次steps中真正表达或执行该选择的序号；补读时为空。'},
  dependency:object({
   kind:{type:'string',enum:dependencies},
   stepIndex:{type:'integer',minimum:-1},
   target:{type:'string',enum:['',...handles(packet)]},
   condition:{type:'string',description:'还需对方回答或外部发生什么；只描述依赖，不宣称结果已发生。自选等待写其期待的变化；无依赖或补读为空。'},
  }),
 });
}

function decorateSchema(s,profile,schema,packet){
 if(lean(s)&&profile==='director'&&packet.stage==='resolve'){
  const next=structuredClone(schema),ids=Object.values(packet.actualProposals||{}).flatMap(p=>[p.proposalId,...p.steps.map(x=>x.id)]);
  next.properties.actorIssues={type:'array',items:object({targetId:{type:'string',enum:ids.length?ids:['__none__']},owner:{type:'string',enum:['actor']},sourceIds:{type:'array',items:string},revisionGoal:string})};
  next.required.push('actorIssues');return next;
 }
 if(!enabled(s)||profile!=='actor')return schema;
 if(lean(s))return schema;
 const next=structuredClone(schema);
 next.properties.decision=decisionSchema(packet);
 if(!next.required.includes('decision'))next.required.push('decision');
 return next;
}

function bindDecision(s,value,packet){
 if(!enabled(s)||lean(s))return null;
 const d=value.decision,steps=value.steps||[];
 if(!d||!kinds.includes(d.kind)||typeof d.stake!=='string'||!Array.isArray(d.basisIds)||!Array.isArray(d.stepIndexes)||!d.dependency)fail('缺少本人的当前选择及真实反馈边界');
 const dep=d.dependency;
 if(!dependencies.includes(dep.kind)||!Number.isSafeInteger(dep.stepIndex)||typeof dep.target!=='string'||typeof dep.condition!=='string')fail('人物选择的反馈依赖结构无效');
 const allowed=personalIds(packet);
 // A controlled read may have delivered more personal records in this same
 // identity dialogue. Accept only this identity's stored records, never the
 // global event index, another actor's knowledge, or author planning sources.
 const ref=s.participants?.find(p=>p.handle===packet.self?.handle)?.characterRef;
 const actor=ref&&s.narrativeState?.actors?.[ref];
 for(const item of [...(actor?.baseline||[]),...(actor?.perceptions||[])])allowed.add(item.id);
 for(const choice of actor?.choices||[])allowed.add(choice.proposalId);
 if(d.basisIds.some(id=>typeof id!=='string'||!allowed.has(id))||new Set(d.basisIds).size!==d.basisIds.length)fail('当前选择只能引用本人的资料；新选择可用空basisIds，不可补造历史依据');
 if(!['',...handles(packet)].includes(dep.target))fail('反馈依赖只能指向本人已知对象；未知对象留空并描述待发生的反馈');
 if(value.kind==='read'){
  if(d.kind!=='read'||d.stake!==''||d.basisIds.length||d.stepIndexes.length||dep.kind!=='none'||dep.stepIndex!==-1||dep.target!==''||dep.condition!=='')fail('补读时decision须为read，利害/依据/步骤为空且无行动依赖');
  return structuredClone(d);
 }
 if(d.kind==='read'||!d.stake.trim()||!d.stepIndexes.length||new Set(d.stepIndexes).size!==d.stepIndexes.length||d.stepIndexes.some(i=>!Number.isSafeInteger(i)||i<0||!steps[i]))fail('当前选择须有简短本人利害并绑定本次实际步骤；不要求旧历史证明新选择');
 const last=steps.at(-1);
 if(dep.kind==='none'){
  if(dep.stepIndex!==-1||dep.target!==''||dep.condition!==''||last?.awaitFeedback)fail('无反馈依赖应使用-1与空目标/条件；实际等待须说明真实依赖');
 }else{
  if(dep.stepIndex!==steps.length-1||!last?.awaitFeedback||!dep.condition.trim())fail('反馈依赖须绑定本次最后一个awaitFeedback步骤并写明所待变化');
  if(dep.kind==='other_response'&&last.target&&dep.target!==last.target)fail('所等答复对象须与最后的真实请求对象一致');
  if(dep.kind==='chosen_wait'&&last.kind!=='wait')fail('自主停留应绑定本人的wait步骤；不能把回想或组织答话交给外界完成');
 }
 // No semantic keyword scan: deceit, refusal, uncertainty, silence and a
 // change of mind remain valid. Meaning/evidence is checked independently.
 return structuredClone(d);
}

const actorInstructions=`\n【当前选择记录】decisionContext只整理已给个人资料和本人旧选择；currentIntentions可维持也可改变，不是必须重复执行的命令。decision.stake用一句话记录当前想得到或避免什么，不写推理过程；kind记录回应、尝试、接办、拒绝、转托、等待或退出，没有优先答案。basisIds只引本人依据，自主新意图允许[]；stepIndexes绑定本次言行。需要真实反馈时dependency绑定最后一个awaitFeedback步骤，写明所待变化；自选停留用chosen_wait，回想/组织答话在本次调用内完成。无依赖用none、stepIndex=-1及空target/condition。补读用kind=read，其余为空且dependency为none。`;
const reviewInstructions=`\n【选择与结果分开核验】decision是演员本人的当前选择记录，stake是本人当前利害，不是新的世界事实或被强加的历史。演员新形成的意图、接办、拒绝、谎言、改意和自主停留不需要原文曾发生过；只有它所声称的事实/知识及外部结果需要对应依据。核对decision与真实steps是否一致、所待反馈是否确需外界、依赖是否已经得到回应；不要因无成功保证而退回自主尝试，也不要因kind/措辞变化就判有进展。stepIndexes/依赖绑定通过只证明结构完整，不证明行为有用或文学质量合格。不要把同样的转托和确认反复评为有意义；也不能为推进而替本人改变决定。`;
function instructionSuffix(s,identity){
 if(!enabled(s)||lean(s))return '';
 return identity==='actor'?actorInstructions:['director_prepare','director_resolve','resolution_review'].includes(identity)?reviewInstructions:'';
}

function actorPrompt(s,baseText){
 if(lean(s))return `你就是self所指的人，按自己的性格、欲望、经历和眼前处境说话、做事。可以隐瞒、误判、说谎、敷衍、退避或沉默，也可以尝试和改意；不必解释选择是否稳妥或向读者讲清全部动机。
你只得到本人的资料与见闻。台词是你声称的话，不负责替世界担保真假；行动写你实际要做的事，外部后果由裁定给出，不代写他人的决定或反应。一次列完连续的一段言行，到真正依赖他人回应或外部结果处才停止，最后一步awaitFeedback=true；其余为false。
返回约定JSON，steps写对白和行动，target用已知handle或空。emotion、privateIntent、blocker可空；privateIntent只需必要的本次打算，不作风险说明。mentalChanges仅记录需跨场景保持的认识或目标变化，无则[]；key=current的情绪/打算仅属本次，不续作长期目标，其他key标识具体认识，previousValue用已给原值，依据只引本人资料ID，自己的意图/情绪可用self_choice。猜测、谎言不写作已证实的世界事实。
需要补读时kind=read，steps/mentalChanges为空，readRequest用viewBinding及perceptions/choices/baseline与cursor；否则kind=act并填同binding占位。不需提供方案比较、利害分析或自我评价。
`+require('../../domain/roleplayProfiles.mjs').roleplayProfileInstructions(s.roleplayProfile).split('\n').filter(line=>!line.startsWith('direction：')).join('\n');
 if(!enabled(s))return baseText;
 // Replace the broad historical wording, rather than layering a contradictory
 // permission below it. Only the explicitly frozen new feature gets this text.
 return baseText
  .replace('你就是self所指的人。依据自己的性格、经历、关系、信念、欲望和眼前实际处境持续行动。',
   '你就是self所指的人。从本人性格、经历、关系与眼前处境出发，自己选择当前在乎什么、承担什么和怎样行动。没有现成目标时也可形成新意图；不替别人决定，不把新意图伪装成过去经历。')
  .replace('你自主决定关注什么、如何理解、说什么、采取何种策略与动作、情绪如何变化。允许沉默、拒绝、误解、犹疑、自我修正和改意。不要预写别人的回应或把行动尝试写成成功；等待实际反馈再选择。只用自己知道的内容，不依据原著后文、外部故事常识或未交付的记忆预知未来。没有依据的信息保持未知。',
   '关注、理解、措辞、策略、动作和情绪由你选择；可接办、拒绝、试探、说谎、沉默、犹疑或改意，不要求人人勇敢或每轮推进。当前决定和承诺尝试不需要过去发生过，也不需要保证成功；可以承担失败或得罪人的可能。只在后续行动确实依赖对方选择或外部结果时停止，不能预写别人回应或宣称尝试已成功。事实未知只限制你声称知道什么，不禁止依已有信息选择眼下的尝试；不凭空补造旧经历、职位权限、秘密或原著后文。说出的猜测或谎言仍只是你的话，不自动成为世界事实。')
  .replace('direction：从自己现在的意图与已知处境出发选择。需要对方或外界反馈时停下来等待，再决定下一步。',
   'direction：依据已知处境自行维持或改变意图。能由自己完成的一段言行连续完成，只在真正依赖他人或外界结果的边界停下。');
}

const resolveInstructions=`你是独立于演员的结果裁定者。一次核对真实提案与actorViews中的本人合法输入，并裁定外部后果、个人见闻及下一步可行动者。台词只建立发言事实，允许说谎、猜测、敷衍和退避；没有成功保证或没解释动机不是错误。只有本人凭空拥有未知信息、行动归属越界或违反明确约束才列actorIssues，引用具体提案/步骤与依据；无则[]，不要求诚实汇报。不得替其他人物回答、决定或产生内心。
outcomes逐一对应真实stepId，occurred说明实际执行与否，basis简短说明条件；perceptions只给实际感知者，speechExcerpt须是实际说出的原话片段。本人也须得到尝试的可感知结果，包括未应声、失败或尚无结果；不据此推断隐秘原因。stateChanges仅写有据世界变化，个人信念不因世界改变自动刷新。需新增机会或关键人物时让nextActiveCharacterRefs=[]交导演准备。
plotProgress依实际事件评估；场景结束和章节结束分别判断。pacingAssessment依据实际新信息、选择、关系、身体或目标后果，重复承诺、改说同一问话、无对象的继续询问不算新进展；有作用的情绪停留可held。nextActiveCharacterRefs列自然回应者，无需逐轮另拟方案。未知历史不补造，合理当前外部后果可裁定。只返回约定JSON，不总结人物为何选择得当。`;
function prompt(s,identity,baseText){
 const beats=require('./roleplayActionBeats').enabled(s);
 if(lean(s)&&identity==='director_resolve')return resolveInstructions+(beats?'\n日常无争议取放、递送等可一次裁定，不拆成机械应答。events有动作者时填performerRef并给本人body/sight回执；正式人物只结算已接受的本人决定，以sourceEventIds引用原言行，不能新增关键选择、冲突、秘密和台词。硬性节点已落实且现有材料足以写出因果、视角承接和收束时，直接结束演绎交作者处理篇幅，不为字数多演。':'');
 if(lean(s)&&identity==='actor')return actorPrompt(s,baseText)+(beats?'\n常备物取放、走动、连续答话可同轮完成。回想与斟酌在本次内完成，不交导演生成过去；同轮保留实际说出的话和自己能尝试的动作。':'');
 return identity==='actor'?actorPrompt(s,baseText):baseText;
}
module.exports={version,enabled,lean,choiceForInput,mindForInput,prompt,enrichInput,decorateSchema,bindDecision,instructionSuffix,actorPrompt,actorInstructions,reviewInstructions};
