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
function broadcast(channel, payload) {
  clientEvents.emit(channel, payload);
  // Domain tests also run without Electron. Notifications never change the
  // committed authority or turn a successfully saved import into a failure.
  try {
    for (const contents of require('electron').webContents.getAllWebContents()) {
      if (!contents.isDestroyed()) { try { contents.send(channel, payload); } catch (error) { console.error('[import completion]', error.message); } }
    }
  } catch { /* no Electron transport in a domain-only process */ }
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
  broadcast('mana:codex:event', { type: 'resources_committed', source: 'import', runId: run.runId, novelId, committedResources });
  for (const resource of committedResources) if (resource.resourceRef.startsWith('chapter:')) broadcast('mana:chapter:changed', {
    novelId, name: resource.resourceRef.slice('chapter:'.length), action: resource.mode === 'delete' ? 'delete' : 'update',
  });
  return run;
}
module.exports = { publishCompletedImport, resourceRef };
