'use strict';
const clientEvents = require('./clientEvents');
const { assertEntityId, isLegacyMemoryName, legacyFileIsCard } = require('../store/entityIdentity');
const { contentHashExact } = require('../store/resourceIdentity');
const { resourceRefFromRelativePath } = require('../codex-runtime/nativeNovelWorkspace');

function resourceRef(relative) {
  if (relative.startsWith('characters/') && isLegacyMemoryName(relative)) return null;
  // Import uses the same logical resources with a few legacy disk aliases.
  const aliases = { 'novel.json': 'novel:meta', 'world/meta.json': 'world:lore',
    'timeline/events.jsonl': 'timeline:all', 'outlines/outline.md': 'outline:master', 'outlines/main.md': 'outline:master' };
  if (Object.hasOwn(aliases, relative)) return aliases[relative];
  try { return resourceRefFromRelativePath(relative); } catch { return null; }
}

function matchesReceipt(content, hash) {
  return content === null ? hash === 'missing' : typeof content === 'string' && contentHashExact(content) === hash;
}

// Disk names can be encoded or inherited from an older project. Use only the
// bytes covered by this receipt, never the current (possibly edited) project.
function committedRef(item, change) {
  const relative = item.path;
  const character = /^characters\/[^/]+\.json$/u.test(relative);
  if (!change || !(character || /^assets\/items\/[^/]+\.json$/u.test(relative))) return resourceRef(relative);
  if (change.beforeHash !== item.beforeHash || !matchesReceipt(change.before, item.beforeHash)
      || !matchesReceipt(change.after, item.afterHash)) return resourceRef(relative);
  try {
    const record = JSON.parse(item.afterHash === 'missing' ? change.before : change.after);
    if (character && isLegacyMemoryName(relative) && !legacyFileIsCard(relative.slice('characters/'.length), record)) return null;
    if (typeof record?.id !== 'string') return null;
    return (character ? 'character:' : 'asset:') + assertEntityId(record.id);
  } catch {
    return null;
  }
}

function publishCompletedImport(run) {
  if (run?.state !== 'completed') return run;
  const receipt = run.result?.receipt || run.checkpoints?.findLast(checkpoint => checkpoint.mergeReceipt)?.mergeReceipt;
  const novelId = run.result?.id || run.targetNovelId;
  if (!novelId || !Array.isArray(receipt?.resources)) return run;
  const plan = run.commitDecision?.plan;
  const changes = new Map();
  if (Array.isArray(plan?.changes) && (!receipt.planId || plan.id === receipt.planId)) {
    for (const change of plan.changes) if (change?.relative) changes.set(change.relative, change);
  }
  const changed = receipt.resources.filter(item => typeof item?.path === 'string' && item.changed !== false && item.beforeHash !== item.afterHash);
  const refs = changed.map(item => committedRef(item, changes.get(item.path)));
  // Older projects can store all assets in the catalog. Keep its refresh event
  // when there is no committed item to refresh the assets panel.
  const hasAssetItems = changed.some((item, i) => refs[i] && item.path.startsWith('assets/items/'));
  const committedResources = [];
  for (const [i, item] of changed.entries()) {
    if (!refs[i] || (hasAssetItems && item.path === 'assets/assets.json')) continue;
    committedResources.push({
      resourceRef: refs[i], oldHash: item.beforeHash, newHash: item.afterHash,
      mode: item.afterHash === 'missing' ? 'delete' : item.beforeHash === 'missing' ? 'create' : 'replace',
    });
  }
  if (!committedResources.length) return run;
  clientEvents.emitCodexEvent({ type: 'resources_committed', source: 'import', runId: run.runId, novelId, committedResources });
  return run;
}
module.exports = { publishCompletedImport, resourceRef };
