// Historical v3 fixtures only. Not imported by the production runtime.
'use strict';
const {listResourceDescriptors,readResource}=require('../../src/main/mcp/novelResources');
const {contractError}=require('../../src/main/codex-runtime/contracts');
const {normalizeTaskConstraints}=require('../../src/main/codex-runtime/taskLedger');
const {validateExplicitConstraints,enums,booleans,numbers}=require('../../src/main/codex-runtime/taskRequirements');
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const list=items=>({type:'array',items});
function intentSchema(descriptors,unavailable,continuations) {
  const refs=descriptors.map(r=>r.resourceRef),characters=descriptors.filter(r=>r.kind==='character').map(r=>r.resourceRef);
  const ref=values=>values.length?{type:'string',enum:values}:{type:'string'};
  // Empty catalogues have no selectable identity. A sentinel enum teaches the
  // model to emit a reference that the host must then reject.
  const refsList=values=>({...list(ref(values)),maxItems:values.length,description:'仅选择目录中的实际引用；没有适用项时返回空数组 []。'});
  const fields={};
  for(const [key,values] of Object.entries(enums))fields[key]={type:'string',enum:values};
  fields.wordCountScope.description='字数统计范围：whole_novel为全书，target_resources为指定现有资源，saved_resources为本次保存资源，new_writing仅指明确要求新增章节的任务并限制不得覆盖原有章节。改写当前章节使用target_resources或saved_resources，即使要求另一版本或新写措辞也不能选new_writing。';
  fields.operation.description='无条件创作/指定改写为write/edit。先检查、有问题才修、无问题保留属于review并启用reviewRequired与repairRequired，可用project但不强制虚构修改。纯审查不修复仍为review且read_only。';
  for(const key of booleans)fields[key]={type:'boolean'};
  fields.requiresCompleteEnding.description='用户要求完整结局、将是否构成完整结局作为验收或独立评阅目标时为true，纯只读审查同样适用，不要求同时创作或保存。仅讨论结局概念、明确不要求完整结局、或审查其他方面时为false。true只建立评阅义务，不预判正文已经通过。';
  fields.preserveOriginalMemories.description='仅针对角色的character-memory资料，冻结全部任务前记忆，不允许纠正任何旧条目。保留章节原文、对白、句式或段落不属于角色记忆保护，应为false。仅要求其他未指定条目不变、同时明确纠正旧条目时为false；那是精确编辑范围，不是全部旧记忆不可变。';
  fields.savePolicy.description='project表示请求拟议修改项目资源，仍必须走后续差异批准；先展示差异/等待确认不等于read_only。read_only仅请求读取或报告；chat_only仅在聊天中给文稿且不修改项目。';
  for(const key of numbers)fields[key]={anyOf:[{type:'integer',minimum:0},{type:'null'}]};
  return object({...fields,
    targetResourceRefs:refsList(refs),requiredReadResourceRefs:refsList(refs),reviewTargetResourceRefs:refsList(refs),deletionResourceRefs:refsList(refs),
    reviewSourceKinds:{...list({type:'string',enum:['character','world','style']}),description:'用户明确要求审查时额外对照的资料类别：character为角色卡，world为世界设定，style为文风资料；不是审查维度或目标类型。仅审查某份记忆自身、未要求对照角色卡时返回空数组。'},
    participants:object({selection:{type:'string',enum:characters.length?['specified','all','unspecified']:['unspecified'],description:'参与者只绑定已登记的角色资源。正文中的人物称呼不等于角色卡；目录无角色时不能选择指定或全部参与者。'},characterRefs:refsList(characters)}),
    perspective:object({mode:{type:'string',enum:characters.length?['limited','omniscient','per_character','unspecified']:['omniscient','per_character','unspecified'],description:'仅用户明确要求叙述视角时选择对应模式，否则unspecified。'},focusCharacterRef:{...(characters.length?{anyOf:[ref(characters),{type:'null'}]}:{type:'null'}),description:'仅mode=limited时选择实际焦点；其他模式必须null。'}}),
    missingRequestedSources:{...refsList(unavailable.map(r=>r.resourceRef)),description:'仅选择 unavailableResources 中用户明确要求但缺失的资料。该目录为空或没有必需缺失资料时必须返回 []。'},
    continueFromRunId:continuations.length?{anyOf:[{type:'string',enum:continuations.map(item=>item.runId)},{type:'null'}]}:{type:'null'},
    reviewAspects:{...list({type:'string',enum:['timeline','viewpoint','character','world','style','format']}),description:'仅列用户要求的其他具体审查维度。完整结局由 requiresCompleteEnding 单独表达，不映射为格式检查。只要求结局、未要求其他维度时返回空数组。'},

  });
}
async function intentInput(entry,text,constraints,context={}) {
  const catalogue=await listResourceDescriptors(entry);
  const availability=await Promise.all(catalogue.map(async resource=>{
    if(!['outline','world','style','timeline'].includes(resource.kind))return {...resource,exists:true};
    try{await readResource(entry,resource.resourceRef);return {...resource,exists:true};}catch(error){
      if(error.code!=='ENOENT'&&error.details?.reason!=='resource_not_found')throw error;
      return {...resource,exists:false};
    }
  }));
  const descriptors=availability.filter(r=>r.exists),unavailable=availability.filter(r=>!r.exists);
  const roster=await Promise.all(descriptors.filter(r=>r.kind==='character').map(async r=>{
    const value=JSON.parse((await readResource(entry,r.resourceRef)).content);
    return {resourceRef:r.resourceRef,name:value.name,aliases:value.aliases||[]};
  }));
  const continuations=context.continuationCandidates||(context.continuationCandidate?[context.continuationCandidate]:[]);
  const schema=intentSchema(descriptors,unavailable,continuations,text);
  return {descriptors,roster,schema,unavailable,text:'解析用户本次任务的范围，不创作、不审查正文、不执行工具。你是请求语义的唯一解析者，程序不按关键词预判。返回完整结构化任务。\n'+JSON.stringify({
    instructions:[
      '区分执行请求与功能问答、讨论、引述、示例、历史事实；理解否定及双重否定。普通讨论 operation=unspecified，savePolicy=read_only，writingMode=none，wordCountScope=saved_resources，reviewScope=observed_resources，所有资源数组为空；提到某功能不等于调用它。Skill 和当前编辑器是上下文，不自动授权写入。',
      '只有要求保存或明确修改项目资源时 savePolicy=project，表示拟议写入，后续仍需宿主批准；先展示差异、由用户确认是批准流程，不能因此把修改请求变为read_only/chat_only。只在聊天给文稿且明确不改项目时为chat_only；只读取/审校报告为read_only。需要审校并修复项目时可为project。普通章节保存writingMode=ordinary；角色驱动为roleplay；逐场景连续写作为continuous；专用去AI味编辑为de_ai；非写作none。',
      '操作、资源目标、全书/新章/本章、篇幅上下限、审查与修复、依据类别、重复/结局要求都根据完整语义解释。篇幅只取本次有效目标，不取原文长度或被否定/引用的数字。未要求的数值为 null；单一最低字数不臆造上限。明确 API 约束必须遵守。',
      '区分无条件指定改写与条件性检查修复：明确允许无问题时原样保留的检查纠错用operation=review、reviewRequired=true、repairRequired=true、savePolicy=project，独立审查确认无问题时无需制造写入。无条件指定替换内容仍是edit，不能以自行认为无问题取消修改义务。',
      '参与者与必读资料是不同集合，读取全部角色卡不能推导全部角色都参与或都写记忆。人数仅取实际指定参与人数，不取背景人数。未指定参与者/视角保持 unspecified。记忆更新/同批/保留原记忆仅在用户要求时 true。',
      'preserveOriginalMemories是对全部旧条目的不可变要求，不是历史快照开关。明确纠正旧记忆而要求其余条目/字段不变，是精确编辑范围，preserveOriginalMemories=false；不能用全局冻结阻止已明确指定的纠错。未要求改变的部分继续受原请求、资源范围、差异和批准约束。审查本身不授予纠错权限，也不冻结全部原记忆。',
      'requiredReadResourceRefs 列出所有明确必读的实际资料；资料目录不构成必读要求。缺失的明确必需资料列入 missingRequestedSources，不用忽略缺失来满足请求。',
      'reviewAspects表示检查什么问题，reviewSourceKinds表示用户要求额外对照什么资料，两者独立。目标是角色记忆不意味着还要对照角色卡；仅审查目标自身、未要求其他依据时reviewSourceKinds为空，不扩展用户限定的审查范围。',
      '只有明确删除项目资源才列入 deletionResourceRefs，解释删除按钮或引用删除指令均不是删除。删除必须指向实际目标，不开放全局删除。',
      '自然语言明确接续未完成目标时选择可继续任务列表中的 runId；另起任务或询问如何继续时为 null。显式继续按钮绑定来源。继续时结合原任务、当前已绑定约束及最新请求返回完整有效任务；历史 v1/v2 正则约束仅供核对，不继承误判。v3 已绑定目标保持，只有用户明确调整时才改变；已保存资源、旧记忆和问题记录由宿主恢复。',
    ],
    request:text,explicitConstraints:context.explicitConstraints||{},selectedSkill:context.skillName||null,
    editor:context.editor||null,conversation:context.conversation||[],
    explicitContinueFromRunId:context.explicitContinueFromRunId||null,continuationCandidate:continuations[0]||null,continuationCandidates:continuations,
    roster,resources:descriptors.map(r=>({resourceRef:r.resourceRef,kind:r.kind,title:r.title||r.name||null})),
    unavailableResources:unavailable.map(r=>({resourceRef:r.resourceRef,kind:r.kind,title:r.title||null})),
  })};
}
function bindTaskIntent(_priorConstraints,raw,{text,descriptors,modelId,unavailable=[],explicitConstraints={},continuationCandidate=null,continuationCandidates=null,explicitContinueFromRunId=null}) {
  const fail=message=>{throw contractError(message,'task_intent_invalid');};
  if(!raw||typeof raw!=='object')fail('任务语义解析缺少结构化结果');
  const continuations=continuationCandidates||(continuationCandidate?[continuationCandidate]:[]);
  const selectedContinuation=continuations.find(source=>source.runId===raw.continueFromRunId);
  const keys=[...Object.keys(enums),...booleans,...numbers,'targetResourceRefs','requiredReadResourceRefs','deletionResourceRefs','reviewTargetResourceRefs','reviewSourceKinds'];
  if(keys.some(key=>!Object.hasOwn(raw,key)))fail('任务语义解析字段不完整');
  let values;try{values=validateExplicitConstraints(Object.fromEntries(keys.map(key=>[key,raw[key]])));}catch{fail('任务语义解析字段类型或范围无效');}
  const explicit=validateExplicitConstraints(explicitConstraints);
  if(values.reviewRequired===false&&(explicit.reviewTargetResourceRefs?.length||explicit.reviewSourceKinds?.length))fail('显式审查范围需要启用审查义务');
  for(const [key,value] of Object.entries(explicit)) {
    const matches=Array.isArray(value)?values[key].length===value.length&&value.every(item=>values[key].includes(item)):values[key]===value;
    if(!matches)fail('任务语义解析违反明确结构化约束：'+key);
  }
  if(values.operation==='review'&&!values.reviewRequired||values.repairRequired&&!values.reviewRequired)fail('审查义务不一致');
  const next=normalizeTaskConstraints({...values,wordCountToleranceRatio:0});
  const wireKeys=[...keys,'participants','perspective','missingRequestedSources','continueFromRunId','reviewAspects'];
  if(Object.keys(raw).some(key=>!wireKeys.includes(key))||wireKeys.some(key=>!Object.hasOwn(raw,key)))fail('任务语义结构含未知字段或缺失字段');
  // reviewRequired is the discriminator. Inactive review metadata must neither
  // create an obligation nor leak into a subsequent continuation.
  if(!next.reviewRequired){next.reviewTargetResourceRefs=[];next.reviewSourceKinds=[];next.reviewScope='observed_resources';}
  if(raw.continueFromRunId!==null&&!selectedContinuation)fail('继续来源不属于当前任务候选');
  if(explicitContinueFromRunId&&raw.continueFromRunId!==explicitContinueFromRunId)fail('不能更换明确选择的继续来源');
  const known=new Set(descriptors.map(r=>r.resourceRef));
  for(const ref of [...next.targetResourceRefs,...next.requiredReadResourceRefs,...next.reviewTargetResourceRefs,...next.deletionResourceRefs])if(!known.has(ref))fail('任务资源不属于当前小说：'+ref);
  if(next.deletionResourceRefs.some(ref=>!next.targetResourceRefs.includes(ref)))fail('删除资源必须是明确任务目标');
  next.allowResourceDeletion=next.deletionResourceRefs.length>0;
  if(next.savePolicy!=='project'&&(next.memoryUpdateRequired||next.deletionResourceRefs.length||next.repairRequired))fail('只读或聊天任务不能要求项目写入');
  if(['read','review','unspecified'].includes(next.operation)&&next.savePolicy==='project'&&!next.repairRequired)fail('非写入操作不能开放项目保存');
  if(next.operation==='review'&&!next.reviewRequired||next.repairRequired&&!next.reviewRequired)fail('审查义务不一致');
  if(next.atomicMemoryWithChapter&&!next.memoryUpdateRequired)fail('同批记忆事务缺少记忆写入义务');
  if(!Array.isArray(raw.missingRequestedSources)||raw.missingRequestedSources.some(ref=>!unavailable.some(r=>r.resourceRef===ref)))fail('任务解析返回了无效的缺失资料引用，请重新发送请求');
  if(raw.missingRequestedSources.length){throw contractError('用户要求的资料尚不存在：'+raw.missingRequestedSources.join('、'),'task_sources_unavailable');}
  const characters=descriptors.filter(r=>r.kind==='character').map(r=>r.resourceRef);
  if(!['specified','all','unspecified'].includes(raw.participants?.selection)||Object.keys(raw.participants).length!==2||!Array.isArray(raw.participants.characterRefs)||new Set(raw.participants.characterRefs).size!==raw.participants.characterRefs.length||raw.participants.characterRefs.some(ref=>!characters.includes(ref)))fail('任务参与者范围无效');
  const participants=raw.participants.selection==='all'?characters:raw.participants.characterRefs;
  if(new Set(participants).size!==participants.length||participants.some(ref=>!characters.includes(ref)))fail('任务参与者不属于当前小说');
  if(raw.participants.selection==='unspecified'&&participants.length)fail('未指定参与者不能静默绑定角色');
  if(raw.participants.selection!=='unspecified') {
    if(!participants.length)fail('指定参与者集合不能为空');
    if(next.memoryParticipantCount!=null&&participants.length!==next.memoryParticipantCount)fail('参与人数与结构化人数不符');
    next.participantScopeFixed=true;next.participantCharacterRefs=participants;
    if(next.memoryUpdateRequired){next.requiredWriteResourceRefs=participants.map(ref=>'character-memory:'+ref.slice('character:'.length));next.memoryScopeBound=true;}
  }
  // Editing an explicitly named memory resource does not require a scene cast.
  // Resource identities were validated above; bind only those actual targets.
  if(next.memoryUpdateRequired) {
    const explicitMemories=next.targetResourceRefs.filter(ref=>ref.startsWith('character-memory:'));
    next.requiredWriteResourceRefs=[...new Set([...next.requiredWriteResourceRefs,...explicitMemories])];
    if(explicitMemories.length)next.memoryScopeBound=true;
  }
  if(!['limited','omniscient','per_character','unspecified'].includes(raw.perspective?.mode)||Object.keys(raw.perspective).length!==2||raw.perspective.mode==='unspecified'&&raw.perspective.focusCharacterRef!==null)fail('叙述视角无效');
  if(raw.perspective.mode!=='unspecified') {
    if(raw.perspective.mode==='limited'&&!characters.includes(raw.perspective.focusCharacterRef))fail('有限视角缺少有效焦点');
    if(raw.perspective.mode!=='limited'&&raw.perspective.focusCharacterRef!==null)fail('此视角不能绑定单一焦点');
    if(raw.perspective.mode!=='per_character')next.narrativePerspective={mode:raw.perspective.mode,focusCharacterRef:raw.perspective.focusCharacterRef};
  }
  if(!Array.isArray(raw.reviewAspects)||new Set(raw.reviewAspects).size!==raw.reviewAspects.length||raw.reviewAspects.some(value=>!['timeline','viewpoint','character','world','style','format'].includes(value)))fail('审查维度无效');
  next.completionEvidence=next.minBodyCjk!=null||next.maxBodyCjk!=null?['bodyChineseCharacterCount','resourceHashes']:[];
  next.intentBinding={version:3,status:'bound',modelId:modelId||null,operation:next.operation,evidence:{currentRequest:text,...(selectedContinuation?{continuedRequest:selectedContinuation.request}:{})},
    participantSelection:raw.participants.selection,
    perspectiveSelection:raw.perspective.mode,reviewAspects:raw.reviewAspects};
  return next;
}
module.exports={intentInput,intentSchema,bindTaskIntent};
