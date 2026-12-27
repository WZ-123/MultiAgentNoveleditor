'use strict';
const {listResourceDescriptors,parseResourceRef}=require('../mcp/novelResources');
const {normalizeTaskConstraints}=require('./taskLedger');
const {contractError}=require('./contracts');
const sameSet=(a,b)=>a.length===b.length&&a.every(ref=>b.includes(ref));

function participantCountConstraint(constraints) {
  const count=constraints.memoryParticipantCount;
  return count===0&&constraints.memoryUpdateRequired===false?null:count;
}

// Selection makes enactment available; only an actual/declared enactment owns its prose.
// Exact chapter maintenance must not be forced to invent a scene or participants.
function requiresRoleplayCandidate(run, refs) {
  const sessionId = run?.roleplay?.id;
  if (!sessionId && run?.taskConstraints?.operation !== 'roleplay') return false;
  return refs.some(ref => ref.startsWith('chapter:') || (sessionId && ref.startsWith('character-memory:')));
}

function assertWriteScope(constraints,refs,nativeChanges=[]) {
  if(refs.length&&['read_only','chat_only'].includes(constraints.savePolicy))throw contractError('本次请求只读或只在聊天作答，不能修改项目资源','task_write_not_requested');
  const allowed=constraints.allowedWriteResourceRefs||[];
  const targets=constraints.targetResourceRefs||[];
  const memories=new Set(constraints.requiredWriteResourceRefs||[]);
  const outside=refs.filter(ref=>allowed.length&&!allowed.includes(ref)
    || constraints.chapterWritePolicy==='new'&&ref.startsWith('chapter:')&&constraints.initialChapterResourceRefs.includes(ref)
    || constraints.resourceWritePolicy==='targets'&&!targets.includes(ref)&&!memories.has(ref));
  if(outside.length)throw contractError(`修改超出本次任务范围：${outside.join('、')}`,'task_scope_violation',{outside});
  if(constraints.memoryUpdateRequired&&!constraints.memoryScopeBound)throw contractError('本次要求保存角色记忆；请在 prepare_novel_patch 中用 participantCharacterRefs 明确绑定参与角色的真实资源ID。','writing_scope_unbound');
  const deletionRefs=Array.isArray(constraints.deletionResourceRefs)?constraints.deletionResourceRefs:[];
  const bindingVersion=constraints.intentBinding?.version;
  for(const change of nativeChanges) {
    if(change?.kind?.type!=='delete')continue;
    const deletionAllowed=[3,4].includes(bindingVersion)
      ? deletionRefs.includes(change.resourceRef)
      : !['write','edit'].includes(constraints.operation)||constraints.allowResourceDeletion;
    if(!deletionAllowed)throw contractError('本次写作或修改请求不包含整项删除；请使用更新补丁保留资源。','task_delete_not_requested');
  }
}

async function bindCandidateScope(entry,constraints,{participantCharacterRefs,resourceRefs}) {
  const next=normalizeTaskConstraints(constraints);
  if(participantCharacterRefs!=null) {
    if(!Array.isArray(participantCharacterRefs)||!participantCharacterRefs.length||new Set(participantCharacterRefs).size!==participantCharacterRefs.length)throw contractError('参与角色必须是非空、无重复的 character 资源ID数组','invalid_participant_scope');
    const characters = await listResourceDescriptors(entry, { kinds: ['character'] });
    const known = new Set(characters.map(item => item.resourceRef));
    for(const ref of participantCharacterRefs)if(parseResourceRef(ref).kind!=='character'||!known.has(ref))throw contractError(`当前小说不存在参与角色：${ref}`,'invalid_participant_scope');
    if((next.participantScopeFixed||next.memoryScopeBound&&next.participantCharacterRefs.length)&&!sameSet(next.participantCharacterRefs,participantCharacterRefs))throw contractError('本任务参与角色范围已经绑定，不能静默更换或缩小；请发起新任务变更范围。','task_scope_changed');
    const count=participantCountConstraint(next);
    if(count!=null&&participantCharacterRefs.length!==count)throw contractError(`本次要求 ${count} 位角色，实际绑定 ${participantCharacterRefs.length} 位`,'participant_count_mismatch');
    next.participantCharacterRefs=[...participantCharacterRefs];
    if(next.memoryUpdateRequired) {
      const omitted=new Set(next.roleplayImplicitAbsentMemoryRefs||[]);
      const refs=[...new Set([...participantCharacterRefs.map(ref=>'character-memory:'+parseResourceRef(ref).key).filter(ref=>!omitted.has(ref)),...next.targetResourceRefs.filter(ref=>ref.startsWith('character-memory:'))])];
      if(next.memoryScopeBound&&!next.participantScopeFixed&&!sameSet(next.requiredWriteResourceRefs,refs))throw contractError('明确记忆编辑目标已绑定，不能通过参与者参数扩展或缩小。','task_scope_changed');
      if(next.requiredWriteResourceRefs.some(ref=>!refs.includes(ref)))throw contractError('不能省略本任务已经要求的角色记忆','task_scope_changed');
      next.requiredWriteResourceRefs=refs;
      next.memoryScopeBound=true;
    }
  }
  assertWriteScope(next,resourceRefs);
  return next;
}
module.exports={assertWriteScope,bindCandidateScope,participantCountConstraint,requiresRoleplayCandidate};
