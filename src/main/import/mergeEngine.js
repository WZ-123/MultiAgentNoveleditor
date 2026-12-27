'use strict';

const path = require('node:path');
const { ImportSagaService } = require('./importSaga');
const sessions = require('./mergeSessions');

// These host commands accept legacy staging or session IDs. The run owns
// cancellation, reviewed choices, target binding and the durable commit decision.
module.exports = {
  getMergeSession: sessions.getMergeSession,
  getMergeSummary: sessions.getMergeSummary,
  createMergeSession: async (dir, novelId, novelDir, { sharedCharacters } = {}) =>
    new ImportSagaService().createMerge(path.basename(dir), novelId, { legacy: true, novelDir, sharedCharacters }),
  resolveConflict: async (id, itemId, decision, options) =>
    new ImportSagaService().resolveSession(id, itemId, decision, options),
  finalizeMerge: async id => new ImportSagaService().finalizeSession(id),
  resetAll: id => new ImportSagaService().resetSession(id),
  resetItem: (id, itemId) => new ImportSagaService().resetSession(id, itemId),
};
