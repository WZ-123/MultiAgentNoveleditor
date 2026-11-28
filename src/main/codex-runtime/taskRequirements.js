'use strict';
const { normalizeTaskConstraints } = require('./taskLedger');
const { listResourceDescriptors, readResource,parseResourceRef } = require('../mcp/novelResources');
const { contractError } = require('./contracts');

// Only caller-authored values cross this boundary. Runtime facts, receipts and
// previous intent bindings can only come from the host's persisted task.
const enums = {
  operation: ['unspecified','read','write','edit','review','roleplay','outline'],
  wordCountScope: ['whole_novel','target_resources','new_writing','saved_resources'],
  reviewScope: ['whole_novel','target_resources','saved_resources','observed_resources'],
  savePolicy: ['project','chat_only','read_only'], writingMode: ['ordinary','roleplay','continuous','de_ai','none'],
};
const arrays = ['targetResourceRefs','requiredReadResourceRefs','deletionResourceRefs','reviewTargetResourceRefs','reviewSourceKinds','participantCharacterRefs'];
const booleans = ['reviewRequired','repairRequired','memoryUpdateRequired','atomicMemoryWithChapter','preserveOriginalMemories','prohibitRepetition','requiresCompleteEnding'];
const numbers = ['minBodyCjk','maxBodyCjk','memoryParticipantCount'];
function validateExplicitConstraints(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw contractError('任务约束必须是结构化对象','task_constraints_invalid');
  const invalid = () => { throw contractError('任务约束的字段、类型或范围无效','task_constraints_invalid'); };
  for (const [key,item] of Object.entries(value)) {
    if (enums[key]) { if (!enums[key].includes(item)) invalid(); }
    else if (arrays.includes(key)) { if (!Array.isArray(item) || item.some(ref=>typeof ref!=='string'||!ref.trim()) || new Set(item).size!==item.length) invalid(); }
    else if (booleans.includes(key)) { if (typeof item!=='boolean') invalid(); }
    else if (numbers.includes(key)) { if (item!==null && (!Number.isSafeInteger(item)||item<0)) invalid(); }
    else if(key==='narrativePerspective'){
      if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(k=>!['mode','focusCharacterRef'].includes(k))||!['limited','omniscient'].includes(item.mode)||item.mode==='limited'&&(typeof item.focusCharacterRef!=='string'||!item.focusCharacterRef.startsWith('character:'))||item.mode==='omniscient'&&item.focusCharacterRef!=null)invalid();
    }else invalid();
  }
  if(value.minBodyCjk!=null&&value.maxBodyCjk!=null&&value.minBodyCjk>value.maxBodyCjk)invalid();
  if(value.reviewSourceKinds?.some(kind=>!['character','world','style'].includes(kind)))invalid();
  if(value.participantCharacterRefs&&!value.participantCharacterRefs.length)invalid();
  return structuredClone(value);
}
async function deriveRequirements(payload) {
  if(payload.executionMode!=null&&!['ordinary','roleplay','auto_roleplay'].includes(payload.executionMode))throw contractError('未知写作模式','task_constraints_invalid');
  const explicitTaskConstraints = validateExplicitConstraints(payload.taskConstraints);
  const defaults={};
  // Structured callers have already chosen the operation; this does not parse
  // or classify ordinary user messages.
  if(['write','edit','outline'].includes(explicitTaskConstraints.operation))defaults.savePolicy='project';
  if(['write','edit'].includes(explicitTaskConstraints.operation))defaults.writingMode='ordinary';
  if(['read','review'].includes(explicitTaskConstraints.operation))defaults.savePolicy=explicitTaskConstraints.repairRequired?'project':'read_only';
  const roleplay=explicitTaskConstraints.operation==='roleplay'||payload.executionMode==='roleplay'||payload.skillName==='mana-character-roleplay'||explicitTaskConstraints.writingMode==='roleplay';
  if(explicitTaskConstraints.operation==='roleplay'||explicitTaskConstraints.writingMode==='roleplay')Object.assign(defaults,{operation:'roleplay',writingMode:'roleplay',savePolicy:'project',memoryUpdateRequired:true,atomicMemoryWithChapter:true});
  return { ...payload, executionMode:payload.executionMode==='auto_roleplay'?'auto_roleplay':roleplay?'roleplay':'ordinary', explicitTaskConstraints, taskConstraints: normalizeTaskConstraints({...defaults,...explicitTaskConstraints}) };
}
async function bindRequirements(entry, constraints) {
  const descriptors = await listResourceDescriptors(entry);
  const known = new Set(descriptors.map(item=>item.resourceRef));
  const newTargets=new Set();
  for(const ref of constraints.targetResourceRefs)if(!known.has(ref)&&constraints.savePolicy==='project'&&constraints.wordCountScope==='new_writing'&&parseResourceRef(ref).kind==='chapter'){
    const existing=await readResource(entry,ref).catch(error=>{if(['ENOENT','context_incomplete'].includes(error.code))return null;throw error;});
    if(!existing)newTargets.add(ref);
  }
  for(const [refs,allowNew]of [[constraints.targetResourceRefs,true],[constraints.requiredReadResourceRefs,false],[constraints.reviewTargetResourceRefs,true],[constraints.deletionResourceRefs||[],false]])for(const ref of refs){
    if(!known.has(ref)&&!(allowNew&&newTargets.has(ref)))throw contractError('任务资源不属于当前小说：'+ref,'task_intent_invalid');
  }
  if(constraints.participantCharacterRefs.length){Object.assign(constraints,await require('./writingScope').bindCandidateScope(entry,constraints,{participantCharacterRefs:constraints.participantCharacterRefs,resourceRefs:[]}));constraints.participantScopeFixed=true;}
  if(constraints.narrativePerspective?.mode==='limited'&&!descriptors.some(d=>d.resourceRef===constraints.narrativePerspective.focusCharacterRef&&d.kind==='character'))throw contractError('有限视角焦点必须是本小说实际存在的角色','narrative_focus_invalid');
  const originalChapters=new Set(constraints.writeScopeBound?constraints.initialChapterResourceRefs:descriptors.filter(item=>item.kind==='chapter').map(item=>item.resourceRef));
  if(constraints.savePolicy==='project'&&constraints.wordCountScope==='new_writing'&&constraints.targetResourceRefs.some(ref=>originalChapters.has(ref)))throw contractError('new_writing只允许新建章节；修改已明确指定的现有章节请使用wordCountScope=target_resources。要求尚未绑定，可修正声明后继续。','task_constraints_invalid');
  constraints.narrativeAuditRequired=constraints.reviewRequired===true;
  if(constraints.savePolicy==='project') {
    constraints.chapterWritePolicy=constraints.wordCountScope==='new_writing'?'new':'any';
    if(!constraints.writeScopeBound)constraints.initialChapterResourceRefs=descriptors.filter(item=>item.kind==='chapter').map(item=>item.resourceRef);
    constraints.writeScopeBound=true;
  }
  // Explicit resource scope remains a hard limit even without a save policy.
  constraints.resourceWritePolicy=constraints.targetResourceRefs.length?'targets':'any';
  if(constraints.operation==='read'&&constraints.wordCountScope==='whole_novel'&&!constraints.targetResourceRefs.length) {
    constraints.targetResourceRefs=descriptors.filter(item=>item.kind==='chapter').map(item=>item.resourceRef);
  }
  if(constraints.reviewRequired&&!constraints.reviewScopeBound) {
    const refs=new Set(constraints.reviewTargetResourceRefs);
    if(constraints.reviewScope==='whole_novel') {
      for(const item of descriptors) {
        if(item.kind==='chapter')refs.add(item.resourceRef);
        else if(constraints.reviewSourceKinds.includes(item.kind)) {
          const resource=await readResource(entry,item.resourceRef);
          if(resource.content.trim()&&!['[]','{}'].includes(resource.content.trim()))refs.add(item.resourceRef);
        }
      }
    }
    if(constraints.reviewScope==='target_resources')for(const ref of constraints.targetResourceRefs)refs.add(ref);
    constraints.reviewTargetResourceRefs=[...refs];constraints.reviewScopeBound=true;
  }
  return constraints;
}
module.exports={deriveRequirements,bindRequirements,validateExplicitConstraints,enums,arrays,booleans,numbers};
