'use strict';
// A beat ends at a meaningful dependency, not after each motion. It changes
// scheduling/visibility, never the actor's choice or an accepted past event.
const version=1;
const actorInstructions=`\n【连续行动单位】一次回应完成你眼下完整的一段言行，不把一句完整答话拆成多个等候。可以说完一层意思，接着完成自己可执行的几个动作，再停在真正需要别人选择、回答或争执裁定处。走路、取放常备物、转身、收拾、递交等普通动作本身不是必须等待的理由；可在steps连续列出，awaitFeedback=false。要求别人做事不能替对方应承或执行；需要对方实际回答才用awaitFeedback=true结束。去取常备纸笔等日常行动可以完整尝试，不因为未逐一登记每件日用物就先问位置或只移动一步；是否成功交裁定。风险、争抢、未知秘密及对方自主选择仍需停下等结果。思考、回想、辨认自己的记忆、斟酌和组织答话在本次调用内完成，不能把“容我想想/回想一下”作为act并awaitFeedback交给导演替你生成过去经历。已给个人资料不足时可受控补读，仍不足则完整说明自己的不确定，并自主选择眼下可执行的回应；不因尚无保证而机械地再找一个中间人。你可以依职责、利益与处境主动尝试当前新行动，这不需要它事先作为旧经历写在基线里；不得预写别人的答复和尝试成功。你实际说出的每句话用speak步骤，不把说话藏在act中。长度服从人物当下要表达的意思，不刻意缩成一句应答，也不凑字。`;
const directorInstructions=`\n【完整情势单位】背景服务events必须填写performerRef（当前登记人物ID），并向执行者本人投递body/sight回执，使其知道自己实际办妥了什么；环境事件performerRef为空。不能只通知受服务者而让执行者继续记着旧任务。以一次有后果的交互/事务为调度单位，不按走一步、问一次、应一声、拿一件物品逐轮排程。普通服务和日常物理过程可在一次外部事件或裁定中完成并投递结果，例如已听清取纸笔要求的背景仆役取来常备纸笔、引路、送饭、递茶；这不是必须独立演出的关键选择。允许符合时代/住所的普通日用物在新事件中首次出现，不能要求新续写的每个杯碟、纸笔早在原文逐件登记；这不支持贵重物、秘密物件、关键线索、伪造历史或与已知缺失/阻碍冲突。routineActorRefs仅允许这些无争议、无信息增量的背景服务。protectedActorRefs也可一次结算本人已经在已接受的言行中明确决定的无争议日常步骤，sourceEventIds须引用该人物本人已发生且尚未用于此类结算的言行；接到吩咐不等于本人已经决定。所有人物的关键回答、拒绝、冲突、关系改变、传递秘密、赴约/求助/承诺等仍必须由本人独立提出。不能用“日常”替主角做决定或替服务者回答关键问题。背景服务以events描述实际结果与看见/听见者，不冒充本人提案，不虚构台词/心理；若服务者已拒绝、物品被争抢或存在真实障碍，转回独立行动。
同一人物已经听清的要求不再机械确认“叫我吗/要什么”；确实没听清才可询问，导演必须把合法可听清的实际原话完整投递。现有动作中用唤道/说道/吩咐等明确标记的逐字引语也是实际言语，可投递原文speechExcerpt，不能以kind=act为由抹去。关键秘密仍只交实际听见者。
人物回想与斟酌不是需要导演代填过去的外部行动。若资料不足，不得凭空补其过去见闻；让本人完整答复或采用现有可执行路径。导演可依据当前已接受时间/地点创设可信的新日常环境条件、可观察的时间推移与物理结果，独立核验后投递给实际感知者；不能因普通环境未在前80回逐条登记而冻结新故事，不得借环境替人物作选择。
临时人物的最小入场可引用本次已接受且occurred=true的事件：sourceRef用event:事件ID，sourceQuote逐字引用事件description，selfFacts同样可引用该来源。已核验的新茶铺、外院等当前场景可支持其眼下可见的最低身份/位置；不必强找原书中不存在的新场景引文。引文存在不等于支持任意经历、作者计划或他人秘密，需独立核验；信上署名只支持署名事实，不能直接证明眼前人就是署名人或让店家知道信件内容。
已接受事件中有人向未登记的当值者、门房、传话者等提出必须回答的问题时，下一次prepare应先用admissions登记该可接触的最小临时人物，再调度其独立回答；这不是虚构其过去经历，也不是导演代答。不得因尚无该人物基线而继续只调度已经提问、只能等待的人。最小入场仅使用已确立的地点/当值身份与当场可听见的话，不赋予秘密或自造人脉；已有正式人物则读取同版资料入场。普通递送不需要接连找新中间人，关键接办选择完成后可一次落实无阻碍路程及交付，目的地关键收话者再独立行动。
chapterScope给出全章原始交付约束，不是角色的私人任务。全章创作不能只完成当前两三个自拟节点便结束；已有自拟节点只是可调整的局部方案。自然收束后换到有关系的下一场，让既有后果传递到不同处境；允许可信时间过渡及外部背景服务，不让所有人一直站在门口。人物基线与认知全部继承，不重建、不泄密。硬性节点都已有实际依据且因果、视角交接和收束已有可写材料时，立即用chapterEnded交给作者。作者负责铺陈、心理承接和篇幅；不要为预估字数追加等待或重复演绎。若关键选择或硬性事实仍无依据，继续演绎到该节点落实。不要靠挪动、等待、反复应承凑轮次或靠长篇解释凑字。`;
const reviewInstructions=`\n【行动粒度核验】完整actorViews或current/proposed个人视图仅列可能改变者；unchangedObservers保留其他人的位置与最近实际见闻/动作，仍须检查他们是否应听见或看见却被漏投。宿主确认这些人的状态未被本候选改动，不代表其不应收到新见闻。凡描述某个已登记人物实际完成日常事务的事件，应有performerRef并同时投递执行者的亲历回执；不能漏写执行者或只通知旁观者。actionPolicy明确区分关键自主决定和无争议的普通服务。核对settlementSources中正式人物所引用的本人原始step，确实明确作出该决定，且本次只结算执行。若依据不足或导入新决定，定位当前候选事件交导演修正，不要求重演已合法历史。允许符合当前处境的日常服务在一个事件内完成，不能仅因纸笔位置未预先登记就驳回合理新事件，不能要求每次取放都有独立角色调用。核对服务者确实收到所需内容；正常声音中明确说出的要求被削成“听见呼唤”属于合法信息遗漏，应修正投递而非安排多轮确认。若实有遮挡/部分听闻则保留范围。不得因此放行主角决定、关键回答/拒绝、秘密知情或冲突结果被导演代写。一个日常事务办妥可改变后续可行动条件，但单次移动、重复应答不是独立剧情进展。合法的短暂承接held不等同stalled；只有事务仍不前进、重复相同承接才算空转。`;
function enabled(s){return s?.protocolVersion===7&&s.actionBeatsVersion===version;}
function fragments(step){
 if(step.kind==='speak')return [step.text];if(step.kind!=='act')return [];
 // Only explicit reporting verbs followed by a colon and quotation marks.
 // Reading a sign, imagining a sentence, or a quoted object is not speech.
 const result=[],re=/(?:说道|问道|答道|喊道|唤道|叫道|喝道|吩咐道|说|问|喊|唤|吩咐)[：:]\s*(?:“([^”]+)”|"([^"\n]+)")/gu;
 for(const match of step.text.matchAll(re)){const clause=step.text.slice(0,match.index).split(/[，。；！？]/u).at(-1);if(/(?:想|准备|打算|将要|试图|未曾|并未|没有|不曾|尚未)/u.test(clause)||/(?:不|没|未|要|将)$/u.test(clause))continue;result.push(match[1]||match[2]);}return result;
}
function permitsExcerpt(step,text){return typeof text==='string'&&text.length>0&&fragments(step).some(fragment=>fragment.includes(text));}
function context(s,{planning=true}={}){
 const protectedActorRefs=s.participants.filter(p=>!p.characterRef.startsWith('ephemeral:')).map(p=>p.characterRef);
 return {version,unit:'consequential_interaction',protectedActorRefs,routineActorRefs:s.participants.filter(p=>p.characterRef.startsWith('ephemeral:')).map(p=>p.characterRef),routineServices:'An uncontested ordinary service after receipt may be completed by a routine actor. A protected actor must first have personally decided the action in an accepted event from their own speech or action, cited in sourceEventIds. Settle only its uncontested execution. Keep important choices, refusals, conflicts, and new knowledge with their actual owners.',authorPlanningSources:(planning?s.context?.sharedSources||[]:[]).filter(x=>x.resourceRef==='outline:master').map(x=>({resourceRef:x.resourceRef,hash:x.hash,kind:'author_plan_not_world_fact',content:x.content})),chapterCompletion:s.chapterCompletion||null,chapterScope:{scope:s.fragmentOnly?'scene':'chapter',minBodyCjk:s.taskConstraints?.minBodyCjk??null,maxBodyCjk:s.taskConstraints?.maxBodyCjk??null,perspective:s.taskConstraints?.narrativePerspective,goal:s.fragmentOnly?'本小剧场实际目标':'完整章节，有足够真实材料与因果收束，局部场景结束不代表全章完成'}};
}
function completionCheck(s,content){
 if(!enabled(s)||s.fragmentOnly)return null;
 const actual=require('../mcp/novelResources').bodyChineseCharacterCount(content),result=require('./taskCompletion').wordCountCheck(actual,s.taskConstraints);
 return result.status==='below_target'||result.status==='over_target'?result:null;
}
function deferCompletion(s,content,result){
 s.partialDraft={content,stateRevision:s.narrativeState?.revision,bodyCount:result};s.chapterCompletion={status:result.status,actual:result.actual,minimum:result.minimum,maximum:result.maximum,draftHash:require('node:crypto').createHash('sha256').update(content).digest('hex')};
 s.feedback.push(result.status==='below_target'?'当前全文仅'+result.actual+'汉字，低于完整章节要求'+result.minimum+'。保留全部事实和有效正文，继续有实际后果的场景及交接，不重演，不以解释或重复填字；局部节点不是整回目标。':'当前全文超过篇幅上限，保留关键事实及有效对白，在原作者范围压缩重复表达，不重演。');
 if(result.status==='below_target'){s.ended=false;s.forcePrepareOnNextRound=true;}
 s.status='paused';s.phase=result.status==='below_target'?'directing':'author';s.pauseReason='chapter_length';s.error='完整章节篇幅目标未满足，短稿已保留，不能标记完成。';
}
function decorateSchema(s,profile,schema){
 if(!enabled(s)||profile!=='director'||!schema.properties?.events)return schema;
 const next=structuredClone(schema);next.properties.events.items.properties.performerRef={type:'string',enum:['',...s.participants.map(p=>p.characterRef)],description:'Ordinary service performer. A registered formal performer needs their own accepted speech or action in sourceEventIds. Leave empty for ambient events. Include the performer’s own sight/body receipt.'};return next;
}
function validateRoutineReceipt(s,draft,earlierEvents=[]){
 if(!enabled(s)||!draft.performerRef)return;
 const fail=message=>{throw require('./contracts').contractError(message,'roleplay_action_ownership');};
 if(!s.participants.some(p=>p.characterRef===draft.performerRef))fail('日常事务执行者必须是当前已登记的人物');
 if(!draft.performerRef.startsWith('ephemeral:')){
  const used=new Set([...s.events,...earlierEvents].filter(event=>event.routinePerformerRef===draft.performerRef).flatMap(event=>event.sourceEventIds||[]));
  const accepted=new Set((draft.sourceEventIds||[]).filter(id=>!used.has(id)));
  if(!s.events.some(event=>accepted.has(event.id)&&event.occurred&&['action','speech'].includes(event.origin)&&event.actorRef===draft.performerRef&&event.sourceStepId))fail('正式人物的日常事务须有尚未结算的本人已接受言行作为依据');
 }
 if(!draft.perceptions.some(p=>p.recipient===draft.performerRef&&['body','sight'].includes(p.channel)))throw require('./contracts').contractError('背景服务缺少执行者本人的实际动作回执；必须同时投递其亲历结果，不能令其忘记刚已完成的动作','roleplay_action_ownership');
}
function settlementSources(s,events){
 const cited=new Set(events.filter(event=>event.routinePerformerRef&&!event.routinePerformerRef.startsWith('ephemeral:')).flatMap(event=>event.sourceEventIds||[]));
 if(!cited.size)return [];
 const rounds=new Map((s.rounds||[]).map(round=>[round.number,round]));
 return s.events.filter(event=>cited.has(event.id)).map(event=>({
  event,
  step:rounds.get(event.round)?.proposals?.[event.actorRef]?.steps?.find(step=>step.id===event.sourceStepId)||null
 }));
}
function instructionSuffix(s,identity){if(!enabled(s))return '';return identity==='actor'?actorInstructions:['director_prepare','director_resolve'].includes(identity)?directorInstructions:identity==='resolution_review'?reviewInstructions:'';}
function repairInstructions(s){const profile=require('../../domain/roleplayProfiles.mjs').roleplayProfileInstructions(s.roleplayProfile),snapshot=Object.fromEntries(Object.entries(require('./roleplayNarrativePrompts')).map(([identity,text])=>{const combined=text+(identity==='actor'?profile:'')+instructionSuffix(s,identity)+require('./roleplayAgency').instructionSuffix(s,identity)+require('./roleplayDependencies').instructionSuffix(s,identity);return [identity,require('./roleplayAgency').prompt(s,identity,combined)];}));return {instructionSnapshot:snapshot,instructionVersion:require('node:crypto').createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')};}
module.exports={version,enabled,fragments,permitsExcerpt,context,completionCheck,deferCompletion,decorateSchema,validateRoutineReceipt,settlementSources,instructionSuffix,repairInstructions,actorInstructions,directorInstructions,reviewInstructions};
