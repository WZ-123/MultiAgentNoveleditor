'use strict';
const clientEvents = require('./clientEvents');
const { resourceRefFromRelativePath } = require('../codex-runtime/nativeNovelWorkspace');

function resourceRef(relative) {
  // Import uses the same logical resources with a few legacy disk aliases.
  const aliases = { 'novel.json': 'novel:meta', 'world/meta.json': 'world:lore',
    'timeline/events.jsonl': 'timeline:all', 'outlines/outline.md': 'outline:master', 'outlines/main.md': 'outline:master' };
  if (aliases[relative]) return aliases[relative];
  try { return resourceRefFromRelativePath(relative); } catch { return null; }
}
function publishCompletedImport(run) {
  if (run?.state !== 'completed') return run;
  const receipt = run.result?.receipt || run.checkpoints?.findLast(checkpoint => checkpoint.mergeReceipt)?.mergeReceipt;
  const novelId = run.result?.id || run.targetNovelId;
  const committedResources = (receipt?.resources || []).filter(item => item.changed !== false && item.beforeHash !== item.afterHash).map(item => ({
    resourceRef: resourceRef(item.path), oldHash: item.beforeHash, newHash: item.afterHash,
    mode: item.afterHash === 'missing' ? 'delete' : item.beforeHash === 'missing' ? 'create' : 'replace',
  })).filter(item => item.resourceRef);
  if (!novelId || !committedResources.length) return run;
  clientEvents.emitCodexEvent({ type: 'resources_committed', source: 'import', runId: run.runId, novelId, committedResources });
  return run;
}
module.exports = { publishCompletedImport, resourceRef };
