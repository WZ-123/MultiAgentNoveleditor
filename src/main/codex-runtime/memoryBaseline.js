'use strict';
const {isDeepStrictEqual}=require('node:util');
const MEMORY_KEYS=['factsKnown','emotionalMemory','relationshipDeltas','unresolvedIntentions','privateMisbeliefs'];
function assertMemoryBaseline(baseline,after) {
  if(!baseline) return;
  for(const key of MEMORY_KEYS) {
    const original=baseline[key] || [];
    if(!isDeepStrictEqual((after?.[key] || []).slice(0,original.length),original)) {
      const error=new Error(`不得覆盖或移除任务开始前的 ${key} 原始记忆；只修订本任务新增条目`);error.code='original_memory_changed';throw error;
    }
  }
  for(const key of Object.keys(baseline).filter(key=>!MEMORY_KEYS.includes(key)&&key!=='lastUpdatedChapterRef')) {
    if(!isDeepStrictEqual(after?.[key],baseline[key])) {const error=new Error(`不得改写原始角色记忆字段：${key}`);error.code='original_memory_changed';throw error;}
  }
}
// Baselines are historical evidence. Only explicit task preservation protects bytes.
function protectedMemoryBaseline(run, ref) {
  return run?.taskConstraints?.preserveOriginalMemories === true ? run.memoryBaselines?.[ref] : undefined;
}
// An empty captured snapshot is valid. An absent snapshot is not historical evidence.
function hasMemoryBaselineSnapshot(run) {
  const snapshot=run?.memoryBaselines;
  if (!snapshot || typeof snapshot!=='object' || Array.isArray(snapshot)) return false;
  if (typeof run?.memoryBaselinesAvailable === 'boolean') return run.memoryBaselinesAvailable;
  return Object.keys(snapshot).length>0 || run?.taskConstraints?.preserveOriginalMemories===true || run?.taskConstraints?.narrativeAuditRequired===true;
}
module.exports={MEMORY_KEYS,assertMemoryBaseline,protectedMemoryBaseline,hasMemoryBaselineSnapshot};
