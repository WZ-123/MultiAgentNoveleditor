'use strict';

const { emitCommittedResources } = require('../events/clientEvents');
const offlineLog = require('../store/offlineLog');
const novels = require('../store/novels');
const storage = require('../store/projectTransactions');
const { hash } = require('../codex-runtime/contracts');
const { prepareChanges } = require('../mcp/mutationService');
const { readResource, writeResource, deleteResource } = require('../mcp/novelResources');

async function commitPendingEntry(novelId, entryId, entry) {
  const change = entry.change;
  if (!change || !['create', 'replace', 'delete', 'patch'].includes(change.mode) || !change.resourceRef || !change.baseHash) {
    throw new Error(`unsupported or incomplete offline operation: ${entry.type}/${entry.action}`);
  }
  const prefix = { character: 'character:', chapter: 'chapter:', world: 'world:', style: 'style:', timeline: 'timeline:', outline: 'outline:', asset: 'asset:' }[entry.type];
  if (!prefix || !change.resourceRef.startsWith(prefix)) throw new Error('offline operation target/type mismatch');
  let changed = false;
  const receipt = await novels.withRegisteredNovel(novelId, async (target) => {
    // Logical offline changes use the same domain stores inside the shared
    // project transaction. They do not enter the independent writing queue.
    return storage.transaction(target.dir, async () => {
      const prepared = await prepareChanges(target, { reason: `offline ${entryId}`, changes: [change] });
      const candidate = prepared.resources[0];
      if (change.mode === 'delete') {
        await deleteResource(target, change.resourceRef).catch(error => {
          if (error.code === 'unsupported_resource_deletion') throw new Error(`unsupported offline deletion: ${change.resourceRef}`);
          throw error;
        });
      } else {
        await writeResource(target, change.resourceRef, candidate.after);
      }
      const current = await readResource(target, change.resourceRef).catch((error) => {
        if (change.mode === 'delete' && ['ENOENT', 'context_incomplete'].includes(error.code)) return { sourceHash: hash(null) };
        throw error;
      });
      if (current.sourceHash !== candidate.afterHash) throw new Error('offline storage readback mismatch');
      // A replay returns the journal receipt without running this callback.
      changed = candidate.afterHash !== candidate.beforeHash;
      return { entryId, novelId, status: 'committed', resourceRef: change.resourceRef, afterHash: candidate.afterHash };
    }, { id: `offline-${entryId}`, fingerprint: hash(change) });
  }, 'offline target novel is missing');
  if (changed) emitCommittedResources(novelId, [{ resourceRef: receipt.resourceRef, mode: change.mode }]);
  return receipt;
}

function syncEntry(novelId, entryId) {
  return offlineLog.confirmEntry(novelId, entryId, entry => {
    // Only the host records local_committed after saving to this disk.
    // Never repeat a local edit, even if the resource has since changed.
    if (entry.persistence === 'local_committed') {
      return { entryId, novelId, status: 'already_saved_locally', payloadHash: entry.payloadHash, acknowledgedAt: new Date().toISOString() };
    }
    return commitPendingEntry(novelId, entryId, entry);
  });
}

module.exports = { syncEntry };
